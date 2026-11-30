import "server-only";
import { randomBytes } from "node:crypto";
import type { Subscription } from "@prisma/client";
import { PLANS } from "@/lib/plans";
import type { PaymentEntity, SubscriptionEntity } from "./service";

/**
 * Mock Payment Mode builds the same entities Razorpay would send, so activation, renewals and
 * failures run through the real handlers in service.ts.
 */

export type MockMethod = "upi" | "card";

/** The method is encoded in the id (pay_mock_upi_ab12...) so the verify step can recover it. */
export function newMockPaymentId(method: MockMethod = "upi"): string {
  return `pay_mock_${method}_${randomBytes(7).toString("hex")}`;
}

function methodFromId(paymentId: string): MockMethod {
  return paymentId.startsWith("pay_mock_card_") ? "card" : "upi";
}

export function addMonths(d: Date, months: number): Date {
  const r = new Date(d);
  r.setUTCMonth(r.getUTCMonth() + months);
  return r;
}

export function mockPeriod(sub: Subscription, start: Date): SubscriptionEntity {
  const end = addMonths(start, PLANS[sub.plan].periodMonths);
  return {
    id: sub.providerSubscriptionId!,
    status: "active",
    current_start: Math.floor(start.getTime() / 1000),
    current_end: Math.floor(end.getTime() / 1000),
  };
}

export function mockPayment(sub: Subscription, paymentId: string): PaymentEntity {
  return { id: paymentId, amount: PLANS[sub.plan].amountPaise, currency: "INR", method: methodFromId(paymentId), status: "captured", created_at: Math.floor(Date.now() / 1000) };
}

export function mockActivation(sub: Subscription, paymentId: string) {
  return { subscription: mockPeriod(sub, new Date()), payment: mockPayment(sub, paymentId) };
}

/** Next renewal: the period after the current one. */
export function mockRenewal(sub: Subscription) {
  const start = sub.currentPeriodEnd ?? new Date();
  return { subscription: mockPeriod(sub, start), payment: mockPayment(sub, newMockPaymentId()) };
}
