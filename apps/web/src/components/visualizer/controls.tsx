"use client";

import { useState } from "react";

export const inputCls =
  "num w-full rounded border border-line bg-panel-2 px-2 py-1 text-xs text-fg focus:border-accent focus:outline-none";

/**
 * Number input that lets the user type freely (empty, "26,1", "-") and commits only valid values.
 * Shows the committed value again on blur.
 */
export function NumField({
  value,
  onCommit,
  min = -Infinity,
  max = Infinity,
  decimals = 2,
  className = inputCls,
  placeholder,
  ...rest
}: {
  value: number | null;
  onCommit: (v: number) => void;
  min?: number;
  max?: number;
  decimals?: number;
  className?: string;
  placeholder?: string;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "min" | "max">) {
  const shown = value == null ? "" : String(Number(value.toFixed(decimals)));
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      {...rest}
      inputMode="decimal"
      placeholder={placeholder}
      value={draft ?? shown}
      onFocus={(e) => {
        setDraft(shown);
        e.target.select();
      }}
      onChange={(e) => {
        setDraft(e.target.value);
        const n = Number(e.target.value.replace(/,/g, ""));
        if (e.target.value.trim() !== "" && Number.isFinite(n) && n >= min && n <= max) onCommit(n);
      }}
      onBlur={() => setDraft(null)}
      onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
      className={className}
    />
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  tones,
  labels,
  ariaLabel,
}: {
  value: T;
  options: readonly T[];
  onChange: (v: T) => void;
  tones?: Partial<Record<T, string>>;
  labels?: Partial<Record<T, string>>;
  ariaLabel?: string;
}) {
  return (
    <div className="inline-flex overflow-hidden rounded border border-line text-[11px] font-semibold" role="group" aria-label={ariaLabel}>
      {options.map((o) => (
        <button
          key={o}
          type="button"
          aria-pressed={value === o}
          onClick={() => onChange(o)}
          className={`px-1.5 py-1 ${value === o ? (tones?.[o] ?? "bg-panel-2 text-fg") : "text-muted hover:text-fg"}`}
        >
          {labels?.[o] ?? o}
        </button>
      ))}
    </div>
  );
}

export function Panel({ title, right, children, className = "" }: { title: string; right?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={`rounded-lg border border-line bg-panel p-3 ${className}`}>
      <header className="mb-2.5 flex items-center gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-fg/90">{title}</h2>
        {right && <div className="ml-auto flex items-center gap-2">{right}</div>}
      </header>
      {children}
    </section>
  );
}

export const pnlTone = (n: number) => (n > 0.004 ? "text-up" : n < -0.004 ? "text-down" : "text-fg");
