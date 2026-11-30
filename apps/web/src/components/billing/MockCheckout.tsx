"use client";

import { useState } from "react";
import { formatINR } from "@/lib/plans";

export interface CheckoutResult {
  razorpay_payment_id: string;
  razorpay_subscription_id: string;
  razorpay_signature: string;
}

/**
 * Development stand-in for the payment gateway popup (PAYMENTS_MODE=mock). It returns a signed
 * payment the server verifies exactly like a real Razorpay response.
 */
export function MockCheckout(props: {
  subscriptionId: string;
  planName: string;
  amountPaise: number;
  email: string;
  onSuccess: (r: CheckoutResult) => Promise<void>;
  onClose: () => void;
}) {
  const [method, setMethod] = useState<"upi" | "card">("upi");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function pay(outcome: "success" | "failure") {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/billing/mock/pay", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subscriptionId: props.subscriptionId, method, outcome }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.message ?? body.error ?? "Payment failed");
      await props.onSuccess(body as CheckoutResult);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 p-4">
      <div role="dialog" aria-modal="true" aria-labelledby="mock-title" className="w-full max-w-sm overflow-hidden rounded-2xl border border-line bg-panel shadow-2xl">
        <div className="flex items-center justify-between bg-amber-400 px-4 py-1.5 text-[11px] font-bold uppercase tracking-wide text-zinc-950">
          <span>Mock payment mode</span><span>No real money moves</span>
        </div>
        <div className="p-5">
          <h2 id="mock-title" className="text-base font-semibold text-fg">NiftyLens {props.planName}</h2>
          <p className="text-xs text-muted">{props.email}</p>
          <p className="mt-3 text-3xl font-bold text-fg">{formatINR(props.amountPaise)}</p>
          <p className="text-xs text-fg0">Recurring subscription · {props.subscriptionId}</p>

          <fieldset className="mt-5 space-y-2">
            <legend className="mb-1 text-xs font-medium uppercase tracking-wide text-muted">Pay with</legend>
            {([
              ["upi", "UPI Autopay", "Approve a recurring mandate in your UPI app"],
              ["card", "Credit / Debit card", "Card saved for recurring charges (e-mandate)"],
            ] as const).map(([value, title, hint]) => (
              <label key={value} className={`flex cursor-pointer gap-3 rounded-lg border p-3 ${method === value ? "border-accent bg-accent/5" : "border-line"}`}>
                <input type="radio" name="method" value={value} checked={method === value} onChange={() => setMethod(value)} className="mt-1 accent-accent" />
                <span><span className="block text-sm text-fg">{title}</span><span className="block text-xs text-fg0">{hint}</span></span>
              </label>
            ))}
          </fieldset>

          {error && <p role="alert" className="mt-3 rounded bg-down/10 p-2 text-xs text-down">{error}</p>}

          <div className="mt-5 grid gap-2">
            <button disabled={busy} onClick={() => pay("success")} className="rounded-md bg-accent py-2.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60">
              {busy ? "Processing…" : `Simulate successful payment`}
            </button>
            <button disabled={busy} onClick={() => pay("failure")} className="rounded-md border border-line py-2 text-sm text-fg/85 hover:bg-panel-2 disabled:opacity-60">
              Simulate failed payment
            </button>
            <button disabled={busy} onClick={props.onClose} className="py-1 text-xs text-fg0 hover:text-fg/85">Cancel</button>
          </div>
        </div>
      </div>
    </div>
  );
}
