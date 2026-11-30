import "server-only";
import { razorpayConfig } from "./config";

/** Minimal typed Razorpay REST client (no SDK dependency). */

export interface RazorpaySubscription {
  id: string;
  plan_id: string;
  status: "created" | "authenticated" | "active" | "pending" | "halted" | "cancelled" | "completed" | "expired" | "paused";
  current_start: number | null;
  current_end: number | null;
  charge_at: number | null;
  short_url?: string;
  notes?: Record<string, string>;
}

export interface RazorpayPayment {
  id: string;
  amount: number;
  currency: string;
  status: string;
  method: string;
  order_id?: string | null;
  invoice_id?: string | null;
  email?: string;
  created_at: number;
}

async function call<T>(method: "GET" | "POST" | "PATCH", path: string, body?: unknown): Promise<T> {
  const { keyId, keySecret } = razorpayConfig();
  const res = await fetch(`https://api.razorpay.com/v1${path}`, {
    method,
    headers: {
      Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = (json as { error?: { description?: string } }).error?.description ?? res.statusText;
    throw new Error(`Razorpay ${method} ${path} failed: ${msg}`);
  }
  return json as T;
}

export function createSubscription(args: { planId: string; totalCount: number; notes: Record<string, string> }) {
  return call<RazorpaySubscription>("POST", "/subscriptions", {
    plan_id: args.planId,
    total_count: args.totalCount,
    quantity: 1,
    customer_notify: 1,
    notes: args.notes,
  });
}

export function fetchSubscription(id: string) {
  return call<RazorpaySubscription>("GET", `/subscriptions/${id}`);
}

export function fetchPayment(id: string) {
  return call<RazorpayPayment>("GET", `/payments/${id}`);
}

export function cancelSubscription(id: string, atCycleEnd: boolean) {
  return call<RazorpaySubscription>("POST", `/subscriptions/${id}/cancel`, { cancel_at_cycle_end: atCycleEnd ? 1 : 0 });
}
