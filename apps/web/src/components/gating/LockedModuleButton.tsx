"use client";

import type { Feature } from "@/lib/plans";
import { useUpgradeModal } from "@/store/upgrade";

export function LockedModuleButton({ feature, label, className, children }: { feature: Feature; label: string; className?: string; children: React.ReactNode }) {
  const show = useUpgradeModal((s) => s.show);
  return (
    <button type="button" aria-label={`${label} (Pro): upgrade`} onClick={() => show(feature)} className={className}>
      {children}
    </button>
  );
}
