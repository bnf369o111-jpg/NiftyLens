"use client";

import { useEffect, useState } from "react";
import { apiFetch, ProRequiredError } from "@/lib/api-client";

interface Me {
  tier: string;
  isPro: boolean;
  limits: { chain_strikes_each_side: number | null; max_strategy_legs: number | null; max_draft_portfolios: number | null };
}

/** Shows what FastAPI sees from the shared session cookie, and probes a Pro-only endpoint. */
export function BackendCheck() {
  const [me, setMe] = useState<Me | null>(null);
  const [pro, setPro] = useState<"ok" | "403" | "error" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<Me>("/me").then(setMe).catch((e) => setError(String(e)));
  }, []);

  async function probe() {
    try {
      await apiFetch("/pro/ping");
      setPro("ok");
    } catch (e) {
      setPro(e instanceof ProRequiredError ? "403" : "error");
    }
  }

  const fmt = (n: number | null) => (n === null ? "Unlimited" : String(n));
  return (
    <div className="rounded-xl border border-line bg-panel p-4 text-sm">
      <h2 className="font-semibold text-fg">API access check</h2>
      <p className="mt-0.5 text-xs text-muted">Read by the FastAPI backend from your session cookie.</p>
      {error && <p className="mt-3 text-down">API unreachable: {error}</p>}
      {me && (
        <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-4">
          <dt className="text-muted">Tier</dt><dd className="num text-fg">{me.tier}</dd>
          <dt className="text-muted">Chain strikes ±</dt><dd className="num text-fg">{fmt(me.limits.chain_strikes_each_side)}</dd>
          <dt className="text-muted">Strategy legs</dt><dd className="num text-fg">{fmt(me.limits.max_strategy_legs)}</dd>
          <dt className="text-muted">Draft portfolios</dt><dd className="num text-fg">{fmt(me.limits.max_draft_portfolios)}</dd>
        </dl>
      )}
      <div className="mt-3 flex items-center gap-3">
        <button onClick={probe} className="rounded border border-line px-2.5 py-1 text-xs text-muted hover:text-fg">Call a Pro-only endpoint</button>
        {pro === "ok" && <span className="text-xs text-up">200 OK</span>}
        {pro === "403" && <span className="text-xs text-down">403 PRO_REQUIRED</span>}
        {pro === "error" && <span className="text-xs text-down">Request failed</span>}
      </div>
    </div>
  );
}
