import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { subscriptionPaymentSignature, verifySubscriptionPaymentSignature, verifyWebhookSignature } from "@/lib/billing/signature";

describe("razorpay signatures", () => {
  const secret = "rzp_test_secret";

  it("matches Razorpay's documented subscription signature formula", () => {
    const expected = createHmac("sha256", secret).update("pay_29QQoUBi66xm2f|sub_00000000000001").digest("hex");
    expect(subscriptionPaymentSignature("pay_29QQoUBi66xm2f", "sub_00000000000001", secret)).toBe(expected);
  });

  it("verifies good and rejects tampered checkout signatures", () => {
    const signature = subscriptionPaymentSignature("pay_1", "sub_1", secret);
    expect(verifySubscriptionPaymentSignature({ paymentId: "pay_1", subscriptionId: "sub_1", signature, keySecret: secret })).toBe(true);
    expect(verifySubscriptionPaymentSignature({ paymentId: "pay_2", subscriptionId: "sub_1", signature, keySecret: secret })).toBe(false);
    expect(verifySubscriptionPaymentSignature({ paymentId: "pay_1", subscriptionId: "sub_1", signature: "00", keySecret: secret })).toBe(false);
  });

  it("verifies webhook bodies byte-for-byte", () => {
    const body = JSON.stringify({ event: "subscription.charged", payload: {} });
    const sig = createHmac("sha256", "whsec").update(body).digest("hex");
    expect(verifyWebhookSignature(body, sig, "whsec")).toBe(true);
    expect(verifyWebhookSignature(body + " ", sig, "whsec")).toBe(false);
    expect(verifyWebhookSignature(body, null, "whsec")).toBe(false);
  });
});
