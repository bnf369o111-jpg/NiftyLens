"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";

async function post(url: string, body: unknown) {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.message ?? json.error ?? "Request failed");
  return json;
}

export function CancelSubscription({ periodEnd }: { periodEnd: string }) {
  const router = useRouter();
  const { update } = useSession();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function cancel() {
    setBusy(true);
    setError(null);
    try {
      await post("/api/billing/cancel", { atPeriodEnd: true });
      await update();
      router.refresh();
      setConfirming(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!confirming) {
    return <button onClick={() => setConfirming(true)} className="rounded-md border border-line px-3 py-1.5 text-sm text-muted hover:border-down hover:text-down">Cancel subscription</button>;
  }
  return (
    <div className="rounded-md border border-down/40 bg-down/5 p-3 text-sm">
      <p className="text-fg">Cancel auto-renewal? You keep Pro until <strong>{periodEnd}</strong>. No further charges.</p>
      <div className="mt-2 flex gap-2">
        <button disabled={busy} onClick={cancel} className="rounded-md bg-down px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-60">{busy ? "Cancelling…" : "Yes, cancel"}</button>
        <button disabled={busy} onClick={() => setConfirming(false)} className="rounded-md border border-line px-3 py-1.5 text-sm text-muted">Keep Pro</button>
      </div>
      {error && <p className="mt-2 text-xs text-down">{error}</p>}
    </div>
  );
}

/** Mock mode only: fire renewal / failure / cancellation events to exercise the webhook handlers. */
export function MockTools() {
  const router = useRouter();
  const { update } = useSession();
  const [msg, setMsg] = useState<string | null>(null);
  async function fire(event: "charged" | "pending" | "halted" | "cancelled") {
    setMsg(null);
    try {
      const r = await post("/api/billing/mock/simulate", { event });
      await update();
      router.refresh();
      setMsg(`subscription.${event} applied. Tier is now ${r.tier}.`);
    } catch (e) {
      setMsg((e as Error).message);
    }
  }
  return (
    <div className="rounded-lg border border-dashed border-amber-400/40 p-3">
      <p className="text-xs font-semibold uppercase tracking-wide text-amber-300">Mock mode · simulate Razorpay events</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {(["charged", "pending", "halted", "cancelled"] as const).map((e) => (
          <button key={e} onClick={() => fire(e)} className="rounded border border-line px-2 py-1 font-mono text-xs text-muted hover:text-fg">subscription.{e}</button>
        ))}
      </div>
      {msg && <p className="mt-2 text-xs text-muted">{msg}</p>}
    </div>
  );
}
