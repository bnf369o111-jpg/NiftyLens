import { NextResponse } from "next/server";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { PLANS } from "@/lib/plans";
import { paymentMode, razorpayConfig, TOTAL_COUNT } from "@/lib/billing/config";
import { createSubscription } from "@/lib/billing/razorpay";
import { findLiveSubscription } from "@/lib/billing/service";
import { jsonError, requireBillingUser } from "@/lib/billing/http";

const body = z.object({ plan: z.enum(["PRO_MONTHLY", "PRO_ANNUAL"]) });

/** Creates a subscription and returns what the client needs to open checkout. */
export async function POST(req: Request) {
  const who = await requireBillingUser();
  if (who instanceof NextResponse) return who;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(400, "invalid_plan");
  const { plan } = parsed.data;

  const live = await findLiveSubscription(who.userId);
  if (live && live.status !== "AUTHENTICATED") {
    if (live.plan === plan && !live.cancelAtPeriodEnd) return jsonError(409, "already_subscribed");
    if (live.plan === "PRO_ANNUAL" && plan === "PRO_MONTHLY" && !live.cancelAtPeriodEnd) {
      return jsonError(409, "downgrade_not_supported", { message: "Cancel Annual first; it stays active until the end of the paid period." });
    }
  }

  const user = await prisma.user.findUniqueOrThrow({ where: { id: who.userId } });
  const mode = paymentMode();
  const def = PLANS[plan];

  if (mode === "mock") {
    const sub = await prisma.subscription.create({
      data: {
        userId: who.userId,
        plan,
        provider: "MOCK",
        amountPaise: def.amountPaise,
        providerSubscriptionId: `sub_mock_${randomBytes(7).toString("hex")}`,
      },
    });
    return NextResponse.json({
      mode,
      subscriptionId: sub.providerSubscriptionId,
      plan,
      planName: def.name,
      amountPaise: def.amountPaise,
      prefill: { name: user.name ?? "", email: user.email },
    });
  }

  const cfg = razorpayConfig();
  const planId = cfg.planIds[plan];
  if (!planId) return jsonError(500, "razorpay_plan_not_configured", { message: `Set RAZORPAY_PLAN_ID_${plan}` });
  const rzpSub = await createSubscription({ planId, totalCount: TOTAL_COUNT[plan], notes: { userId: who.userId, plan } });
  await prisma.subscription.create({
    data: { userId: who.userId, plan, provider: "RAZORPAY", amountPaise: def.amountPaise, providerSubscriptionId: rzpSub.id, providerPlanId: planId },
  });
  return NextResponse.json({
    mode,
    keyId: cfg.keyId,
    subscriptionId: rzpSub.id,
    plan,
    planName: def.name,
    amountPaise: def.amountPaise,
    prefill: { name: user.name ?? "", email: user.email },
  });
}
