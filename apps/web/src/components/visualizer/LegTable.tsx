"use client";

import { fmtPnlFull, fmtPrice } from "@/lib/format";
import type { OptionType } from "@/lib/options/blackScholes";
import { theoreticalEntry, type Action, type Leg, type LegValuation, type Market } from "@/lib/options/portfolio";
import { NumField, Segmented, pnlTone } from "./controls";

const cell = "num w-full rounded border border-line bg-panel-2 px-1.5 py-1 text-right text-[11px] text-fg focus:border-accent focus:outline-none";

interface Props {
  legs: Leg[];
  market: Market;
  /** Simulated valuation per leg id (missing for disabled legs). */
  valuations: Map<string, LegValuation>;
  onChange: (id: string, patch: Partial<Omit<Leg, "id">>) => void;
  onDuplicate: (id: string) => void;
  onRemove: (id: string) => void;
}

export function LegTable({ legs, market, valuations, onChange, onDuplicate, onRemove }: Props) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[860px] border-collapse text-xs [&_td]:px-1 [&_td]:py-1 [&_th]:px-1 [&_th]:py-1">
        <thead className="text-left text-[10px] uppercase tracking-wider text-muted">
          <tr className="border-b border-line">
            <th className="w-8 font-normal">On</th>
            <th className="font-normal">Action</th>
            <th className="font-normal">Type</th>
            <th className="w-24 text-right font-normal">Strike</th>
            <th className="w-16 text-right font-normal">Lots</th>
            <th className="w-16 text-right font-normal">DTE</th>
            <th className="w-16 text-right font-normal">IV %</th>
            <th className="w-28 text-right font-normal" title="Per-unit entry premium. Blank = BSM theoretical price.">
              Entry prem.
            </th>
            <th className="text-right font-normal" title="Per-unit theoretical value in the simulated scenario">
              Sim value
            </th>
            <th className="text-right font-normal">Sim P&amp;L</th>
            <th className="text-right font-normal">Δ</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {legs.map((l) => {
            const v = valuations.get(l.id);
            const theo = theoreticalEntry(l, market);
            const overridden = l.premium != null;
            return (
              <tr key={l.id} className={`border-b border-line/50 ${l.enabled ? "" : "opacity-40"}`}>
                <td>
                  <input
                    type="checkbox"
                    aria-label="Enable leg"
                    checked={l.enabled}
                    onChange={(e) => onChange(l.id, { enabled: e.target.checked })}
                    className="h-3.5 w-3.5 accent-[#4f8cff]"
                  />
                </td>
                <td>
                  <Segmented<Action>
                    value={l.action}
                    options={["BUY", "SELL"]}
                    onChange={(action) => onChange(l.id, { action })}
                    tones={{ BUY: "bg-up/20 text-up", SELL: "bg-down/20 text-down" }}
                    ariaLabel="Action"
                  />
                </td>
                <td>
                  <Segmented<OptionType> value={l.type} options={["CALL", "PUT"]} onChange={(type) => onChange(l.id, { type })} ariaLabel="Option type" />
                </td>
                <td>
                  <NumField aria-label="Strike" value={l.strike} min={0.01} max={1e8} onCommit={(strike) => onChange(l.id, { strike })} className={cell} />
                </td>
                <td>
                  <NumField aria-label="Lots" value={l.lots} min={0} max={10000} decimals={0} onCommit={(n) => onChange(l.id, { lots: Math.round(n) })} className={cell} />
                </td>
                <td>
                  <NumField aria-label="Days to expiry" value={l.dte} min={0} max={3650} onCommit={(dte) => onChange(l.id, { dte })} className={cell} />
                </td>
                <td>
                  <NumField aria-label="Entry IV %" value={l.iv * 100} min={0} max={500} onCommit={(iv) => onChange(l.id, { iv: iv / 100 })} className={cell} />
                </td>
                <td>
                  <div className="flex items-center gap-1">
                    <NumField
                      aria-label="Entry premium"
                      value={l.premium}
                      placeholder={fmtPrice(theo)}
                      min={0}
                      max={1e8}
                      onCommit={(premium) => onChange(l.id, { premium })}
                      className={`${cell} ${overridden ? "border-amber-400/60" : ""}`}
                    />
                    <button
                      type="button"
                      title={overridden ? `Use BSM price ${fmtPrice(theo)}` : "BSM price"}
                      aria-label="Reset entry premium to BSM"
                      disabled={!overridden}
                      onClick={() => onChange(l.id, { premium: null })}
                      className="text-[11px] text-muted hover:text-fg disabled:opacity-30"
                    >
                      ↺
                    </button>
                  </div>
                  <div className="num mt-0.5 text-right text-[10px] text-muted">{overridden ? `BSM ${fmtPrice(theo)}` : "BSM"}</div>
                </td>
                <td className="num text-right text-fg">{v ? fmtPrice(v.value) : "–"}</td>
                <td className={`num text-right ${v ? pnlTone(v.pnl) : "text-muted"}`}>{v ? fmtPnlFull(v.pnl) : "–"}</td>
                <td className="num text-right text-fg/80">{v ? (Math.abs(v.delta) < 0.05 ? "0.0" : v.delta.toFixed(1)) : "–"}</td>
                <td className="whitespace-nowrap text-right">
                  <button type="button" title="Duplicate leg" aria-label="Duplicate leg" onClick={() => onDuplicate(l.id)} className="px-1 text-muted hover:text-fg">
                    ⧉
                  </button>
                  <button type="button" title="Delete leg" aria-label="Delete leg" onClick={() => onRemove(l.id)} className="px-1 text-muted hover:text-down">
                    ✕
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
