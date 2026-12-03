"use client";

import { ProBadge, ProGate } from "@/components/gating/ProGate";
import { fmtPrice } from "@/lib/format";
import type { WhatIfIn } from "@/lib/types";
import { isDefaultWhatIf } from "@/store/strategy";

interface Props {
  whatIf: WhatIfIn;
  onChange: (patch: Partial<WhatIfIn>) => void;
  onReset: () => void;
  spot: number;
  /** Days to the nearest leg expiry: the date slider can't go past it. */
  daysToExpiry: number;
}

function Slider({
  label,
  value,
  display,
  min,
  max,
  step,
  onChange,
}: {
  label: string;
  value: number;
  display: string;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
}) {
  return (
    <label className="block">
      <span className="flex items-baseline justify-between text-xs">
        <span className="text-muted">{label}</span>
        <span className="num text-fg">{display}</span>
      </span>
      <input
        type="range"
        className="slider mt-2 w-full"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <span className="num mt-0.5 flex justify-between text-[10px] text-muted/70">
        <span>{min}</span>
        <span>{max}</span>
      </span>
    </label>
  );
}

function fmtTarget(days: number): string {
  const d = new Date(Date.now() + days * 86_400_000);
  return d.toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" });
}

export function WhatIfPanel({ whatIf, onChange, onReset, spot, daysToExpiry }: Props) {
  const step = daysToExpiry > 5 ? 0.25 : 0.05;
  // A whole number of steps, so the slider can reach its end.
  const maxDays = Math.max(0, Number((Math.floor(daysToExpiry / step) * step).toFixed(2)));
  const days = Math.min(whatIf.days_forward ?? 0, maxDays);
  const target = spot * (1 + whatIf.spot_change_pct / 100);

  return (
    <ProGate feature="whatIfSliders" className="min-h-52">
      <section className="rounded-lg border border-line bg-panel p-3">
        <header className="mb-3 flex items-center gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-fg/90">What-If simulator</h3>
          <ProBadge />
          <button
            type="button"
            onClick={onReset}
            disabled={isDefaultWhatIf(whatIf)}
            className="ml-auto text-xs text-muted hover:text-fg disabled:opacity-40"
          >
            Reset
          </button>
        </header>
        <div className="grid gap-4 sm:grid-cols-3">
          <Slider
            label="Target spot"
            value={whatIf.spot_change_pct}
            display={`${fmtPrice(target)} (${whatIf.spot_change_pct >= 0 ? "+" : ""}${whatIf.spot_change_pct.toFixed(1)}%)`}
            min={-10}
            max={10}
            step={0.1}
            onChange={(v) => onChange({ spot_change_pct: v })}
          />
          <Slider
            label="Target date"
            value={days}
            display={`${fmtTarget(days)} · ${Math.max(0, daysToExpiry - days).toFixed(2)}d left`}
            min={0}
            max={maxDays}
            step={step}
            onChange={(v) => onChange({ days_forward: v > 0 ? v : null })}
          />
          <Slider
            label="IV shift (vol points)"
            value={whatIf.iv_shift}
            display={`${whatIf.iv_shift >= 0 ? "+" : ""}${whatIf.iv_shift.toFixed(1)}`}
            min={-20}
            max={20}
            step={0.5}
            onChange={(v) => onChange({ iv_shift: v })}
          />
        </div>
      </section>
    </ProGate>
  );
}
