import type { PaidPlan } from "@/lib/plans";

export type PaymentMode = "mock" | "razorpay";

/**
 * PAYMENTS_MODE=razorpay uses live/test Razorpay keys. Anything else (or missing keys) falls back to
 * the built-in mock gateway so checkout works with zero setup.
 */
export function paymentMode(): PaymentMode {
  const wanted = (process.env.PAYMENTS_MODE ?? "mock").toLowerCase();
  if (wanted === "razorpay" && process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET) return "razorpay";
  return "mock";
}

export function razorpayConfig() {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!keyId || !keySecret) throw new Error("RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET are not set");
  return {
    keyId,
    keySecret,
    webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET ?? "",
    planIds: {
      PRO_MONTHLY: process.env.RAZORPAY_PLAN_ID_PRO_MONTHLY ?? "",
      PRO_ANNUAL: process.env.RAZORPAY_PLAN_ID_PRO_ANNUAL ?? "",
    } satisfies Record<PaidPlan, string>,
  };
}

/** Secret used to sign mock checkout responses, so mock payments go through the same verification path. */
export function mockSecret(): string {
  return process.env.MOCK_PAYMENT_SECRET ?? process.env.AUTH_SECRET ?? "niftylens-mock-secret";
}

/** Number of billing cycles a Razorpay subscription is created for (Razorpay requires a finite count). */
export const TOTAL_COUNT: Record<PaidPlan, number> = { PRO_MONTHLY: 120, PRO_ANNUAL: 10 };

export function sellerDetails() {
  return {
    legalName: process.env.SELLER_LEGAL_NAME ?? "NiftyLens Analytics (set SELLER_LEGAL_NAME)",
    address: process.env.SELLER_ADDRESS ?? "Set SELLER_ADDRESS in .env",
    gstin: process.env.SELLER_GSTIN ?? "",
    state: process.env.SELLER_STATE ?? "Karnataka",
    sacCode: process.env.SELLER_SAC_CODE ?? "998439",
    email: process.env.SELLER_SUPPORT_EMAIL ?? "support@example.com",
  };
}
