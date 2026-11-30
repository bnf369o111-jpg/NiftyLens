import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { cancelSubscription } from "@/lib/billing/razorpay";
import { findLiveSubscription, recomputeUserTier } from "@/lib/billing/service";
import { jsonError, refreshSessionClaims, requireBillingUser } from "@/lib/billing/http";

const body = z.object({ atPeriodEnd: z.boolean().default(true) });

/**
 * Cancels the user's live subscription. Default: at the end of the paid period (no refund, Pro stays
 * until then). atPeriodEnd=false ends access immediately.
 */
export async function POST(req: Request) {
  const who = await requireBillingUser();
  if (who instanceof NextResponse) return who;
  const parsed = body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return jsonError(400, "invalid_body");
  const { atPeriodEnd } = parsed.data;

  const sub = await findLiveSubscription(who.userId);
  if (!sub) return jsonError(404, "no_active_subscription");

  if (sub.provider === "RAZORPAY" && sub.providerSubscriptionId) {
    await cancelSubscription(sub.providerSubscriptionId, atPeriodEnd);
  }
  await prisma.subscription.update({
    where: { id: sub.id },
    data: atPeriodEnd
      ? { cancelAtPeriodEnd: true }
      : { status: "CANCELLED", cancelledAt: new Date(), currentPeriodEnd: new Date() },
  });
  const tier = await recomputeUserTier(who.userId);
  await refreshSessionClaims();
  return NextResponse.json({ ok: true, tier, accessUntil: atPeriodEnd ? sub.currentPeriodEnd : null });
}
