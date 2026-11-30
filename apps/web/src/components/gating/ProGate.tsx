"use client";

import { FEATURE_LABELS, type Feature } from "@/lib/plans";
import { useTier } from "@/lib/use-tier";
import { useUpgradeModal } from "@/store/upgrade";

/**
 * Renders children for Pro users. Everyone else sees them blurred and inert under a lock overlay.
 * This is presentation only; the API enforces the same rule with HTTP 403.
 */
export function ProGate({ feature, children, className = "" }: { feature: Feature; children: React.ReactNode; className?: string }) {
  const { can, status } = useTier();
  const show = useUpgradeModal((s) => s.show);
  if (status !== "loading" && can(feature)) return <>{children}</>;

  return (
    <div className={`relative overflow-hidden rounded-lg ${className}`}>
      <div aria-hidden inert className="pointer-events-none select-none blur-[6px] saturate-50 opacity-60">
        {children}
      </div>
      {status !== "loading" && (
        <div className="absolute inset-0 flex items-center justify-center bg-bg/40 p-4">
          <div className="max-w-xs rounded-xl border border-line bg-panel/95 p-5 text-center shadow-2xl">
            <LockIcon />
            <p className="mt-2 text-sm font-semibold text-fg">{FEATURE_LABELS[feature]}</p>
            <p className="mt-1 text-xs text-muted">Available on NiftyLens Pro.</p>
            <button
              type="button"
              onClick={() => show(feature)}
              className="mt-4 w-full rounded-md bg-accent px-3 py-2 text-sm font-semibold text-white hover:opacity-90"
            >
              Upgrade to Pro
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function LockIcon({ className = "mx-auto h-6 w-6 text-amber-400" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className={className} aria-hidden>
      <rect x="4" y="11" width="16" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 1 1 8 0v4" />
    </svg>
  );
}

/** Inline lock badge for small controls (e.g. a disabled slider label). */
export function ProBadge() {
  return <span className="ml-1 rounded bg-amber-400/15 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-300">Pro</span>;
}
