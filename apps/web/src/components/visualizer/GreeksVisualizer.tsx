"use client";

import { useEffect, useMemo, useState } from "react";
import { fmtInt, fmtPnlFull, fmtPrice } from "@/lib/format";
import {
  activeLegs,
  buildCurve,
  chartRange,
  entryMap,
  minDte,
  PRESETS,
  summarize,
  valueLeg,
  valuePortfolio,
  type LegValuation,
  type Market,
} from "@/lib/options/portfolio";
import { isDefaultSim, UNDERLYINGS, useVisualizerStore, type UnderlyingId } from "@/store/visualizer";
import { NumField, Panel, pnlTone, Segmented } from "./controls";
import { LegTable } from "./LegTable";
import { ScenarioMatrix } from "./ScenarioMatrix";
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

function Kpi({ label, value, tone, hint, big }: { label: string; value: React.ReactNode; tone?: string; hint?: string; big?: boolean }) {
  return (
    <div className="min-w-0 rounded-lg border border-line bg-panel px-3 py-2" title={hint}>
      <div className="text-[10px] uppercase tracking-wider text-muted">{label}</div>
      <div className={`num mt-0.5 truncate font-semibold ${big ? "text-lg leading-6" : "text-sm"} ${tone ?? "text-fg"}`}>{value}</div>
    </div>
  );
}

function GreekCard({ sym, name, value, unit, hint }: { sym: string; name: string; value: string; unit: string; hint: string }) {
  return (
    <div className="min-w-0 rounded-lg border border-line bg-panel px-3 py-2" title={hint}>
      <div className="flex items-baseline gap-1.5 text-[10px] uppercase tracking-wider text-muted">
        <span className="text-sm normal-case text-accent">{sym}</span>
        {name}
      </div>
      <div className="num mt-0.5 truncate text-sm font-semibold text-fg">{value}</div>
      <div className="text-[10px] text-muted">{unit}</div>
    </div>
  );
}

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

  useEffect(() => {
    Promise.resolve(useVisualizerStore.persist.rehydrate()).finally(() => setHydrated(true));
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
  const simLabel = days > 0 || ivShift !== 0 ? `T+${Number(days.toFixed(2))}d${ivShift ? ` · IV ${s.sim.ivShiftPct > 0 ? "+" : ""}${s.sim.ivShiftPct}%` : ""}` : "Today (T+0)";

  const maxProfit = summary.maxProfitUnlimited ? "Unlimited" : `${summary.exact ? "" : "≈ "}${fmtPnlFull(summary.maxProfit ?? 0)}`;
  const maxLoss = summary.maxLossUnlimited ? "Unlimited" : `${summary.exact ? "" : "≈ "}${fmtPnlFull(summary.maxLoss ?? 0)}`;
  const rr = summary.maxLossUnlimited
    ? "–"
    : summary.maxProfitUnlimited
      ? "∞"
      : summary.rewardRisk == null
        ? "–"
        : `${summary.rewardRisk.toFixed(2)} : 1`;
  const credit = summary.netPremium < 0;
  const step = daysStep(horizon);

  return (
    <div className="mx-auto flex max-w-[1600px] flex-col gap-3 p-3 sm:p-4" aria-busy={!hydrated}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h1 className="text-base font-semibold text-fg">Strategy &amp; Greeks Visualizer</h1>
        <span className="rounded border border-line px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-muted">Sandbox</span>
        <p className="text-xs text-muted">Every price and Greek is computed in your browser with Black-Scholes. No market data is used.</p>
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
            <div className="grid grid-cols-2 gap-1.5">
              {PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => s.applyPreset(p.id)}
                  className="flex items-center justify-between gap-2 rounded border border-line bg-panel-2 px-2 py-1.5 text-left text-xs text-fg/90 hover:border-accent hover:text-fg"
                >
                  <span className="truncate">{p.label}</span>
                  <span
                    className={`shrink-0 text-[9px] uppercase tracking-wider ${p.view === "Bullish" ? "text-up" : p.view === "Bearish" ? "text-down" : "text-muted"}`}
                  >
                    {p.view}
                  </span>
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
              <Slider
                label="Simulated spot"
                display={`${fmtPrice(simSpot)} (${signed(s.sim.spotPct, 1)}%)`}
                value={s.sim.spotPct}
                min={-25}
                max={25}
                step={0.1}
                ends={["−25%", "+25%"]}
                onChange={(spotPct) => s.setSim({ spotPct })}
              />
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
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 2xl:grid-cols-6">
            <Kpi
              label={simulated ? "Simulated P&L" : "P&L now"}
              value={fmtPnlFull(now.pnl)}
              tone={pnlTone(now.pnl)}
              big
              hint={`Spot ${fmtPrice(simSpot)}, ${simLabel}`}
            />
            <Kpi label={credit ? "Net credit" : "Net debit"} value={`₹${fmtInt(Math.abs(summary.netPremium))}`} tone={credit ? "text-up" : "text-fg"} />
            <Kpi label="Max profit" value={maxProfit} tone="text-up" hint={summary.exact ? "At expiry" : "Approximate: legs have different expiries"} />
            <Kpi label="Max loss" value={maxLoss} tone="text-down" hint={summary.exact ? "At expiry" : "Approximate: legs have different expiries"} />
            <Kpi label="Reward : Risk" value={rr} hint="Max profit divided by max loss" />
            <Kpi
              label={`Breakeven${summary.breakevens.length === 1 ? "" : "s"}`}
              value={summary.breakevens.length ? summary.breakevens.map((b) => fmtInt(b)).join(" · ") : "None"}
              hint={summary.breakevens.map((b) => `${fmtPrice(b)} (${signed(((b - s.spot) / s.spot) * 100, 2)}%)`).join("\n")}
            />
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            <GreekCard sym="Δ" name="Delta" value={signed(now.delta, 2)} unit="₹ per 1-pt move" hint="Position delta: lots × lot size × option delta" />
            <GreekCard sym="Γ" name="Gamma" value={signed(now.gamma, 4)} unit="Δ per 1-pt move" hint="Change in position delta for a 1-point move" />
            <GreekCard sym="Θ" name="Theta" value={fmtPnlFull(now.theta)} unit="₹ per day" hint="P&L from one calendar day of time decay" />
            <GreekCard sym="ν" name="Vega" value={fmtPnlFull(now.vega)} unit="₹ per 1% IV" hint="P&L for a 1 percentage-point rise in IV" />
            <GreekCard sym="ρ" name="Rho" value={fmtPnlFull(now.rho)} unit="₹ per 1% rate" hint="P&L for a 1 percentage-point rise in the risk-free rate" />
          </div>

          <Panel
            title={view === "chart" ? "Payoff" : "P&L scenario matrix"}
            right={
              <Segmented<"chart" | "matrix">
                value={view}
                options={["chart", "matrix"]}
                labels={{ chart: "Payoff chart", matrix: "Scenario matrix" }}
                onChange={setView}
                ariaLabel="View"
              />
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
                </div>
                <VisualizerChart curve={curve} initialSpot={s.spot} simSpot={simSpot} breakevens={summary.breakevens} simLabel={simLabel} />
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
