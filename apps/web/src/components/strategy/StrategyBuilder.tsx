"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { api } from "@/lib/api";
import { ProRequiredError } from "@/lib/api-client";
import { fmtExpiry, fmtInt, fmtPct, fmtPrice } from "@/lib/format";
import type { Instrument, OptionChain, StrategyTemplate } from "@/lib/types";
import { useStrategyAnalysis } from "@/lib/use-strategy-analysis";
import { useTier } from "@/lib/use-tier";
import { useStrategyStore } from "@/store/strategy";
import { useUpgradeModal } from "@/store/upgrade";
import { LockIcon } from "@/components/gating/ProGate";
import { LegEditor } from "./LegEditor";
import { MetricsPanel, NetGreeks } from "./MetricsPanel";
import { PayoffChart } from "./PayoffChart";
import { WhatIfPanel } from "./WhatIfPanel";

const CHAIN_STRIKES = 30;
const CHAIN_REFRESH_MS = 15_000;
const VIEW_ORDER = ["bullish", "bearish", "neutral", "volatile"];

const todayIST = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

/** Chains for the expiries the builder needs (strike ladders + LTPs for the leg editor). */
function useChains(symbol: string, expiries: string[]) {
  const [chains, setChains] = useState<Record<string, OptionChain>>({});
  const [nearest, setNearest] = useState<OptionChain | null>(null);
  const key = expiries.join(",");

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const near = await api.chain(symbol, null, CHAIN_STRIKES);
        if (!alive) return;
        setNearest(near);
        const want = [...new Set(key ? key.split(",") : [])].filter((e) => e !== near.expiry && near.expiries.includes(e));
        const rest = await Promise.all(want.map((e) => api.chain(symbol, e, CHAIN_STRIKES).catch(() => null)));
        if (!alive) return;
        const next: Record<string, OptionChain> = { [near.expiry]: near };
        for (const c of rest) if (c) next[c.expiry] = c;
        setChains(next);
      } catch {
        /* the analysis call surfaces errors */
      }
    };
    load();
    const id = setInterval(load, CHAIN_REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [symbol, key]);

  return { chains, nearest };
}

export function StrategyBuilder() {
  const { symbol, legs, whatIf, setSymbol, addLeg, setLegs, updateLeg, removeLeg, clear, setWhatIf, resetWhatIf } = useStrategyStore();
  const [hydrated, setHydrated] = useState(false);
  const { limits, can, status } = useTier();
  const showUpgrade = useUpgradeModal((s) => s.show);
  const [instruments, setInstruments] = useState<Instrument[]>([]);
  const [templates, setTemplates] = useState<StrategyTemplate[]>([]);
  const [expiry, setExpiry] = useState<string | null>(null);
  const [lots, setLots] = useState(1);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Persisted legs load from localStorage after mount; drop any that have expired since.
  useEffect(() => {
    const done = () => {
      const today = todayIST();
      const s = useStrategyStore.getState();
      const live = s.legs.filter((l) => l.expiry >= today);
      if (live.length !== s.legs.length) {
        s.setLegs(s.symbol, live);
        setNotice("Expired legs were removed.");
      }
      setHydrated(true);
    };
    if (useStrategyStore.persist.hasHydrated()) done();
    else return useStrategyStore.persist.onFinishHydration(done);
  }, []);

  useEffect(() => {
    api.instruments().then(setInstruments).catch(() => {});
    api.templates().then(setTemplates).catch(() => {});
  }, []);

  const legExpiries = useMemo(() => [...new Set(legs.map((l) => l.expiry))].sort(), [legs]);
  const { chains, nearest } = useChains(symbol, expiry ? [...legExpiries, expiry] : legExpiries);
  const expiries = nearest?.expiries ?? [];
  const selExpiry = expiry ?? nearest?.expiry ?? null;

  const maxLegs = limits.maxStrategyLegs;
  const overLimit = status !== "loading" && maxLegs !== null && legs.length > maxLegs;
  const allowWhatIf = can("whatIfSliders");
  const { data, error, loading } = useStrategyAnalysis(symbol, legs, whatIf, allowWhatIf, hydrated && status !== "loading" && !overLimit);

  const applyTemplate = async (t: StrategyTemplate) => {
    if (maxLegs !== null && t.leg_count > maxLegs) {
      showUpgrade("unlimitedLegs");
      return;
    }
    setBusy(t.id);
    setNotice(null);
    try {
      const res = await api.template(symbol, t.id, lots, selExpiry);
      setLegs(res.symbol, res.legs);
    } catch (e) {
      if (!(e instanceof ProRequiredError)) setNotice(`Couldn't build ${t.name}: ${String((e as Error).message ?? e)}`);
    } finally {
      setBusy(null);
    }
  };

  const addAtm = () => {
    const chain = (selExpiry && chains[selExpiry]) || nearest;
    if (!chain) return;
    const row = chain.rows.find((r) => r.strike === chain.atm_strike) ?? chain.rows[0];
    const res = addLeg(symbol, { option_type: "CE", strike: row.strike, expiry: chain.expiry, side: "BUY", lots: 1, entry_price: row.ce.ltp }, maxLegs, false);
    if (res === "limit") showUpgrade("unlimitedLegs");
  };

  const grouped = useMemo(() => {
    const g = new Map<string, StrategyTemplate[]>();
    for (const t of templates) g.set(t.view, [...(g.get(t.view) ?? []), t]);
    return [...g.entries()].sort((a, b) => VIEW_ORDER.indexOf(a[0]) - VIEW_ORDER.indexOf(b[0]));
  }, [templates]);

  const sel = "rounded border border-line bg-panel-2 px-2 py-1 text-sm focus:border-accent focus:outline-none";
  const spot = data?.spot ?? nearest?.spot;

  return (
    <div className="mx-auto flex max-w-[1600px] flex-col gap-3 p-3 sm:p-4">
      {/* Header */}
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-2 text-base font-semibold text-fg">Strategy Builder</h1>
        <select
          aria-label="Underlying"
          value={symbol}
          onChange={(e) => {
            if (legs.length && !window.confirm("Switching the underlying clears the current legs. Continue?")) return;
            setSymbol(e.target.value);
            setExpiry(null);
          }}
          className={`${sel} font-semibold`}
        >
          {(instruments.length ? instruments : [{ symbol }]).map((i) => (
            <option key={i.symbol} value={i.symbol}>
              {i.symbol}
            </option>
          ))}
        </select>
        <select aria-label="Expiry for new legs and templates" value={selExpiry ?? ""} onChange={(e) => setExpiry(e.target.value)} className={sel}>
          {expiries.map((x) => (
            <option key={x} value={x}>
              {fmtExpiry(x)}
            </option>
          ))}
        </select>
        {nearest && (
          <div className="num flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
            <span>
              Spot <span className="text-fg">{fmtPrice(spot ?? nearest.spot)}</span>{" "}
              <span className={nearest.spot_change >= 0 ? "text-up" : "text-down"}>{fmtPct(nearest.spot_change_pct)}</span>
            </span>
            <span>
              Fut <span className="text-fg">{fmtPrice(data?.futures ?? nearest.futures)}</span>
            </span>
            <span>
              VIX <span className="text-fg">{nearest.vix.toFixed(2)}</span>
            </span>
            <span>
              Lot <span className="text-fg">{nearest.lot_size}</span>
            </span>
            {data && (
              <span>
                ATM IV <span className="text-fg">{data.pop_iv.toFixed(1)}%</span>
              </span>
            )}
          </div>
        )}
        <Link href="/chain" className="ml-auto rounded border border-line px-2.5 py-1 text-xs text-muted hover:border-accent hover:text-fg">
          ← Option Chain
        </Link>
      </div>

      <div className="grid gap-3 lg:grid-cols-[minmax(0,520px)_minmax(0,1fr)]">
        {/* Left: templates + legs */}
        <div className="flex min-w-0 flex-col gap-3">
          <section className="rounded-lg border border-line bg-panel p-3">
            <header className="mb-2 flex items-center gap-2">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-fg/90">Templates</h2>
              <label className="ml-auto flex items-center gap-1.5 text-xs text-muted">
                Lots
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={lots}
                  onChange={(e) => setLots(Math.max(1, Math.min(100, Math.round(Number(e.target.value)) || 1)))}
                  className="num w-12 rounded border border-line bg-panel-2 px-1.5 py-0.5 text-xs text-fg focus:border-accent focus:outline-none"
                />
              </label>
            </header>
            <div className="space-y-2">
              {grouped.map(([view, ts]) => (
                <div key={view} className="flex flex-wrap items-center gap-1.5">
                  <span className="w-16 text-[10px] uppercase tracking-wider text-muted">{view}</span>
                  {ts.map((t) => {
                    const locked = maxLegs !== null && t.leg_count > maxLegs;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => applyTemplate(t)}
                        disabled={busy !== null}
                        title={`${t.leg_count} legs${t.needs_two_expiries ? ", two expiries" : ""}`}
                        className="inline-flex items-center gap-1 rounded border border-line bg-panel-2 px-2 py-1 text-xs text-fg/90 hover:border-accent hover:text-fg disabled:opacity-50"
                      >
                        {locked && <LockIcon className="h-3 w-3 text-amber-400" />}
                        {busy === t.id ? "…" : t.name}
                      </button>
                    );
                  })}
                </div>
              ))}
              {!templates.length && <div className="h-16 animate-pulse rounded bg-panel-2/60" />}
            </div>
          </section>

          <section className="rounded-lg border border-line bg-panel p-3">
            <header className="mb-2 flex items-center gap-2">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-fg/90">Legs</h2>
              <span className="text-xs text-muted">
                {legs.length}
                {maxLegs !== null ? ` / ${maxLegs} on Free` : ""}
              </span>
              {legs.length > 0 && (
                <button type="button" onClick={clear} className="ml-auto text-xs text-muted hover:text-fg">
                  Clear all
                </button>
              )}
            </header>
            {legs.length > 0 ? (
              <LegEditor legs={legs} out={data?.legs.length === legs.length ? data.legs : null} chains={chains} expiries={expiries} onChange={updateLeg} onRemove={removeLeg} />
            ) : (
              <p className="py-6 text-center text-xs text-muted">
                Pick a template, add a leg, or use <span className="font-semibold text-up">B</span> /{" "}
                <span className="font-semibold text-down">S</span> on the{" "}
                <Link href="/chain" className="text-accent hover:underline">
                  option chain
                </Link>
                .
              </p>
            )}
            <button
              type="button"
              onClick={addAtm}
              disabled={!nearest}
              className="mt-2 w-full rounded border border-dashed border-line py-1.5 text-xs text-muted hover:border-accent hover:text-fg disabled:opacity-50"
            >
              + Add leg{maxLegs !== null && legs.length >= maxLegs ? " (Pro)" : ""}
            </button>
            {overLimit && (
              <p className="mt-2 rounded bg-amber-400/10 px-2 py-1.5 text-xs text-amber-200">
                The Free plan analyses up to {maxLegs} legs. Remove {legs.length - (maxLegs ?? 0)} or{" "}
                <button type="button" onClick={() => showUpgrade("unlimitedLegs")} className="font-semibold underline">
                  upgrade to Pro
                </button>
                .
              </p>
            )}
            {notice && <p className="mt-2 text-xs text-muted">{notice}</p>}
          </section>

          {data && <NetGreeks data={data} />}
        </div>

        {/* Right: chart + metrics + what-if */}
        <div className="flex min-w-0 flex-col gap-3">
          <section className="relative rounded-lg border border-line bg-panel p-3">
            {data ? (
              <PayoffChart data={data} />
            ) : (
              <div className="flex h-[370px] items-center justify-center text-sm text-muted">
                {error ? <span className="text-down">{error}</span> : legs.length ? (overLimit ? "Analysis paused" : "Calculating…") : "Add legs to see the payoff"}
              </div>
            )}
            {data && error && <p className="mt-1 text-xs text-down">{error}</p>}
            {loading && data && <span className="absolute right-3 top-3 h-1.5 w-1.5 animate-ping rounded-full bg-accent" aria-label="Updating" />}
          </section>
          {data && <MetricsPanel data={data} />}
          <WhatIfPanel
            whatIf={whatIf}
            onChange={setWhatIf}
            onReset={resetWhatIf}
            spot={data?.spot ?? nearest?.spot ?? 0}
            daysToExpiry={data?.days_to_expiry ?? nearest?.days_to_expiry ?? 0}
          />
          {data && (
            <p className="text-[11px] leading-relaxed text-muted">
              BSM, risk-free {data.risk_free_rate.toFixed(1)}%, dividend yield {data.dividend_yield.toFixed(2)}%. P&amp;L in ₹ for the whole position (lots × {fmtInt(data.lot_size)}).
              POP uses a lognormal spot at {fmtExpiry(data.expiry)} with risk-neutral drift and ATM IV. Analysis only; no orders are placed.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
