"use client";

import Link from "next/link";
import { fmtInt, fmtPrice } from "@/lib/format";
import { useStrategyStore } from "@/store/strategy";

/** Floating summary of the legs queued for the Strategy Builder (from the chain's +B / +S). */
export function StrategyTray({ symbol, flash }: { symbol: string; flash: string | null }) {
  const { legs, symbol: legSymbol, removeLeg, clear } = useStrategyStore();
  const mine = legSymbol === symbol ? legs : [];
  if (!mine.length && !flash) return null;

  return (
    <div className="pointer-events-none fixed inset-x-3 bottom-3 z-30 flex justify-end sm:inset-x-auto sm:right-4">
      <div className="pointer-events-auto w-full rounded-xl border border-line bg-panel/95 shadow-2xl backdrop-blur sm:w-80">
        {flash && <p className="border-b border-line px-3 py-1.5 text-xs text-fg/90">{flash}</p>}
        {mine.length > 0 && (
          <>
            <ul className="max-h-40 divide-y divide-line/60 overflow-y-auto text-xs">
              {mine.map((l) => (
                <li key={l.id} className="num flex items-center gap-2 px-3 py-1">
                  <span className={`w-4 font-bold ${l.side === "BUY" ? "text-up" : "text-down"}`}>{l.side === "BUY" ? "B" : "S"}</span>
                  <span className="text-fg">
                    {l.lots}× {fmtInt(l.strike)} {l.option_type}
                  </span>
                  <span className="text-muted">{l.expiry.slice(5)}</span>
                  <span className="ml-auto text-muted">{l.entry_price !== null ? fmtPrice(l.entry_price) : "LTP"}</span>
                  <button type="button" aria-label="Remove leg" onClick={() => removeLeg(l.id)} className="text-muted hover:text-down">
                    ✕
                  </button>
                </li>
              ))}
            </ul>
            <div className="flex items-center gap-2 border-t border-line px-3 py-2">
              <button type="button" onClick={clear} className="text-xs text-muted hover:text-fg">
                Clear
              </button>
              <Link href="/strategy" className="ml-auto rounded-md bg-accent px-3 py-1 text-xs font-semibold text-white hover:opacity-90">
                Analyse {mine.length} leg{mine.length > 1 ? "s" : ""} →
              </Link>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
