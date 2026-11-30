import { createHmac, timingSafeEqual } from "node:crypto";

export function hmacSha256Hex(secret: string, payload: string): string {
  return createHmac("sha256", secret).update(payload).digest("hex");
}

export function safeEqualHex(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/**
 * Checkout signature for subscriptions, per Razorpay docs:
 * HMAC_SHA256(razorpay_payment_id + "|" + razorpay_subscription_id, key_secret)
 */
export function subscriptionPaymentSignature(paymentId: string, subscriptionId: string, keySecret: string): string {
  return hmacSha256Hex(keySecret, `${paymentId}|${subscriptionId}`);
}

export function verifySubscriptionPaymentSignature(args: {
  paymentId: string;
  subscriptionId: string;
  signature: string;
  keySecret: string;
}): boolean {
  const expected = subscriptionPaymentSignature(args.paymentId, args.subscriptionId, args.keySecret);
  return safeEqualHex(expected, args.signature);
}

/** Webhook signature: HMAC_SHA256(raw request body, webhook_secret), sent as X-Razorpay-Signature. */
export function verifyWebhookSignature(rawBody: string, signature: string | null, webhookSecret: string): boolean {
  if (!signature) return false;
  return safeEqualHex(hmacSha256Hex(webhookSecret, rawBody), signature);
}
