import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { mockSecret, paymentMode } from "@/lib/billing/config";
import { subscriptionPaymentSignature } from "@/lib/billing/signature";
import { newMockPaymentId } from "@/lib/billing/mock";
import { jsonError, requireBillingUser } from "@/lib/billing/http";

const body = z.object({
  subscriptionId: z.string().startsWith("sub_mock_"),
  method: z.enum(["upi", "card"]),
  outcome: z.enum(["success", "failure"]),
});

/**
 * Stands in for Razorpay Checkout in Mock Payment Mode: returns the same
 * {razorpay_payment_id, razorpay_subscription_id, razorpay_signature} triple, signed with the mock secret.
 */
export async function POST(req: Request) {
  if (paymentMode() !== "mock") return jsonError(404, "not_found");
  const who = await requireBillingUser();
  if (who instanceof NextResponse) return who;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(400, "invalid_body");

  const sub = await prisma.subscription.findUnique({ where: { providerSubscriptionId: parsed.data.subscriptionId } });
  if (!sub || sub.userId !== who.userId || sub.provider !== "MOCK") return jsonError(404, "subscription_not_found");

  if (parsed.data.outcome === "failure") {
    return jsonError(402, "payment_failed", {
      message: parsed.data.method === "upi" ? "UPI mandate was declined in the mock bank app." : "Card was declined by the mock issuer.",
    });
  }

  const paymentId = newMockPaymentId(parsed.data.method);
  return NextResponse.json({
    razorpay_payment_id: paymentId,
    razorpay_subscription_id: sub.providerSubscriptionId,
    razorpay_signature: subscriptionPaymentSignature(paymentId, sub.providerSubscriptionId!, mockSecret()),
  });
}
