"use client";

import Link from "next/link";
import { Fragment, useEffect, useMemo, useState } from "react";
import { api } from "@/lib/api";
import { fmtExpiry, fmtInt, fmtLakh, fmtPct, fmtPrice } from "@/lib/format";
import type { ChainRow, Instrument, OptionChain as Chain, OptionQuote, OptionType, Side } from "@/lib/types";
import { useChainStream, type StreamMode } from "@/lib/use-chain-stream";
import { useTier } from "@/lib/use-tier";
import { useMarketStore } from "@/store/market";
import { useStrategyStore } from "@/store/strategy";
import { useUpgradeModal } from "@/store/upgrade";
import { LockIcon } from "@/components/gating/ProGate";
import { StrategyTray } from "./StrategyTray";

// ------------------------------------------------------------------ columns

type ColKey = "oi" | "coi" | "vol" | "iv" | "delta" | "theta" | "vega" | "ltp" | "chg";
interface Col {
  key: ColKey;
  label: string;
  /** Hidden on narrow screens so the core columns fit a phone. */
  responsive?: string;
  greek?: boolean;
}
// Order for the CE side (outermost first); the PE side mirrors it.
const COLS: Col[] = [
  { key: "oi", label: "OI" },
  { key: "coi", label: "Chg OI", responsive: "hidden sm:table-cell" },
  { key: "vol", label: "Volume", responsive: "hidden lg:table-cell" },
  { key: "iv", label: "IV", responsive: "hidden md:table-cell" },
  { key: "delta", label: "Delta", responsive: "hidden md:table-cell", greek: true },
  { key: "theta", label: "Theta", responsive: "hidden xl:table-cell", greek: true },
  { key: "vega", label: "Vega", responsive: "hidden xl:table-cell", greek: true },
  { key: "ltp", label: "LTP" },
  { key: "chg", label: "Chg %", responsive: "hidden lg:table-cell" },
];

// Visible CE (or PE) columns per breakpoint, matching the `responsive` classes above. Cells that
// span a whole side use these instead of a fixed colSpan, which would add phantom columns
// when some columns are display:none.
const SPANS: [number, string][] = [
  [2, "sm:hidden"],
  [3, "hidden sm:table-cell md:hidden"],
  [5, "hidden md:table-cell lg:hidden"],
  [7, "hidden lg:table-cell xl:hidden"],
  [9, "hidden xl:table-cell"],
];
function SideSpan({ as: Tag = "td", className = "", children }: { as?: "td" | "th"; className?: string; children?: React.ReactNode }) {
  return (
    <>
      {SPANS.map(([n, bp]) => (
        <Tag key={n} colSpan={n} className={`${bp} ${className}`}>
          {children}
        </Tag>
      ))}
    </>
  );
}

const tone = (n: number) => (n > 0 ? "text-up" : n < 0 ? "text-down" : "text-muted");
const greek = (v: number | null, digits: number) => (v === null ? "··" : v.toFixed(digits));

// ------------------------------------------------------------------ cells

interface SideProps {
  q: OptionQuote;
  prevLtp: number | undefined;
  type: OptionType;
  maxOi: number;
  onAdd: (type: OptionType, side: Side, q: OptionQuote) => void;
}

function TradeButtons({ type, q, onAdd }: Pick<SideProps, "type" | "q" | "onAdd">) {
  const btn = "h-5 w-5 rounded text-[10px] font-bold leading-5 text-white shadow focus:outline-none focus-visible:ring-2 focus-visible:ring-accent";
  return (
    <span
      className={`absolute inset-y-0 left-1 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100`}
    >
      <button type="button" title={`Buy ${type}`} aria-label={`Buy ${type} at ${q.ltp}`} onClick={() => onAdd(type, "BUY", q)} className={`${btn} bg-up hover:brightness-110`}>
        B
      </button>
      <button type="button" title={`Sell ${type}`} aria-label={`Sell ${type} at ${q.ltp}`} onClick={() => onAdd(type, "SELL", q)} className={`${btn} bg-down hover:brightness-110`}>
        S
      </button>
    </span>
  );
}

function SideCells({ q, prevLtp, type, maxOi, onAdd }: SideProps) {
  const itm = q.moneyness === "ITM" ? "bg-itm" : "";
  const oiShare = maxOi > 0 ? Math.min(1, q.oi / maxOi) : 0;
  const tick = prevLtp === undefined || prevLtp === q.ltp ? "" : q.ltp > prevLtp ? "flash-up" : "flash-down";

  const cell = (c: Col) => {
    const cls = `${c.responsive ?? ""} ${itm}`;
    switch (c.key) {
      case "oi":
        return (
          <td key={c.key} className={`relative ${cls}`}>
            <span
              aria-hidden
              className={`absolute inset-y-1 ${type === "CE" ? "right-0 bg-down/25" : "left-0 bg-up/25"} rounded-sm`}
              style={{ width: `${(oiShare * 100).toFixed(1)}%` }}
            />
            <span className={`relative ${oiShare === 1 ? "font-semibold text-fg" : ""}`}>{fmtLakh(q.oi)}</span>
          </td>
        );
      case "coi":
        return <td key={c.key} className={`${cls} ${tone(q.oi_change)}`}>{fmtLakh(q.oi_change)}</td>;
      case "vol":
        return <td key={c.key} className={cls}>{fmtLakh(q.volume)}</td>;
      case "iv":
        return <td key={c.key} className={cls}>{q.iv ? q.iv.toFixed(1) : "–"}</td>;
      case "delta":
        return <td key={c.key} className={`${cls} ${q.delta === null ? "text-muted/50" : ""}`}>{greek(q.delta, 2)}</td>;
      case "theta":
        return <td key={c.key} className={`${cls} ${q.theta === null ? "text-muted/50" : ""}`}>{greek(q.theta, 1)}</td>;
      case "vega":
        return <td key={c.key} className={`${cls} ${q.vega === null ? "text-muted/50" : ""}`}>{greek(q.vega, 1)}</td>;
      case "ltp":
        return (
          <td key={c.key} className={`group relative min-w-[5.5rem] font-medium text-fg ${cls}`}>
            <span key={q.ltp} className={`rounded px-0.5 ${tick}`}>{fmtPrice(q.ltp)}</span>
            <TradeButtons type={type} q={q} onAdd={onAdd} />
          </td>
        );
      case "chg":
        return <td key={c.key} className={`${cls} ${tone(q.change_pct)}`}>{fmtPct(q.change_pct)}</td>;
    }
  };
  const cols = type === "CE" ? COLS : [...COLS].reverse();
  return <>{cols.map(cell)}</>;
}

// ------------------------------------------------------------------ top bar

function Stat({ label, value, sub, tone: t }: { label: string; value: string; sub?: string; tone?: string }) {
  return (
    <div className="flex min-w-0 flex-col leading-tight">
      <span className="text-[10px] uppercase tracking-wider text-muted">{label}</span>
      <span className={`num whitespace-nowrap text-sm ${t ?? "text-fg"}`}>
        {value}
        {sub && <span className={`ml-1 text-[11px] ${t ?? "text-muted"}`}>{sub}</span>}
      </span>
    </div>
  );
}

function LiveBadge({ mode, status }: { mode: StreamMode; status?: string }) {
  const live = mode === "live";
  return (
    <span className="flex items-center gap-2 text-[11px] font-semibold tracking-wide text-muted">
      <span className="flex items-center gap-1.5" title={live ? "Streaming over WebSocket" : "WebSocket unavailable, refreshing over HTTP"}>
        <span className={`h-1.5 w-1.5 rounded-full ${live ? "animate-pulse bg-up" : "bg-amber-400"}`} />
        {live ? "LIVE" : mode === "polling" ? "POLLING" : "CONNECTING"}
      </span>
      {status && status !== "OPEN" && (
        <span className="rounded bg-panel-2 px-1.5 py-0.5 font-normal text-muted">{status === "PRE_OPEN" ? "Pre-open" : "Market closed"}</span>
      )}
    </span>
  );
}

function atmIv(chain: Chain): number | null {
  const row = chain.rows.find((r) => r.strike === chain.atm_strike);
  if (!row) return null;
  const ivs = [row.ce.iv, row.pe.iv].filter((x) => x > 0);
  return ivs.length ? ivs.reduce((a, b) => a + b, 0) / ivs.length : null;
}

function TopBar({ chain, mode }: { chain: Chain; mode: StreamMode }) {
  const basis = chain.futures - chain.spot;
  const iv = atmIv(chain);
  const time = new Date(chain.timestamp).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour12: false });
  return (
    <div className="grid grid-cols-3 gap-x-5 gap-y-2 sm:flex sm:flex-wrap sm:items-center">
      <Stat
        label="Spot"
        value={fmtPrice(chain.spot)}
        sub={fmtPct(chain.spot_change_pct)}
        tone={chain.spot_change >= 0 ? "text-up" : "text-down"}
      />
      <Stat label="Futures" value={fmtPrice(chain.futures)} sub={`${basis >= 0 ? "+" : ""}${basis.toFixed(1)}`} />
      <Stat label="India VIX" value={chain.vix.toFixed(2)} />
      <Stat label="PCR" value={chain.pcr.toFixed(2)} tone={chain.pcr >= 1 ? "text-up" : "text-down"} />
      <Stat label="Max Pain" value={fmtInt(chain.max_pain)} />
      <Stat label="ATM IV" value={iv ? `${iv.toFixed(1)}%` : "–"} />
      <Stat label="Lot · DTE" value={`${chain.lot_size} · ${chain.days_to_expiry.toFixed(1)}d`} />
      <div className="col-span-2 flex items-center gap-3 sm:ml-auto">
        <LiveBadge mode={mode} status={chain.market_status} />
        <span className="num text-[11px] text-muted">{time} IST</span>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ main

const select = "rounded border border-line bg-panel-2 px-2 py-1 text-sm focus:border-accent focus:outline-none";

export function OptionChain() {
  const { symbol, expiry, strikes, setSymbol, setExpiry, setStrikes } = useMarketStore();
  const [instruments, setInstruments] = useState<Instrument[]>([]);
  const { chain, error, mode } = useChainStream(symbol, expiry, strikes);
  const showUpgrade = useUpgradeModal((s) => s.show);
  const { limits } = useTier();
  const addLeg = useStrategyStore((s) => s.addLeg);
  const cap = chain?.access?.strikes_each_side_cap ?? null;

  // Previous tick's LTPs, to flash up/down moves. Updated after each render of a new snapshot.
  const [prev, setPrev] = useState<{ ts: string; map: Map<string, number> } | null>(null);
  const [shown, setShown] = useState<Chain | null>(null);
  if (chain !== shown) {
    if (shown && chain && shown.symbol === chain.symbol && shown.expiry === chain.expiry) {
      const map = new Map<string, number>();
      for (const r of shown.rows) {
        map.set(`CE${r.strike}`, r.ce.ltp);
        map.set(`PE${r.strike}`, r.pe.ltp);
      }
      setPrev({ ts: shown.timestamp, map });
    } else setPrev(null);
    setShown(chain);
  }

  useEffect(() => {
    api.instruments().then(setInstruments).catch(() => {});
  }, []);

  const maxOi = useMemo(() => {
    if (!chain) return { ce: 0, pe: 0 };
    return {
      ce: Math.max(0, ...chain.rows.map((r) => r.ce.oi)),
      pe: Math.max(0, ...chain.rows.map((r) => r.pe.oi)),
    };
  }, [chain]);

  const [flash, setFlash] = useState<string | null>(null);
  useEffect(() => {
    if (!flash) return;
    const id = setTimeout(() => setFlash(null), 2200);
    return () => clearTimeout(id);
  }, [flash]);

  const onAdd = (row: ChainRow) => (type: OptionType, side: Side, q: OptionQuote) => {
    if (!chain) return;
    const res = addLeg(
      chain.symbol,
      { option_type: type, strike: row.strike, expiry: chain.expiry, side, lots: 1, entry_price: q.ltp },
      limits.maxStrategyLegs,
    );
    if (res === "limit") showUpgrade("unlimitedLegs");
    else setFlash(`${side === "BUY" ? "Bought" : "Sold"} ${fmtInt(row.strike)} ${type} @ ${fmtPrice(q.ltp)}`);
  };

  // Strike rows below/above the free cap, for the "more with Pro" hints.
  const hidden = chain && cap !== null ? Math.max(0, chain.total_strikes - chain.rows.length) : 0;
  const spotIdx = chain ? chain.rows.findIndex((r) => r.strike > chain.spot) : -1;

  const header = (c: Col, side: "ce" | "pe") => (
    <th key={`${side}${c.key}`} className={`font-normal ${c.responsive ?? ""}`}>
      {c.greek && chain?.access?.greeks_hidden ? (
        <button type="button" onClick={() => showUpgrade("fullOptionChain")} className="inline-flex items-center gap-0.5 hover:text-amber-300" title="Greeks are a Pro feature">
          <LockIcon className="h-3 w-3 text-amber-400" />
          {c.label}
        </button>
      ) : (
        c.label
      )}
    </th>
  );

  return (
    <div className="flex min-h-[calc(100vh-3rem)] flex-col">
      <div className="space-y-2 border-b border-line bg-panel px-3 py-2 sm:px-4">
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label="Underlying" value={symbol} onChange={(e) => setSymbol(e.target.value)} className={`${select} font-semibold`}>
            {(instruments.length ? instruments : [{ symbol }]).map((i) => (
              <option key={i.symbol} value={i.symbol}>
                {i.symbol}
              </option>
            ))}
          </select>
          <select aria-label="Expiry" value={expiry ?? chain?.expiry ?? ""} onChange={(e) => setExpiry(e.target.value)} className={select}>
            {chain?.expiries.map((x) => (
              <option key={x} value={x}>
                {fmtExpiry(x)}
              </option>
            ))}
          </select>
          <select
            aria-label="Strikes around ATM"
            value={strikes}
            onChange={(e) => {
              const n = Number(e.target.value);
              if (cap !== null && n > cap) showUpgrade("fullOptionChain");
              setStrikes(n);
            }}
            className={select}
          >
            {[5, 10, 15, 20, 30].map((n) => (
              <option key={n} value={n}>
                ±{n} strikes{cap !== null && n > cap ? " · Pro" : ""}
              </option>
            ))}
          </select>
          <Link href="/strategy" className="ml-auto rounded border border-line px-2.5 py-1 text-xs text-muted hover:border-accent hover:text-fg">
            Strategy Builder →
          </Link>
        </div>
        {chain && <TopBar chain={chain} mode={mode} />}
      </div>

      {error && <p className="border-b border-line bg-down/10 px-4 py-1.5 text-xs text-down">Could not load chain: {error}</p>}

      {chain?.access?.greeks_hidden && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-panel-2 px-4 py-1.5 text-xs text-muted">
          <span>Free plan: ATM ± {cap} strikes, Greeks hidden.</span>
          <button type="button" onClick={() => showUpgrade("fullOptionChain")} className="font-semibold text-accent hover:underline">
            Unlock all strikes + Greeks with Pro
          </button>
        </div>
      )}

      {!chain && !error && <ChainSkeleton />}

      {chain && (
        <div className="flex-1 overflow-x-auto">
          <table className="num w-full border-collapse text-right text-xs [&_td]:whitespace-nowrap [&_td]:px-2 [&_td]:py-[3px] [&_th]:px-2 [&_th]:py-1">
            <thead className="sticky top-0 z-10 bg-panel text-[11px] text-muted">
              <tr>
                <SideSpan as="th" className="text-center font-semibold tracking-wider text-fg/80">CALLS · CE</SideSpan>
                <th className="bg-panel-2 text-center" />
                <SideSpan as="th" className="text-center font-semibold tracking-wider text-fg/80">PUTS · PE</SideSpan>
              </tr>
              <tr className="border-b border-line">
                {COLS.map((c) => header(c, "ce"))}
                <th className="bg-panel-2 text-center font-semibold text-fg/80">Strike</th>
                {[...COLS].reverse().map((c) => header(c, "pe"))}
              </tr>
            </thead>
            <tbody>
              {cap !== null && hidden > 0 && <MoreRow n={Math.ceil(hidden / 2)} where="below" onClick={() => showUpgrade("fullOptionChain")} />}
              {chain.rows.map((r, i) => {
                const atm = r.strike === chain.atm_strike;
                return (
                  <Fragment key={r.strike}>
                    {i === spotIdx && <SpotRow spot={chain.spot} />}
                    <tr className={`border-b border-line/40 hover:bg-white/[0.03] ${atm ? "bg-accent/[0.07]" : ""}`}>
                      <SideCells q={r.ce} type="CE" prevLtp={prev?.map.get(`CE${r.strike}`)} maxOi={maxOi.ce} onAdd={onAdd(r)} />
                      <td className={`bg-panel-2 text-center font-semibold ${atm ? "text-accent" : "text-fg"} ${r.strike === chain.max_pain ? "underline decoration-amber-400/70 decoration-dotted underline-offset-4" : ""}`}>
                        {fmtInt(r.strike)}
                        {atm && <span className="ml-1 rounded bg-accent/20 px-1 text-[9px] font-bold text-accent">ATM</span>}
                      </td>
                      <SideCells q={r.pe} type="PE" prevLtp={prev?.map.get(`PE${r.strike}`)} maxOi={maxOi.pe} onAdd={onAdd(r)} />
                    </tr>
                  </Fragment>
                );
              })}
              {spotIdx === -1 && <SpotRow spot={chain.spot} />}
              {cap !== null && hidden > 0 && <MoreRow n={Math.floor(hidden / 2)} where="above" onClick={() => showUpgrade("fullOptionChain")} />}
            </tbody>
          </table>
          <Legend />
        </div>
      )}

      <StrategyTray symbol={chain?.symbol ?? symbol} flash={flash} />
    </div>
  );
}

function SpotRow({ spot }: { spot: number }) {
  const line = <div className="h-px border-t border-dashed border-amber-400/70" />;
  return (
    <tr aria-label={`Spot ${fmtPrice(spot)}`} className="[&>td]:!py-0">
      <SideSpan>{line}</SideSpan>
      <td className="bg-panel-2 !px-1 text-center">
        <span className="num inline-block rounded bg-amber-400 px-1.5 text-[10px] font-bold leading-4 text-zinc-950">{fmtPrice(spot)}</span>
      </td>
      <SideSpan>{line}</SideSpan>
    </tr>
  );
}

function MoreRow({ n, where, onClick }: { n: number; where: "above" | "below"; onClick: () => void }) {
  if (n <= 0) return null;
  const msg = (
    <button type="button" onClick={onClick} className="inline-flex items-center gap-1.5 text-[11px] text-muted hover:text-amber-300">
      <LockIcon className="h-3 w-3 text-amber-400" />
      {n} more strikes {where} ATM with Pro
    </button>
  );
  return (
    <tr>
      <SideSpan className="!py-1.5 text-center">{msg}</SideSpan>
      <td className="bg-panel-2" />
      <SideSpan />
    </tr>
  );
}

function Legend() {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2 text-[11px] text-muted">
      <span className="flex items-center gap-1.5"><span className="h-2.5 w-3 rounded-sm bg-itm ring-1 ring-line" />In the money</span>
      <span className="flex items-center gap-1.5"><span className="h-2.5 w-3 rounded-sm bg-accent/30" />ATM</span>
      <span className="flex items-center gap-1.5"><span className="h-2.5 w-3 rounded-sm bg-down/40" />Call OI</span>
      <span className="flex items-center gap-1.5"><span className="h-2.5 w-3 rounded-sm bg-up/40" />Put OI</span>
      <span className="flex items-center gap-1.5"><span className="underline decoration-amber-400 decoration-dotted underline-offset-2">Strike</span>Max pain</span>
      <span>Theta ₹/day · Vega ₹ per 1 vol pt · per unit</span>
      <span className="ml-auto">Hover a price for B / S</span>
    </div>
  );
}

function ChainSkeleton() {
  return (
    <div className="space-y-1 p-4" aria-busy>
      {Array.from({ length: 14 }, (_, i) => (
        <div key={i} className="h-5 animate-pulse rounded bg-panel-2/70" />
      ))}
    </div>
  );
}
