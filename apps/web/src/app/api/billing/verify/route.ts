import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { mockSecret, paymentMode, razorpayConfig } from "@/lib/billing/config";
import { verifySubscriptionPaymentSignature } from "@/lib/billing/signature";
import { fetchPayment, fetchSubscription } from "@/lib/billing/razorpay";
import { handleSubscriptionEvent, recomputeUserTier } from "@/lib/billing/service";
import { mockActivation } from "@/lib/billing/mock";
import { jsonError, refreshSessionClaims, requireBillingUser } from "@/lib/billing/http";

const body = z.object({
  razorpay_payment_id: z.string().min(1),
  razorpay_subscription_id: z.string().min(1),
  razorpay_signature: z.string().min(1),
});

/**
 * Called by the client after checkout succeeds. Verifies the checkout signature, then applies the
 * activation + first charge right away so the user gets Pro without waiting for the webhook.
 * Webhooks later replay the same events idempotently.
 */
export async function POST(req: Request) {
  const who = await requireBillingUser();
  if (who instanceof NextResponse) return who;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(400, "invalid_body");
  const { razorpay_payment_id: paymentId, razorpay_subscription_id: subscriptionId, razorpay_signature: signature } = parsed.data;

  const sub = await prisma.subscription.findUnique({ where: { providerSubscriptionId: subscriptionId } });
  if (!sub || sub.userId !== who.userId) return jsonError(404, "subscription_not_found");

  const keySecret = sub.provider === "MOCK" ? mockSecret() : razorpayConfig().keySecret;
  if (sub.provider === "MOCK" && paymentMode() !== "mock") return jsonError(400, "mock_disabled");
  if (!verifySubscriptionPaymentSignature({ paymentId, subscriptionId, signature, keySecret })) {
    return jsonError(400, "invalid_signature");
  }

  if (sub.provider === "MOCK") {
    const { subscription, payment } = mockActivation(sub, paymentId);
    await handleSubscriptionEvent("subscription.activated", subscription);
    await handleSubscriptionEvent("subscription.charged", subscription, payment);
  } else {
    const [rs, rp] = await Promise.all([fetchSubscription(subscriptionId), fetchPayment(paymentId)]);
    if (rs.status === "active" || rs.status === "authenticated") {
      await handleSubscriptionEvent(rs.status === "active" ? "subscription.activated" : "subscription.authenticated", rs);
    }
    if (rp.status === "captured" && rs.status === "active") {
      await handleSubscriptionEvent("subscription.charged", rs, rp);
    }
  }

  const tier = await recomputeUserTier(who.userId);
  await refreshSessionClaims();
  return NextResponse.json({ ok: true, tier });
}
