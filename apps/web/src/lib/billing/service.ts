import "server-only";
import type { BillingProvider, Prisma, SubscriptionStatus } from "@prisma/client";
import { prisma } from "@/lib/db";
import { PLANS, type PaidPlan, type Tier } from "@/lib/plans";
import { GST_RATE_PERCENT, gstBreakup, invoiceNumber } from "./gst";
import { sellerDetails } from "./config";
import * as rzp from "./razorpay";

/**
 * All subscription state changes go through handleSubscriptionEvent(), whether they come from a
 * Razorpay webhook, the post-checkout verify call, or the mock gateway. Handlers are idempotent.
 */

export type SubscriptionEventName =
  | "subscription.authenticated"
  | "subscription.activated"
  | "subscription.charged"
  | "subscription.pending"
  | "subscription.halted"
  | "subscription.cancelled"
  | "subscription.completed";

export interface SubscriptionEntity {
  id: string;
  status: string;
  current_start: number | null;
  current_end: number | null;
}

export interface PaymentEntity {
  id: string;
  amount: number;
  currency?: string;
  method?: string | null;
  status?: string;
  created_at: number;
}

const STATUS_BY_EVENT: Record<SubscriptionEventName, SubscriptionStatus> = {
  "subscription.authenticated": "AUTHENTICATED",
  "subscription.activated": "ACTIVE",
  "subscription.charged": "ACTIVE",
  "subscription.pending": "PENDING",
  "subscription.halted": "HALTED",
  "subscription.cancelled": "CANCELLED",
  "subscription.completed": "COMPLETED",
};

export function isSubscriptionEvent(name: string): name is SubscriptionEventName {
  return name in STATUS_BY_EVENT;
}

/** Razorpay webhooks can arrive late; keep Pro for this long past current_end on Razorpay subs. */
const RAZORPAY_GRACE_MS = 24 * 3600 * 1000;

const ts = (s: number | null | undefined) => (s ? new Date(s * 1000) : null);

export async function handleSubscriptionEvent(
  event: SubscriptionEventName,
  entity: SubscriptionEntity,
  payment?: PaymentEntity,
): Promise<{ handled: boolean; reason?: string }> {
  const sub = await prisma.subscription.findUnique({ where: { providerSubscriptionId: entity.id } });
  if (!sub) return { handled: false, reason: `unknown subscription ${entity.id}` };

  const status = STATUS_BY_EVENT[event];
  // Never move a terminal subscription back to active because of an out-of-order event.
  const terminal: SubscriptionStatus[] = ["CANCELLED", "COMPLETED", "EXPIRED"];
  const nextStatus = terminal.includes(sub.status) && !terminal.includes(status) ? sub.status : status;

  const data: Prisma.SubscriptionUpdateInput = { status: nextStatus };
  if (entity.current_start) data.currentPeriodStart = ts(entity.current_start);
  if (entity.current_end) data.currentPeriodEnd = ts(entity.current_end);
  if (status === "CANCELLED") data.cancelledAt = sub.cancelledAt ?? new Date();
  await prisma.subscription.update({ where: { id: sub.id }, data });

  if (event === "subscription.charged" && payment) {
    await recordPayment({
      subscriptionId: sub.id,
      userId: sub.userId,
      provider: sub.provider,
      payment,
      periodStart: ts(entity.current_start),
      periodEnd: ts(entity.current_end),
    });
  }

  if (nextStatus === "ACTIVE") await supersedeOtherSubscriptions(sub.userId, sub.id);
  await recomputeUserTier(sub.userId);
  return { handled: true };
}

async function recordPayment(args: {
  subscriptionId: string;
  userId: string;
  provider: BillingProvider;
  payment: PaymentEntity;
  periodStart: Date | null;
  periodEnd: Date | null;
}) {
  const existing = await prisma.payment.findUnique({ where: { providerPaymentId: args.payment.id } });
  if (existing) return existing;

  const user = await prisma.user.findUniqueOrThrow({ where: { id: args.userId } });
  const seller = sellerDetails();
  const gst = gstBreakup(args.payment.amount, seller.state, user.billingState);
  const paidAt = new Date(args.payment.created_at * 1000);

  return prisma.$transaction(async (tx) => {
    const created = await tx.payment.create({
      data: {
        userId: args.userId,
        subscriptionId: args.subscriptionId,
        provider: args.provider,
        providerPaymentId: args.payment.id,
        amountPaise: args.payment.amount,
        currency: args.payment.currency ?? "INR",
        method: args.payment.method ?? null,
        status: "CAPTURED",
        rawPayload: args.payment as unknown as Prisma.InputJsonValue,
        taxablePaise: gst.taxablePaise,
        gstPaise: gst.taxPaise,
        gstRateBps: GST_RATE_PERCENT * 100,
        cgstPaise: gst.cgstPaise,
        sgstPaise: gst.sgstPaise,
        igstPaise: gst.igstPaise,
        buyerName: user.billingName ?? user.name,
        buyerEmail: user.email,
        buyerGstin: user.billingGstin,
        buyerState: user.billingState,
        periodStart: args.periodStart,
        periodEnd: args.periodEnd,
        paidAt,
      },
    });
    return tx.payment.update({
      where: { id: created.id },
      data: { invoiceNumber: invoiceNumber(created.invoiceSeq, paidAt) },
    });
  });
}

/** When a new plan activates (e.g. Monthly -> Annual upgrade), end the user's other live subscriptions. */
async function supersedeOtherSubscriptions(userId: string, keepId: string) {
  const others = await prisma.subscription.findMany({
    where: { userId, id: { not: keepId }, status: { in: ["CREATED", "AUTHENTICATED", "ACTIVE", "PENDING", "HALTED"] } },
  });
  for (const other of others) {
    if (other.provider === "RAZORPAY" && other.providerSubscriptionId && other.status !== "CREATED") {
      try {
        await rzp.cancelSubscription(other.providerSubscriptionId, false);
      } catch (err) {
        console.error("[billing] failed to cancel superseded subscription", other.id, err);
      }
    }
    await prisma.subscription.update({
      where: { id: other.id },
      data: { status: "CANCELLED", cancelledAt: new Date() },
    });
  }
}

/** Derives users.tier from subscriptions. ADMIN is never overwritten. */
export async function recomputeUserTier(userId: string): Promise<Tier> {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  if (user.tier === "ADMIN") return "ADMIN";

  const now = Date.now();
  const subs = await prisma.subscription.findMany({
    where: { userId, status: { in: ["ACTIVE", "PENDING"] }, currentPeriodEnd: { not: null } },
  });
  const live = subs
    .map((s) => ({ s, end: s.currentPeriodEnd!.getTime() + (s.provider === "RAZORPAY" ? RAZORPAY_GRACE_MS : 0) }))
    .filter((x) => x.end > now)
    .sort((a, b) => b.end - a.end);

  const best = live.find((x) => x.s.plan === "PRO_ANNUAL") ?? live[0];
  const tier: Tier = best ? best.s.plan : "FREE";
  const tierExpiresAt = best ? new Date(best.end) : null;

  if (user.tier !== tier || user.tierExpiresAt?.getTime() !== tierExpiresAt?.getTime()) {
    await prisma.user.update({ where: { id: userId }, data: { tier, tierExpiresAt } });
  }
  return tier;
}

export function planAmount(plan: PaidPlan) {
  return PLANS[plan].amountPaise;
}

/** Live subscription the user can cancel or that blocks a duplicate purchase. */
export function findLiveSubscription(userId: string) {
  return prisma.subscription.findFirst({
    where: { userId, status: { in: ["ACTIVE", "PENDING", "AUTHENTICATED"] } },
    orderBy: { createdAt: "desc" },
  });
}
