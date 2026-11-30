"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { fmtExpiry, fmtInt, fmtLakh, fmtPct, fmtPrice } from "@/lib/format";
import type { Instrument, OptionChain, OptionQuote } from "@/lib/types";
import { useMarketStore } from "@/store/market";
import { useUpgradeModal } from "@/store/upgrade";

const POLL_MS = 1000;

function Stat({ label, value, tone }: { label: string; value: string; tone?: "up" | "down" }) {
  const color = tone === "up" ? "text-up" : tone === "down" ? "text-down" : "text-fg";
  return (
    <div className="flex flex-col">
      <span className="text-[11px] uppercase tracking-wide text-muted">{label}</span>
      <span className={`num text-sm ${color}`}>{value}</span>
    </div>
  );
}

// Free plan: the API returns null Greeks; show a muted placeholder instead.
const LOCKED = "text-muted/50";
const greek = (v: number | null, digits: number) => (v === null ? "··" : v.toFixed(digits));

const tone = (n: number) => (n > 0 ? "text-up" : n < 0 ? "text-down" : "text-muted");

function Side({ q, reverse }: { q: OptionQuote; reverse?: boolean }) {
  // ITM side gets a tinted background, as on NSE/Sensibull chains.
  const bg = q.moneyness === "ITM" ? "bg-itm" : "";
  const cells: [string, string, string?][] = [
    ["oi", fmtLakh(q.oi)],
    ["coi", fmtLakh(q.oi_change), tone(q.oi_change)],
    ["vol", fmtLakh(q.volume)],
    ["iv", q.iv.toFixed(1)],
    ["delta", greek(q.delta, 2), q.delta === null ? LOCKED : undefined],
    ["theta", greek(q.theta, 1), q.theta === null ? LOCKED : undefined],
    ["vega", greek(q.vega, 1), q.vega === null ? LOCKED : undefined],
    ["ltp", fmtPrice(q.ltp), "font-medium text-fg"],
    ["chg", fmtPct(q.change_pct), tone(q.change_pct)],
  ];
  if (reverse) cells.reverse();
  return (
    <>
      {cells.map(([key, text, cls]) => (
        <td key={key} className={`${cls ?? ""} ${bg}`}>
          {text}
        </td>
      ))}
    </>
  );
}

const COLS = ["OI", "Chg OI", "Volume", "IV", "Delta", "Theta", "Vega", "LTP", "Chg %"];

export function ChainView() {
  const { symbol, expiry, strikes, setSymbol, setExpiry, setStrikes } = useMarketStore();
  const [instruments, setInstruments] = useState<Instrument[]>([]);
  const [chain, setChain] = useState<OptionChain | null>(null);
  const [error, setError] = useState<string | null>(null);
  const showUpgrade = useUpgradeModal((s) => s.show);
  const cap = chain?.access?.strikes_each_side_cap ?? null;

  useEffect(() => {
    api.instruments().then(setInstruments).catch((e) => setError(String(e)));
  }, []);

  useEffect(() => {
    let alive = true;
    const load = () =>
      api
        .chain(symbol, expiry ?? undefined, strikes)
        .then((c) => alive && (setChain(c), setError(null)))
        .catch((e) => alive && setError(String(e)));
    load();
    const id = setInterval(load, POLL_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [symbol, expiry, strikes]);

  return (
    <div className="flex flex-col">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-line bg-panel px-4 py-2">
        <select
          value={symbol}
          onChange={(e) => setSymbol(e.target.value)}
          className="rounded border border-line bg-panel-2 px-2 py-1 text-sm"
        >
          {instruments.map((i) => (
            <option key={i.symbol} value={i.symbol}>
              {i.symbol}
            </option>
          ))}
        </select>
        <select
          value={expiry ?? chain?.expiry ?? ""}
          onChange={(e) => setExpiry(e.target.value)}
          className="rounded border border-line bg-panel-2 px-2 py-1 text-sm"
        >
          {chain?.expiries.map((x) => (
            <option key={x} value={x}>
              {fmtExpiry(x)}
            </option>
          ))}
        </select>
        <select
          value={strikes}
          onChange={(e) => {
            const n = Number(e.target.value);
            if (cap !== null && n > cap) showUpgrade("fullOptionChain");
            setStrikes(n);
          }}
          className="rounded border border-line bg-panel-2 px-2 py-1 text-sm"
        >
          {[5, 10, 15, 20, 30].map((n) => (
            <option key={n} value={n}>
              ±{n} strikes{cap !== null && n > cap ? " (Pro)" : ""}
            </option>
          ))}
        </select>
        {chain && (
          <>
            <Stat
              label="Spot"
              value={`${fmtPrice(chain.spot)} (${fmtPct(chain.spot_change_pct)})`}
              tone={chain.spot_change >= 0 ? "up" : "down"}
            />
            <Stat label="Futures" value={fmtPrice(chain.futures)} />
            <Stat label="India VIX" value={chain.vix.toFixed(2)} />
            <Stat label="PCR" value={chain.pcr.toFixed(2)} />
            <Stat label="Max Pain" value={fmtInt(chain.max_pain)} />
            <Stat label="Lot" value={String(chain.lot_size)} />
            <Stat label="DTE" value={chain.days_to_expiry.toFixed(1)} />
            <span className="ml-auto text-xs text-muted">
              {chain.market_status} ·{" "}
              {new Date(chain.timestamp).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata" })} IST
            </span>
          </>
        )}
      </div>

      {error && <p className="px-4 py-2 text-sm text-down">Could not load chain: {error}</p>}

      {chain?.access?.greeks_hidden && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-panel-2 px-4 py-1.5 text-xs text-muted">
          <span>
            Free plan: ATM ± {cap} strikes, Greeks hidden.
          </span>
          <button type="button" onClick={() => showUpgrade("fullOptionChain")} className="font-semibold text-accent hover:underline">
            Unlock all strikes + Greeks with Pro
          </button>
        </div>
      )}

      {chain && (
        <div className="overflow-x-auto">
          <table className="num w-full border-collapse text-right text-xs [&_td]:px-2 [&_td]:py-1 [&_th]:px-2 [&_th]:py-1.5">
            <thead className="sticky top-0 bg-panel text-[11px] text-muted">
              <tr>
                <th colSpan={9} className="text-center text-up">CALLS (CE)</th>
                <th className="text-center">Strike</th>
                <th colSpan={9} className="text-center text-down">PUTS (PE)</th>
              </tr>
              <tr className="border-b border-line">
                {COLS.map((c) => <th key={`c${c}`} className="font-normal">{c}</th>)}
                <th className="text-center font-normal">Strike</th>
                {[...COLS].reverse().map((c) => <th key={`p${c}`} className="font-normal">{c}</th>)}
              </tr>
            </thead>
            <tbody>
              {chain.rows.map((r) => {
                const atm = r.strike === chain.atm_strike;
                return (
                  <tr key={r.strike} className={`border-b border-line/50 ${atm ? "outline outline-1 outline-accent" : ""}`}>
                    <Side q={r.ce} />
                    <td className={`bg-panel-2 text-center font-semibold ${atm ? "text-accent" : ""}`}>
                      {fmtInt(r.strike)}
                    </td>
                    <Side q={r.pe} reverse />
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
