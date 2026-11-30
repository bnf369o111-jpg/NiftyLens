"use client";

import Link from "next/link";
import { useEffect } from "react";
import { FEATURE_LABELS, PLANS, effectiveMonthlyRupees, formatINR } from "@/lib/plans";
import { useUpgradeModal } from "@/store/upgrade";
import { useTier } from "@/lib/use-tier";
import { CheckoutButton } from "@/components/billing/CheckoutButton";

export function UpgradeModal() {
  const { open, feature, close } = useUpgradeModal();
  const { signedIn } = useTier();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, close]);

  if (!open) return null;
  const monthly = PLANS.PRO_MONTHLY;
  const annual = PLANS.PRO_ANNUAL;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-0 sm:items-center sm:p-4" onClick={close}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="upgrade-title"
        className="w-full max-w-lg rounded-t-2xl border border-line bg-panel p-6 shadow-2xl sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="upgrade-title" className="text-lg font-semibold text-fg">
              {feature ? `Unlock ${FEATURE_LABELS[feature]}` : "Upgrade to NiftyLens Pro"}
            </h2>
            <p className="mt-1 text-sm text-muted">Everything in the terminal, no limits.</p>
          </div>
          <button onClick={close} aria-label="Close" className="rounded p-1 text-muted hover:bg-panel-2 hover:text-fg">✕</button>
        </div>

        <ul className="mt-4 grid grid-cols-1 gap-1.5 text-sm text-fg/85 sm:grid-cols-2">
          {monthly.features.map((f) => (
            <li key={f} className="flex gap-2"><span className="text-up">✓</span>{f}</li>
          ))}
        </ul>

        <div className="mt-5 grid gap-3 sm:grid-cols-2">
          {[annual, monthly].map((p) => (
            <div key={p.id} className={`rounded-xl border p-4 ${p.id === "PRO_ANNUAL" ? "border-accent/60 bg-accent/5" : "border-line"}`}>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-semibold text-fg">{p.name}</span>
                {p.badges.map((b) => (
                  <span key={b} className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${b === "Best Value" ? "bg-amber-400 text-zinc-950" : "bg-up/15 text-up"}`}>{b}</span>
                ))}
              </div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="text-2xl font-bold text-fg">{formatINR(p.amountPaise)}</span>
                <span className="text-sm text-fg0 line-through">{formatINR(p.originalAmountPaise!)}</span>
                <span className="text-xs text-muted">/ {p.periodLabel}</span>
              </div>
              {p.periodMonths > 1 && <p className="text-xs text-accent">≈ ₹{effectiveMonthlyRupees(p).toFixed(2)}/month</p>}
              <div className="mt-3">
                {signedIn ? (
                  <CheckoutButton plan={p.id as "PRO_MONTHLY" | "PRO_ANNUAL"} onDone={close} className="w-full" />
                ) : (
                  <Link href={`/signup?callbackUrl=/pricing`} onClick={close} className="block rounded-md bg-accent px-3 py-2 text-center text-sm font-semibold text-white hover:opacity-90">
                    Sign up to upgrade
                  </Link>
                )}
              </div>
            </div>
          ))}
        </div>
        <p className="mt-4 text-center text-xs text-fg0">
          UPI Autopay or card. Cancel anytime. <Link href="/pricing" onClick={close} className="underline hover:text-fg/85">Compare plans</Link>
        </p>
      </div>
    </div>
  );
}
