"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { fmtInt, fmtPnlFull, fmtPrice } from "@/lib/format";
import {
  activeLegs,
  buildCurve,
  chartRange,
  entryMap,
  entryPremium,
  minDte,
  PRESETS,
  summarize,
  valueLeg,
  valuePortfolio,
  type LegValuation,
  type Market,
} from "@/lib/options/portfolio";
import { estimateMargin } from "@/lib/options/margin";
import { probabilityOfProfit, sdMove, strategyIv } from "@/lib/options/probability";
import { decodeSetup, encodeSetup } from "@/lib/options/share";
import { isDefaultSim, UNDERLYINGS, useVisualizerStore, type UnderlyingId } from "@/store/visualizer";
import { NumField, Panel, pnlTone, Segmented } from "./controls";
import { LegTable } from "./LegTable";
import { ScenarioMatrix } from "./ScenarioMatrix";
import type { CardInput, CardMetric } from "./payoffCard";
import { ShareToolbar } from "./ShareToolbar";
import { VisualizerChart } from "./VisualizerChart";

const CURVE_POINTS = 181;

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block min-w-0" title={hint}>
      <span className="mb-1 block text-[10px] uppercase tracking-wider text-muted">{label}</span>
      {children}
    </label>
  );
}

function Slider({
  label,
  display,
  value,
  min,
  max,
  step,
  ends,
  onChange,
}: {
  label: string;
  display: string;
  value: number;
  min: number;
  max: number;
  step: number;
  ends: [string, string];
  onChange: (v: number) => void;
}) {
  return (
    <label className="block">
      <span className="flex items-baseline justify-between gap-2 text-xs">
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
        disabled={max <= min}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <span className="num mt-0.5 flex justify-between text-[10px] text-muted/70">
        <span>{ends[0]}</span>
        <span>{ends[1]}</span>
      </span>
    </label>
  );
}

/** Primary trade metric: larger type, subtle accent border. */
function Kpi({
  label,
  value,
  sub,
  tone,
  hint,
  badge,
  className = "",
}: {
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  tone?: string;
  hint?: string;
  badge?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={`min-w-0 rounded-lg border border-accent/20 ${className} bg-panel px-3 py-2.5 shadow-[inset_0_1px_0_rgba(79,140,255,0.12)]`} title={hint}>
      <div className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-wider text-muted">
        {label}
        {badge}
      </div>
      <div className={`num mt-1 truncate text-xl font-semibold leading-7 ${tone ?? "text-fg"}`}>{value}</div>
      {sub && <div className="num mt-0.5 truncate text-[11px] text-muted">{sub}</div>}
    </div>
  );
}

/** Secondary, compact metric (portfolio Greeks row). */
function Chip({ sym, name, value, unit, hint }: { sym: string; name: string; value: string; unit: string; hint: string }) {
  return (
    <div className="flex min-w-0 items-baseline gap-1.5 rounded-md border border-line bg-panel px-2.5 py-1.5" title={hint}>
      <span className="text-xs text-accent">{sym}</span>
      <span className="text-[10px] uppercase tracking-wider text-muted">{name}</span>
      <span className="num ml-auto truncate text-xs font-semibold text-fg">{value}</span>
      <span className="hidden text-[10px] text-muted/80 sm:inline">{unit}</span>
    </div>
  );
}

function InfoTip({ children }: { children: React.ReactNode }) {
  return (
    <span className="group relative inline-flex">
      <button type="button" aria-label="About the simulator" className="flex h-4 w-4 items-center justify-center rounded-full border border-line text-[10px] font-semibold text-muted hover:border-accent hover:text-fg focus:border-accent focus:text-fg focus:outline-none">
        i
      </button>
      <span
        role="tooltip"
        className="invisible absolute left-1/2 top-full z-30 mt-2 w-72 -translate-x-1/2 rounded-lg border border-line bg-panel p-3 text-[11px] leading-relaxed text-fg/85 opacity-0 shadow-xl transition-opacity group-focus-within:visible group-focus-within:opacity-100 group-hover:visible group-hover:opacity-100"
      >
        {children}
      </span>
    </span>
  );
}

const PRESET_DOT: Record<string, string> = { Bullish: "bg-up", Bearish: "bg-down", Volatile: "bg-amber-400", Neutral: "bg-accent" };

/** Spot slider half-range in %: ±2.5σ to the nearest expiry, between 2% and 10% (25% expanded). */
function spotRangePct(ivDec: number, dte: number): number {
  const sdPct = ivDec * Math.sqrt(Math.max(dte, 0) / 365) * 100;
  return Math.min(Math.max(Math.ceil(sdPct * 2.5 * 2) / 2, 2), 10);
}

const slug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

const signed = (n: number, d: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n).toFixed(d)}`;

/**
 * Days-elapsed slider: quarter-day steps when the nearest DTE is a whole number of quarters,
 * otherwise 400 even steps, so the slider can always reach expiry exactly.
 */
function daysStep(horizon: number) {
  const q = horizon * 4;
  return Math.abs(q - Math.round(q)) < 1e-9 ? 0.25 : horizon / 400;
}

export function GreeksVisualizer() {
  const s = useVisualizerStore();
  const [hydrated, setHydrated] = useState(false);
  const [view, setView] = useState<"chart" | "matrix">("chart");
  const [expanded, setExpanded] = useState(false);
  const [advanced, setAdvanced] = useState(false);

  // Saved state loads after mount; a share link in the URL then takes precedence over it.
  useEffect(() => {
    Promise.resolve(useVisualizerStore.persist.rehydrate()).finally(() => {
      const st = useVisualizerStore.getState();
      const shared = decodeSetup(window.location.search, {
        underlying: st.underlying,
        ratePct: st.ratePct,
        multiplier: st.multiplier,
        step: st.step,
        newDte: st.newDte,
        newIvPct: st.newIvPct,
      });
      if (shared) st.loadShared(shared);
      setHydrated(true);
    });
  }, []);

  const market: Market = useMemo(() => ({ spot: s.spot, r: s.ratePct / 100, multiplier: s.multiplier }), [s.spot, s.ratePct, s.multiplier]);
  const horizon = useMemo(() => minDte(s.legs), [s.legs]);
  const days = Math.min(s.sim.daysElapsed, horizon);
  const ivShift = s.sim.ivShiftPct / 100;
  const simSpot = s.spot * (1 + s.sim.spotPct / 100);
  const active = useMemo(() => activeLegs(s.legs), [s.legs]);

  // Expiry analytics depend only on legs and inputs, not on the sliders.
  const summary = useMemo(() => summarize(s.legs, market), [s.legs, market]);

  // The axis range moves only when the simulated spot leaves it, so dragging spot doesn't rebuild the curve.
  const [lo, hi] = chartRange(s.legs, s.spot, simSpot);
  const curve = useMemo(
    () => (active.length ? buildCurve(s.legs, market, { daysElapsed: days, ivShift }, lo, hi, CURVE_POINTS) : []),
    [active.length, s.legs, market, days, ivShift, lo, hi],
  );

  const { now, legVals } = useMemo(() => {
    const sc = { spot: simSpot, daysElapsed: days, ivShift };
    const entries = entryMap(s.legs, market);
    const legVals = new Map<string, LegValuation>(active.map((l) => [l.id, valueLeg(l, market, sc, entries.get(l.id))]));
    return { now: valuePortfolio(s.legs, market, sc, entries), legVals };
  }, [s.legs, active, market, simSpot, days, ivShift]);

  const simulated = !isDefaultSim({ ...s.sim, daysElapsed: days });

  // Probability, margin and the σ bands.
  const iv = useMemo(() => strategyIv(s.legs), [s.legs]);
  const pop = useMemo(() => probabilityOfProfit(s.legs, market, summary.breakevens, iv), [s.legs, market, summary.breakevens, iv]);
  const margin = useMemo(() => estimateMargin(s.legs, market, summary), [s.legs, market, summary]);
  const sd = sdMove(simSpot, iv * Math.max(1 + ivShift, 0), Math.max(horizon - days, 0));
  const rangeBase = spotRangePct(iv, horizon);
  const wide = expanded || Math.abs(s.sim.spotPct) > rangeBase + 1e-9;
  const spotRange = wide ? 25 : rangeBase;
  const spotStep = spotRange <= 3 ? 0.02 : spotRange <= 6 ? 0.05 : 0.1;
  const simLabel = days > 0 || ivShift !== 0 ? `T+${Number(days.toFixed(2))}d${ivShift ? ` · IV ${s.sim.ivShiftPct > 0 ? "+" : ""}${s.sim.ivShiftPct}%` : ""}` : "Today (T+0)";

  const maxProfit = !active.length ? "–" : summary.maxProfitUnlimited ? "Unlimited" : `${summary.exact ? "" : "≈ "}${fmtPnlFull(summary.maxProfit ?? 0)}`;
  const maxLoss = !active.length ? "–" : summary.maxLossUnlimited ? "Unlimited" : `${summary.exact ? "" : "≈ "}${fmtPnlFull(summary.maxLoss ?? 0)}`;
  const rr = summary.maxLossUnlimited
    ? "–"
    : summary.maxProfitUnlimited
      ? "∞"
      : summary.rewardRisk == null
        ? "–"
        : `${summary.rewardRisk.toFixed(2)} : 1`;
  const credit = summary.netPremium < 0;
  const step = daysStep(horizon);
  const netPrem = !active.length ? undefined : `${credit ? "Net credit" : "Net debit"} ₹${fmtInt(Math.abs(summary.netPremium))}`;
  const popText = pop == null ? "–" : `${(pop * 100).toFixed(1)}%`;
  const popTone = pop == null ? "text-fg" : pop >= 0.5 ? "text-up" : pop >= 0.3 ? "text-amber-300" : "text-down";
  const roiText = margin.maxRoiPct == null ? (summary.maxProfitUnlimited && margin.margin > 0 ? "ROI unlimited" : "ROI –") : `Max ROI ${margin.maxRoiPct.toFixed(1)}%`;
  const marginHint =
    margin.basis === "premium"
      ? "Long-only: the premium paid"
      : margin.basis === "max_loss"
        ? "Hedged (defined risk): about the maximum loss"
        : margin.basis === "naked"
          ? "Naked short legs: about 12% of contract value (SPAN + exposure estimate)"
          : "";
  const bePct = (b: number) => `${signed(((b - s.spot) / s.spot) * 100, 1)}%`;
  const presetLabel = PRESETS.find((p) => p.id === s.presetId)?.label ?? "Custom strategy";
  const underlyingLabel = s.underlying === "CUSTOM" ? "Custom underlying" : UNDERLYINGS[s.underlying].label;

  const shareQuery = useCallback(
    () =>
      encodeSetup({
        underlying: s.underlying,
        spot: s.spot,
        ratePct: s.ratePct,
        multiplier: s.multiplier,
        step: s.step,
        newDte: s.newDte,
        newIvPct: s.newIvPct,
        legs: s.legs,
        preset: s.presetId,
      }),
    [s.underlying, s.spot, s.ratePct, s.multiplier, s.step, s.newDte, s.newIvPct, s.legs, s.presetId],
  );

  const cardInput = (): CardInput => {
    const metrics: CardMetric[] = [
      { label: "Probability of profit", value: popText, tone: pop == null ? "fg" : pop >= 0.5 ? "up" : "warn" },
      { label: "Max profit", value: maxProfit, tone: "up", sub: rr !== "–" ? `R:R ${rr}` : undefined },
      { label: "Max loss", value: summary.maxLossUnlimited ? "Unlimited ⚠" : maxLoss, tone: summary.maxLossUnlimited ? "warn" : "down" },
      { label: "Est. margin", value: `₹${fmtInt(margin.margin)}`, sub: roiText },
      { label: "Breakevens", value: summary.breakevens.length ? summary.breakevens.map((b) => fmtInt(b)).join(" · ") : "None" },
    ];
    return {
      title: `${presetLabel} · ${underlyingLabel}`,
      subtitle: `Spot ${fmtPrice(s.spot)} · ${Number(horizon.toFixed(2))} DTE · IV ${(iv * 100).toFixed(1)}% · Lot ${fmtInt(s.multiplier)} · ${netPrem}`,
      curve,
      simLabel,
      spot: simSpot,
      breakevens: summary.breakevens,
      sdCenter: simSpot,
      sd,
      metrics,
      legs: active.map(
        (l) =>
          `${l.action} ${l.lots}× ${fmtInt(l.strike)} ${l.type === "CALL" ? "CE" : "PE"} @ ${fmtPrice(entryPremium(l, market))} · ${Number(l.dte.toFixed(2))}d`,
      ),
    };
  };

  return (
    <div className="mx-auto flex max-w-[1600px] flex-col gap-3 p-3 sm:p-4" aria-busy={!hydrated}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h1 className="text-base font-semibold text-fg">Strategy &amp; Greeks Visualizer</h1>
        <span className="inline-flex items-center gap-2 rounded-full border border-accent/40 bg-accent/10 px-2.5 py-0.5 text-[11px] font-semibold text-accent">
          Options Lab <span className="text-accent/50">•</span> Instant BSM Simulator
        </span>
        <InfoTip>
          Prices and Greeks are computed instantly in your browser with the Black-Scholes-Merton model for European options (all NSE/BSE
          options are European). It assumes lognormal prices, a constant IV per leg, a constant risk-free rate and no dividends. POP is
          risk-neutral. Margin is an estimate of SPAN + exposure, so your broker&apos;s figure will differ.
        </InfoTip>
        {simulated && active.length > 0 && (
          <span
            className={`num ml-auto inline-flex items-center gap-2 rounded-full border px-3 py-1 text-sm font-semibold ${
              now.pnl > 0.004 ? "border-up/40 bg-up/10 text-up" : now.pnl < -0.004 ? "border-down/40 bg-down/10 text-down" : "border-line bg-panel text-fg"
            }`}
            title={`Spot ${fmtPrice(simSpot)}, ${simLabel}`}
          >
            <span className="text-[10px] font-medium uppercase tracking-wider opacity-80">Simulated P&amp;L</span>
            {fmtPnlFull(now.pnl)}
            <span className="text-[11px] font-normal text-muted">
              @ {fmtInt(simSpot)} · {simLabel}
            </span>
          </span>
        )}
      </div>

      <div className="grid gap-3 xl:grid-cols-[340px_minmax(0,1fr)]">
        {/* Sidebar: inputs, presets, simulation */}
        <div className="flex min-w-0 flex-col gap-3">
          <Panel title="Underlying">
            <div className="mb-3 flex flex-wrap gap-1.5">
              {(Object.keys(UNDERLYINGS) as UnderlyingId[]).map((u) => (
                <button
                  key={u}
                  type="button"
                  aria-pressed={s.underlying === u}
                  onClick={() => s.setUnderlying(u)}
                  className={`rounded border px-2 py-1 text-xs ${s.underlying === u ? "border-accent bg-accent/15 text-fg" : "border-line bg-panel-2 text-muted hover:text-fg"}`}
                >
                  {UNDERLYINGS[u].label}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Initial spot (₹)">
                <NumField aria-label="Initial spot" value={s.spot} min={0.01} max={1e8} onCommit={(spot) => s.setInputs({ spot })} />
              </Field>
              <Field label="Risk-free rate (%)">
                <NumField aria-label="Risk-free rate" value={s.ratePct} min={-5} max={50} onCommit={(ratePct) => s.setInputs({ ratePct })} />
              </Field>
              <Field label="Lot size / multiplier" hint="Units per lot. Every P&L and Greek is multiplied by lots × this.">
                <NumField aria-label="Lot size" value={s.multiplier} min={1} max={1e6} decimals={0} onCommit={(m) => s.setInputs({ multiplier: Math.round(m) })} />
              </Field>
              <Field label="Strike step" hint="Strike interval presets snap to">
                <NumField aria-label="Strike step" value={s.step} min={0.01} max={1e6} onCommit={(step) => s.setInputs({ step })} />
              </Field>
            </div>
          </Panel>

          <Panel title="Presets">
            <div className="mb-2.5 grid grid-cols-2 gap-2">
              <Field label="DTE for new legs">
                <NumField aria-label="DTE for new legs" value={s.newDte} min={0} max={3650} onCommit={(newDte) => s.setInputs({ newDte })} />
              </Field>
              <Field label="IV for new legs (%)">
                <NumField aria-label="IV for new legs" value={s.newIvPct} min={0.01} max={500} onCommit={(newIvPct) => s.setInputs({ newIvPct })} />
              </Field>
            </div>
            <div className="mb-2 flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-muted">
              {Object.entries(PRESET_DOT).map(([v, c]) => (
                <span key={v} className="inline-flex items-center gap-1">
                  <span className={`h-1.5 w-1.5 rounded-full ${c}`} />
                  {v}
                </span>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => s.applyPreset(p.id)}
                  title={`${p.label} (${p.view.toLowerCase()})`}
                  aria-pressed={s.presetId === p.id}
                  className={`flex min-w-0 items-center gap-2 rounded border px-2 py-1.5 text-left text-xs leading-tight hover:border-accent hover:text-fg ${
                    s.presetId === p.id ? "border-accent/60 bg-accent/10 text-fg" : "border-line bg-panel-2 text-fg/90"
                  }`}
                >
                  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${PRESET_DOT[p.view]}`} aria-hidden="true" />
                  <span className="min-w-0 break-words">{p.label}</span>
                </button>
              ))}
            </div>
          </Panel>

          <Panel
            title="What-If simulation"
            right={
              <button type="button" onClick={s.resetSim} disabled={!simulated} className="text-xs text-muted hover:text-fg disabled:opacity-40">
                Reset simulation
              </button>
            }
          >
            <div className="space-y-4">
              <div>
                <Slider
                  label="Simulated spot"
                  display={`${fmtPrice(simSpot)} (${signed(s.sim.spotPct, 2)}%)`}
                  value={s.sim.spotPct}
                  min={-spotRange}
                  max={spotRange}
                  step={spotStep}
                  ends={[`−${spotRange}%`, `+${spotRange}%`]}
                  onChange={(spotPct) => s.setSim({ spotPct: Number(spotPct.toFixed(2)) })}
                />
                <div className="mt-1 flex items-center justify-between text-[10px] text-muted">
                  <span>{wide ? "Black-swan range" : `±2.5σ to expiry (σ ≈ ${(iv * Math.sqrt(horizon / 365) * 100).toFixed(2)}%)`}</span>
                  <button
                    type="button"
                    onClick={() => {
                      if (wide && Math.abs(s.sim.spotPct) > rangeBase) s.setSim({ spotPct: Math.sign(s.sim.spotPct) * rangeBase });
                      setExpanded(!wide);
                    }}
                    className="text-accent hover:underline"
                  >
                    {wide ? `Back to ±${rangeBase}%` : "Expand range ±25%"}
                  </button>
                </div>
              </div>
              <Slider
                label="Days elapsed"
                display={`${Number(days.toFixed(2))}d · ${Number(Math.max(horizon - days, 0).toFixed(2))}d left`}
                value={days}
                min={0}
                max={horizon}
                step={step}
                ends={["Today", horizon > 0 ? `Expiry (${Number(horizon.toFixed(2))}d)` : "Expiry"]}
                onChange={(daysElapsed) => s.setSim({ daysElapsed: Math.abs(daysElapsed - horizon) < step / 2 ? horizon : daysElapsed })}
              />
              <Slider
                label="IV shift (relative)"
                display={`${signed(s.sim.ivShiftPct, 0)}%`}
                value={s.sim.ivShiftPct}
                min={-50}
                max={100}
                step={1}
                ends={["−50% crush", "+100%"]}
                onChange={(ivShiftPct) => s.setSim({ ivShiftPct })}
              />
              <div className="flex flex-wrap gap-1.5">
                {[-15, -30].map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => s.setSim({ ivShiftPct: c })}
                    className="rounded border border-line px-2 py-0.5 text-[11px] text-muted hover:border-accent hover:text-fg"
                  >
                    IV crush {c}%
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => s.setSim({ daysElapsed: horizon })}
                  className="rounded border border-line px-2 py-0.5 text-[11px] text-muted hover:border-accent hover:text-fg"
                >
                  Jump to expiry
                </button>
              </div>
            </div>
          </Panel>
        </div>

        {/* Main: KPIs, Greeks, chart/matrix, legs */}
        <div className="flex min-w-0 flex-col gap-3">
          <section aria-label="Trade metrics" className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-5">
            <Kpi
              label="Probability of profit"
              value={popText}
              tone={popTone}
              sub={iv > 0 ? `At expiry · IV ${(iv * 100).toFixed(1)}%` : undefined}
              hint="Risk-neutral probability that expiry P&L is above zero: lognormal N(d₂) between the breakevens"
            />
            <Kpi
              label="Max profit"
              value={maxProfit}
              tone="text-up"
              sub={rr !== "–" ? `Reward : Risk ${rr}` : netPrem}
              hint={summary.exact ? "At expiry" : "Approximate: legs have different expiries"}
            />
            <Kpi
              label="Max loss"
              value={maxLoss}
              tone="text-down"
              sub={netPrem}
              hint={summary.maxLossUnlimited ? "Naked short calls: losses grow without limit as spot rises" : summary.exact ? "At expiry" : "Approximate: legs have different expiries"}
              badge={
                summary.maxLossUnlimited ? (
                  <span className="inline-flex items-center gap-0.5 rounded border border-amber-400/50 bg-amber-400/10 px-1 py-px text-[9px] font-semibold normal-case tracking-normal text-amber-300">
                    ⚠ Tail risk
                  </span>
                ) : undefined
              }
            />
            <Kpi label="Est. margin" value={active.length ? `₹${fmtInt(margin.margin)}` : "–"} sub={active.length ? roiText : undefined} hint={marginHint} />
            <Kpi
              className="col-span-2 md:col-span-1"
              label={`Breakeven${summary.breakevens.length === 1 ? "" : "s"}`}
              value={summary.breakevens.length ? summary.breakevens.map((b) => fmtInt(b)).join(" · ") : "None"}
              sub={summary.breakevens.length ? summary.breakevens.map(bePct).join(" · ") : undefined}
              hint={summary.breakevens.map((b) => `${fmtPrice(b)} (${bePct(b)})`).join("\n")}
            />
          </section>

          <section aria-label="Portfolio Greeks" className="flex flex-col gap-1.5">
            <div className="flex items-center gap-2 text-[10px] uppercase tracking-wider text-muted">
              Portfolio Greeks
              <span className="normal-case tracking-normal text-muted/70">{simulated ? `at ${fmtInt(simSpot)} · ${simLabel}` : "now"}</span>
              <button type="button" onClick={() => setAdvanced((a) => !a)} aria-expanded={advanced} className="ml-auto normal-case tracking-normal text-muted hover:text-fg">
                {advanced ? "Hide advanced" : "Advanced Greeks"}
              </button>
            </div>
            <div className={`grid grid-cols-2 gap-1.5 ${advanced ? "sm:grid-cols-5" : "sm:grid-cols-4"}`}>
              <Chip sym="Δ" name="Delta" value={signed(now.delta, 2)} unit="₹/pt" hint="Position delta: ₹ P&L for a 1-point move" />
              <Chip sym="Γ" name="Gamma" value={signed(now.gamma, 4)} unit="Δ/pt" hint="Change in position delta for a 1-point move" />
              <Chip sym="Θ" name="Theta" value={fmtPnlFull(now.theta)} unit="/day" hint="P&L from one calendar day of time decay" />
              <Chip sym="ν" name="Vega" value={fmtPnlFull(now.vega)} unit="/1% IV" hint="P&L for a 1 percentage-point rise in IV" />
              {advanced && <Chip sym="ρ" name="Rho" value={fmtPnlFull(now.rho)} unit="/1% r" hint="P&L for a 1 percentage-point rise in the risk-free rate" />}
            </div>
          </section>

          <Panel
            title={view === "chart" ? "Payoff" : "P&L scenario matrix"}
            right={
              <div className="flex flex-wrap items-center justify-end gap-2">
                <ShareToolbar query={shareQuery} card={cardInput} fileName={`niftylens-${slug(`${presetLabel}-${underlyingLabel}`)}.png`} disabled={!active.length} />
                <Segmented<"chart" | "matrix">
                  value={view}
                  options={["chart", "matrix"]}
                  labels={{ chart: "Payoff", matrix: "Matrix" }}
                  onChange={setView}
                  ariaLabel="View"
                />
              </div>
            }
          >
            {!active.length ? (
              <p className="py-16 text-center text-xs text-muted">Pick a preset or add a leg to see the payoff.</p>
            ) : view === "chart" ? (
              <>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-1 pb-2 text-[11px] text-muted">
                  <span className="flex items-center gap-1.5">
                    <span className="h-0.5 w-4 rounded" style={{ background: "linear-gradient(90deg, #ef4444 50%, #22c55e 50%)" }} />
                    At expiry{horizon > 0 ? ` (${Number(horizon.toFixed(2))}d)` : ""}
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="h-0 w-4 border-t-2 border-dashed border-accent" />
                    {simLabel}
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="h-3 w-0 border-l border-dashed border-amber-400" />
                    {simulated && s.sim.spotPct !== 0 ? "Simulated spot" : "Spot"}
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full border-2 border-fg bg-bg" />
                    Breakeven
                  </span>
                  {sd > 0 && (
                    <span className="flex items-center gap-1.5" title="Shaded: ±1σ (≈68%) and ±2σ (≈95%) expected range to expiry, centred on spot">
                      <span className="h-2.5 w-3 rounded-sm bg-accent/25" />
                      ±1σ / ±2σ range (σ = {fmtInt(sd)} pts)
                    </span>
                  )}
                </div>
                <VisualizerChart curve={curve} initialSpot={s.spot} simSpot={simSpot} breakevens={summary.breakevens} simLabel={simLabel} sdCenter={simSpot} sd={sd} />
              </>
            ) : (
              <ScenarioMatrix legs={s.legs} market={market} horizon={horizon} simSpot={simSpot} daysElapsed={days} ivShiftPct={s.sim.ivShiftPct} />
            )}
          </Panel>

          <Panel
            title="Legs"
            right={
              <>
                <span className="text-xs text-muted">
                  {active.length} active · lot {fmtInt(s.multiplier)}
                </span>
                {s.legs.length > 0 && (
                  <button type="button" onClick={s.clearLegs} className="text-xs text-muted hover:text-fg">
                    Clear all
                  </button>
                )}
              </>
            }
          >
            {s.legs.length > 0 && (
              <LegTable legs={s.legs} market={market} valuations={legVals} onChange={s.updateLeg} onDuplicate={s.duplicateLeg} onRemove={s.removeLeg} />
            )}
            <button
              type="button"
              onClick={s.addLeg}
              className="mt-2 w-full rounded border border-dashed border-line py-1.5 text-xs text-muted hover:border-accent hover:text-fg"
            >
              + Add leg (ATM call, {Number(s.newDte.toFixed(2))} DTE, IV {Number(s.newIvPct.toFixed(2))}%)
            </button>
            {!summary.exact && (
              <p className="mt-2 text-[11px] text-muted">
                Legs have different expiries. The expiry curve is drawn at the nearest expiry, with longer legs valued by BSM at their entry IV.
              </p>
            )}
          </Panel>
        </div>
      </div>
    </div>
  );
}
