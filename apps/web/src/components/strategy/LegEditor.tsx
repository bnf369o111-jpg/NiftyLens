"use client";

import { fmtInt, fmtPnlFull, fmtPrice } from "@/lib/format";
import type { LegOut, OptionChain, OptionType, Side } from "@/lib/types";
import type { BuilderLeg } from "@/store/strategy";

interface Props {
  legs: BuilderLeg[];
  /** Analysis rows, index-aligned with `legs` (null while loading or when analysis is off). */
  out: LegOut[] | null;
  chains: Record<string, OptionChain>;
  expiries: string[];
  onChange: (id: string, patch: Partial<Omit<BuilderLeg, "id">>) => void;
  onRemove: (id: string) => void;
}

const ctl = "rounded border border-line bg-panel-2 px-1 py-1 text-[11px] focus:border-accent focus:outline-none";
const shortExpiry = (iso: string) =>
  new Date(`${iso}T00:00:00+05:30`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: "Asia/Kolkata" });

function ltpOf(chain: OptionChain | undefined, strike: number, type: OptionType): number | null {
  const row = chain?.rows.find((r) => r.strike === strike);
  return row ? (type === "CE" ? row.ce.ltp : row.pe.ltp) : null;
}

function Toggle<T extends string>({ value, options, onChange, tones }: { value: T; options: T[]; onChange: (v: T) => void; tones?: Record<string, string> }) {
  return (
    <div className="inline-flex overflow-hidden rounded border border-line text-[11px] font-bold">
      {options.map((o) => (
        <button
          key={o}
          type="button"
          aria-pressed={value === o}
          onClick={() => onChange(o)}
          className={`px-1.5 py-1 ${value === o ? (tones?.[o] ?? "bg-panel-2 text-fg") : "text-muted hover:text-fg"}`}
        >
          {o === "BUY" ? "B" : o === "SELL" ? "S" : o}
        </button>
      ))}
    </div>
  );
}

export function LegEditor({ legs, out, chains, expiries, onChange, onRemove }: Props) {
  // A contract change re-prices the entry at that contract's LTP (as when adding from the chain).
  const reprice = (l: BuilderLeg, patch: Partial<Pick<BuilderLeg, "strike" | "expiry" | "option_type">>) => {
    const next = { ...l, ...patch };
    onChange(l.id, { ...patch, entry_price: ltpOf(chains[next.expiry], next.strike, next.option_type) });
  };

  return (
    <div className="overflow-x-auto">
      <table className="num w-full border-collapse text-xs [&_td]:whitespace-nowrap [&_td]:px-1 [&_td]:py-1 [&_th]:px-1 [&_th]:py-1">
        <thead className="text-left text-[10px] uppercase tracking-wider text-muted">
          <tr className="border-b border-line">
            <th className="font-normal">B/S</th>
            <th className="font-normal">Expiry</th>
            <th className="font-normal">Strike</th>
            <th className="font-normal">Type</th>
            <th className="font-normal">Lots</th>
            <th className="text-right font-normal">Entry / LTP</th>
            <th className="text-right font-normal">P&amp;L</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {legs.map((l, i) => {
            const o = out?.[i];
            const chain = chains[l.expiry];
            const strikes = chain ? chain.rows.map((r) => r.strike) : [];
            if (!strikes.includes(l.strike)) strikes.push(l.strike);
            strikes.sort((a, b) => a - b);
            const exps = expiries.includes(l.expiry) ? expiries : [l.expiry, ...expiries];
            return (
              <tr key={l.id} className="border-b border-line/50">
                <td>
                  <Toggle<Side>
                    value={l.side}
                    options={["BUY", "SELL"]}
                    onChange={(side) => onChange(l.id, { side })}
                    tones={{ BUY: "bg-up/20 text-up", SELL: "bg-down/20 text-down" }}
                  />
                </td>
                <td>
                  <select aria-label="Expiry" value={l.expiry} onChange={(e) => reprice(l, { expiry: e.target.value })} className={`${ctl} w-[4.5rem]`}>
                    {exps.map((x) => (
                      <option key={x} value={x}>
                        {shortExpiry(x)}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <select aria-label="Strike" value={l.strike} onChange={(e) => reprice(l, { strike: Number(e.target.value) })} className={`${ctl} w-[5.25rem]`}>
                    {strikes.map((s) => (
                      <option key={s} value={s}>
                        {fmtInt(s)}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <Toggle<OptionType> value={l.option_type} options={["CE", "PE"]} onChange={(t) => reprice(l, { option_type: t })} />
                </td>
                <td>
                  <div className="inline-flex items-center rounded border border-line">
                    <button type="button" aria-label="Fewer lots" onClick={() => onChange(l.id, { lots: Math.max(1, l.lots - 1) })} className="px-1 text-muted hover:text-fg">
                      −
                    </button>
                    <input
                      aria-label="Lots"
                      inputMode="numeric"
                      value={l.lots}
                      onChange={(e) => {
                        const n = Math.round(Number(e.target.value));
                        if (Number.isFinite(n) && n >= 1 && n <= 1000) onChange(l.id, { lots: n });
                      }}
                      className="w-7 bg-transparent text-center text-[11px] focus:outline-none"
                    />
                    <button type="button" aria-label="More lots" onClick={() => onChange(l.id, { lots: Math.min(1000, l.lots + 1) })} className="px-1 text-muted hover:text-fg">
                      +
                    </button>
                  </div>
                </td>
                <td className="text-right">
                  <input
                    aria-label="Entry price"
                    inputMode="decimal"
                    placeholder={o ? fmtPrice(o.ltp) : "LTP"}
                    defaultValue={l.entry_price ?? ""}
                    key={`${l.id}-${l.strike}-${l.expiry}-${l.option_type}-${l.entry_price}`}
                    onBlur={(e) => {
                      const v = e.target.value.trim();
                      const n = Number(v);
                      onChange(l.id, { entry_price: v === "" || !Number.isFinite(n) || n < 0 ? null : n });
                    }}
                    onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
                    className={`${ctl} w-16 text-right`}
                  />
                  <div className="mt-0.5 text-[10px] text-muted">LTP {o ? fmtPrice(o.ltp) : "–"}</div>
                </td>
                <td className={`text-right ${!o ? "text-muted" : o.pnl > 0 ? "text-up" : o.pnl < 0 ? "text-down" : "text-fg"}`}>{o ? fmtPnlFull(o.pnl) : "–"}</td>
                <td className="text-right">
                  <button type="button" aria-label="Remove leg" onClick={() => onRemove(l.id)} className="px-1 text-muted hover:text-down">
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
