"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { PLANS, type PaidPlan } from "@/lib/plans";
import { MockCheckout, type CheckoutResult } from "./MockCheckout";

interface SubscribeResponse {
  mode: "mock" | "razorpay";
  keyId?: string;
  subscriptionId: string;
  plan: PaidPlan;
  planName: string;
  amountPaise: number;
  prefill: { name: string; email: string };
  error?: string;
  message?: string;
}

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => { open: () => void; on: (ev: string, cb: (r: unknown) => void) => void };
  }
}

function loadRazorpay(): Promise<void> {
  if (window.Razorpay) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://checkout.razorpay.com/v1/checkout.js";
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("Could not load Razorpay Checkout"));
    document.body.appendChild(s);
  });
}

const ERRORS: Record<string, string> = {
  already_subscribed: "You're already on this plan.",
  downgrade_not_supported: "You're on Annual. Cancel it first; Pro stays active until the paid period ends.",
  email_not_verified: "Verify your email before upgrading.",
  unauthenticated: "Please sign in first.",
};

export function CheckoutButton({ plan, label, className = "", onDone }: { plan: PaidPlan; label?: string; className?: string; onDone?: () => void }) {
  const router = useRouter();
  const { update } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mock, setMock] = useState<SubscribeResponse | null>(null);

  async function finish(result: CheckoutResult) {
    const res = await fetch("/api/billing/verify", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(result) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error === "invalid_signature" ? "Payment could not be verified." : (body.error ?? "Verification failed"));
    await update(); // sync the client session; the verify call already re-issued the cookie
    onDone?.();
    router.push("/account?upgraded=1");
    router.refresh();
  }

  async function start() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/billing/subscribe", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ plan }) });
      const data = (await res.json()) as SubscribeResponse;
      if (res.status === 401) return router.push(`/login?callbackUrl=/pricing`);
      if (!res.ok) throw new Error(ERRORS[data.error ?? ""] ?? data.message ?? "Could not start checkout.");

      if (data.mode === "mock") {
        setMock(data);
        return;
      }
      await loadRazorpay();
      const rzp = new window.Razorpay!({
        key: data.keyId,
        subscription_id: data.subscriptionId,
        name: "NiftyLens",
        description: `${data.planName} subscription`,
        prefill: { name: data.prefill.name, email: data.prefill.email },
        theme: { color: "#10b981" },
        handler: (r: CheckoutResult) => finish(r).catch((e: Error) => setError(e.message)).finally(() => setBusy(false)),
        modal: { ondismiss: () => setBusy(false) },
      });
      rzp.on("payment.failed", () => setError("Payment failed. You have not been charged."));
      rzp.open();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        disabled={busy}
        onClick={start}
        className={`rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white transition hover:opacity-90 disabled:cursor-wait disabled:opacity-60 ${className}`}
      >
        {busy ? "Opening checkout…" : (label ?? `Get ${PLANS[plan].name}`)}
      </button>
      {error && <p role="alert" className="mt-2 text-xs text-down">{error}</p>}
      {mock && (
        <MockCheckout
          subscriptionId={mock.subscriptionId}
          planName={mock.planName}
          amountPaise={mock.amountPaise}
          email={mock.prefill.email}
          onSuccess={async (r) => {
            await finish(r);
            setMock(null);
            setBusy(false);
          }}
          onClose={() => {
            setMock(null);
            setBusy(false);
          }}
        />
      )}
    </>
  );
}
