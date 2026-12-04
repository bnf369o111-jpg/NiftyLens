"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { fmtInt, fmtLakh } from "@/lib/format";
import { FORMAT_LABELS, parseTrades, SAMPLE_CSV, summarizeTrades, toR, type ReturnFormat } from "@/lib/montecarlo/csv";
import { edgeStats, STRATEGY_PRESETS, type SimConfig, type TradeSource } from "@/lib/montecarlo/engine";
import { randomSeed } from "@/lib/montecarlo/rng";
import { useMonteCarlo } from "@/lib/montecarlo/useMonteCarlo";
import { useLabStore, type LabInputs } from "@/store/montecarlo";
import { NumField, Panel, Segmented } from "../visualizer/controls";
import { FanChart, MC } from "./FanChart";
import { DrawdownHistogram, SensitivityChart } from "./LabCharts";

const FORMAT_SHORT: Record<ReturnFormat, string> = { pct: "%", r: "R", inr: "₹" };
const pct = (x: number, d = 1) => `${(x * 100).toFixed(d)}%`;
const rupees = (n: number) => `₹${fmtLakh(n)}`;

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
  onChange,
  badge,
  ends,
}: {
  label: string;
  display: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
  badge?: React.ReactNode;
  ends?: [string, string];
}) {
  return (
    <label className="block">
      <span className="flex items-baseline justify-between gap-2 text-xs">
        <span className="text-muted">{label}</span>
        <span className="flex items-center gap-2">
          {badge}
          <span className="num text-fg">{display}</span>
        </span>
      </span>
      <input type="range" className="slider mt-2 w-full" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
      {ends && (
        <span className="num mt-0.5 flex justify-between text-[10px] text-muted/70">
          <span>{ends[0]}</span>
          <span>{ends[1]}</span>
        </span>
      )}
    </label>
  );
}

function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-2 text-xs" title={hint}>
      <span className="text-fg/90">{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
        className={`relative h-4 w-7 shrink-0 rounded-full border transition-colors ${checked ? "border-accent bg-accent/70" : "border-line bg-panel-2"}`}
      >
        <span className={`absolute top-0.5 h-2.5 w-2.5 rounded-full bg-fg transition-all ${checked ? "left-3.5" : "left-0.5"}`} />
      </button>
    </label>
  );
}

type Tone = "good" | "warn" | "bad" | "neutral";
const TONE: Record<Tone, string> = {
  good: "border-up/40 text-up",
  warn: "border-amber-400/40 text-amber-300",
  bad: "border-down/50 text-down",
  neutral: "border-line text-fg",
};

function Kpi({ label, value, sub, tone = "neutral", badge }: { label: string; value: string; sub?: React.ReactNode; tone?: Tone; badge?: React.ReactNode }) {
  return (
    <div className={`min-w-0 rounded-lg border bg-panel px-3 py-2.5 ${TONE[tone].split(" ")[0]}`}>
      <div className="truncate text-[10px] uppercase tracking-wider text-muted">{label}</div>
      <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className={`num text-xl font-semibold leading-none ${TONE[tone].split(" ")[1]}`}>{value}</span>
        {badge}
      </div>
      {sub && <div className="mt-1 truncate text-[11px] text-muted">{sub}</div>}
    </div>
  );
}

/** Where the chosen risk sits relative to Kelly. */
function kellyBadge(risk: number, full: number, hasEdge: boolean): { text: string; cls: string } {
  if (!hasEdge) return { text: "No edge", cls: "border-down/50 bg-down/10 text-down" };
  if (risk <= full * 0.25 + 1e-12) return { text: "≤ ¼ Kelly", cls: "border-up/40 bg-up/10 text-up" };
  if (risk <= full * 0.5 + 1e-12) return { text: "≤ ½ Kelly", cls: "border-up/40 bg-up/10 text-up" };
  if (risk <= full + 1e-12) return { text: "½–1× Kelly", cls: "border-amber-400/40 bg-amber-400/10 text-amber-300" };
  if (risk <= 2 * full) return { text: `${(risk / full).toFixed(1)}× Kelly`, cls: "border-down/50 bg-down/10 text-down" };
  return { text: "Over-betting", cls: "border-down/50 bg-down/15 text-down" };
}

function downloadSample() {
  const blob = new Blob([SAMPLE_CSV], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "niftylens-sample-trades.csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function CsvPanel({ s }: { s: LabInputs & { set: (p: Partial<LabInputs>) => void } }) {
  const [drag, setDrag] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const parsed = useMemo(() => parseTrades(s.csvText, s.csvFormat ?? undefined), [s.csvText, s.csvFormat]);
  const sum = useMemo(() => summarizeTrades(parsed.values, parsed.format), [parsed]);
  const unitFmt = (v: number) => (parsed.format === "inr" ? `₹${fmtInt(Math.round(v))}` : parsed.format === "pct" ? `${v.toFixed(2)}%` : `${v.toFixed(2)}R`);

  const readFile = (f: File | undefined) => {
    if (!f) return;
    if (f.size > 5_000_000) return alertless(s, "File is over 5 MB");
    f.text().then((text) => s.set({ csvText: text, csvName: f.name, csvFormat: null }));
  };

  return (
    <div className="space-y-3">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          readFile(e.dataTransfer.files[0]);
        }}
        onClick={() => fileRef.current?.click()}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && fileRef.current?.click()}
        className={`flex cursor-pointer flex-col items-center gap-1 rounded-lg border border-dashed px-3 py-4 text-center text-xs transition-colors ${
          drag ? "border-accent bg-accent/10 text-fg" : "border-line bg-panel-2/50 text-muted hover:border-accent/60 hover:text-fg"
        }`}
      >
        <span className="font-medium text-fg/90">{s.csvName ?? "Drop a trade log CSV here"}</span>
        <span>or click to browse · % return, R-multiple or ₹ P&amp;L</span>
        <input ref={fileRef} type="file" accept=".csv,.tsv,.txt,text/csv,text/plain" className="hidden" onChange={(e) => readFile(e.target.files?.[0])} />
      </div>
      <div className="flex items-center justify-between gap-2">
        <button type="button" onClick={downloadSample} className="text-xs text-accent hover:underline">
          Download sample CSV
        </button>
        <button type="button" onClick={() => s.set({ csvText: SAMPLE_CSV, csvName: "sample-trades.csv", csvFormat: null })} className="text-xs text-muted hover:text-fg">
          Load sample
        </button>
        {s.csvText && (
          <button type="button" onClick={() => s.set({ csvText: "", csvName: null, csvFormat: null })} className="text-xs text-muted hover:text-down">
            Clear
          </button>
        )}
      </div>
      <Field label="Or paste trade returns">
        <textarea
          value={s.csvText}
          onChange={(e) => s.set({ csvText: e.target.value, csvName: null })}
          rows={3}
          spellCheck={false}
          placeholder={"1.8, -1, 2.4R, -1, 0.6 …\nor one value per line"}
          className="num w-full resize-y rounded border border-line bg-panel-2 px-2 py-1 text-[11px] text-fg placeholder:text-muted/60 focus:border-accent focus:outline-none"
        />
      </Field>
      {parsed.values.length > 0 && (
        <div className="space-y-2 rounded border border-line bg-panel-2/60 p-2">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="text-muted" title={FORMAT_LABELS[parsed.format]}>
              Format{parsed.column ? <> · column <span className="text-fg/90">{parsed.column}</span></> : null}
            </span>
            <Segmented<ReturnFormat | "auto">
              ariaLabel="Return format"
              value={s.csvFormat ?? "auto"}
              options={["auto", "pct", "r", "inr"]}
              labels={{ auto: `Auto: ${FORMAT_SHORT[parsed.format]}`, pct: "%", r: "R", inr: "₹" }}
              onChange={(v) => s.set({ csvFormat: v === "auto" ? null : v })}
            />
          </div>
          <dl className="num grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
            <dt className="text-muted">Trades</dt>
            <dd className="text-right text-fg">{fmtInt(sum.count)}</dd>
            <dt className="text-muted">Win rate</dt>
            <dd className="text-right text-fg">{pct(sum.winRate)}</dd>
            <dt className="text-muted">Expectancy</dt>
            <dd className={`text-right ${sum.expectancy > 0 ? "text-up" : sum.expectancy < 0 ? "text-down" : "text-fg"}`}>
              {unitFmt(sum.expectancy)}
              {parsed.format !== "r" && <span className="text-muted"> ({sum.expectancyR.toFixed(2)}R)</span>}
            </dd>
            <dt className="text-muted">Profit factor</dt>
            <dd className="text-right text-fg">{Number.isFinite(sum.profitFactor) ? sum.profitFactor.toFixed(2) : "∞"}</dd>
            <dt className="text-muted">Avg win / loss</dt>
            <dd className="text-right text-fg">
              {unitFmt(sum.avgWin)} / {unitFmt(sum.avgLoss)}
            </dd>
          </dl>
          {parsed.format !== "r" && (
            <p className="text-[10px] leading-snug text-muted">
              Converted to R with 1R = average loss ({unitFmt(sum.unit)}), so position sizing applies to your own trade distribution.
            </p>
          )}
          {parsed.skipped > 0 && (
            <p className="text-[10px] leading-snug text-amber-300/90" title={parsed.skippedSamples.join("\n")}>
              Skipped {parsed.skipped} row{parsed.skipped === 1 ? "" : "s"} without a number
              {parsed.skippedSamples[0] ? <> (e.g. “{parsed.skippedSamples[0].slice(0, 40)}”)</> : null}.
            </p>
          )}
          {sum.count < 30 && <p className="text-[10px] text-amber-300/90">Fewer than 30 trades: bootstrap results will be noisy.</p>}
        </div>
      )}
    </div>
  );
}

// No browser alert dialogs in the app; oversize files just set a note in the name slot.
function alertless(s: { set: (p: Partial<LabInputs>) => void }, msg: string) {
  s.set({ csvName: msg });
}

export function MonteCarloLab() {
  const s = useLabStore();
  const mc = useMonteCarlo();
  const [hydrated, setHydrated] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

  useEffect(() => {
    Promise.resolve(useLabStore.persist.rehydrate()).finally(() => setHydrated(true));
  }, []);

  // Trade source from the current inputs.
  const csv = useMemo(() => {
    if (s.mode !== "csv") return null;
    const parsed = parseTrades(s.csvText, s.csvFormat ?? undefined);
    const sum = summarizeTrades(parsed.values, parsed.format);
    return { parsed, sum, returnsR: toR(parsed.values, sum.unit) };
  }, [s.mode, s.csvText, s.csvFormat]);

  const source: TradeSource | null = useMemo(() => {
    if (s.mode === "csv") return csv && csv.returnsR.length > 0 ? { kind: "bootstrap", returnsR: csv.returnsR } : null;
    return {
      kind: "parametric",
      winRate: s.winRatePct / 100,
      avgWinR: s.avgWinR,
      avgLossR: s.avgLossR,
      tails: s.fatTails ? s.tailModel : "none",
      tailCv: s.tailCv,
    };
  }, [s.mode, csv, s.winRatePct, s.avgWinR, s.avgLossR, s.fatTails, s.tailModel, s.tailCv]);

  const config: SimConfig | null = useMemo(
    () =>
      source && {
        source,
        startCapital: s.startCapital,
        sizing: s.sizing,
        riskFraction: s.riskPct / 100,
        riskAmount: s.riskAmount,
        drag: s.dragUnit === "R" ? s.drag : s.drag / 100,
        dragUnit: s.dragUnit,
        throttle: s.throttle,
        throttleDrawdown: s.throttlePct / 100,
        ruinDrawdown: s.ruinPct / 100,
        trades: s.trades,
        paths: s.paths,
        seed: s.seed,
        samplePaths: 80,
      },
    [source, s.startCapital, s.sizing, s.riskPct, s.riskAmount, s.drag, s.dragUnit, s.throttle, s.throttlePct, s.ruinPct, s.trades, s.paths, s.seed],
  );

  const edge = useMemo(() => (source ? edgeStats(source, config?.drag ?? 0, s.dragUnit) : null), [source, config?.drag, s.dragUnit]);
  const kelly = edge?.kelly;
  const currentRisk = s.sizing === "fractional" ? s.riskPct / 100 : s.riskAmount / s.startCapital;

  const run = (reseed: boolean) => {
    if (!config) return;
    let cfg = config;
    if (reseed && !s.lockSeed) {
      const seed = randomSeed();
      s.set({ seed });
      cfg = { ...config, seed };
    }
    mc.run(cfg);
  };

  // Debounced auto-recalculate. With the seed unlocked, auto runs keep the current seed so sliders stay
  // comparable; the Run button draws a fresh one.
  const runSim = mc.run;
  useEffect(() => {
    if (!hydrated || !config) return;
    if (!s.autoRun && mc.result) return;
    const id = setTimeout(() => runSim(config), mc.result ? 220 : 0);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated, config, s.autoRun, runSim]);

  const r = mc.result;
  const stale = !!r && mc.config !== config;
  const rorTone: "good" | "warn" | "bad" = !r ? "good" : r.riskOfRuin > 0.05 ? "bad" : r.riskOfRuin >= 0.01 ? "warn" : "good";
  const riskMax = Math.min(50, Math.max(5, Math.ceil(((kelly?.riskFraction ?? 0) * 2 * 100) / 5) * 5));
  const badge = kelly ? kellyBadge(currentRisk, kelly.riskFraction, kelly.hasEdge) : null;

  return (
    <div className="mx-auto flex max-w-[1600px] flex-col gap-3 p-3 sm:p-4" aria-busy={!hydrated}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h1 className="text-base font-semibold text-fg">Monte Carlo Strategy &amp; Sizing Lab</h1>
        <span className="inline-flex items-center gap-2 rounded-full border border-cyan-400/40 bg-cyan-400/10 px-2.5 py-0.5 text-[11px] font-semibold text-cyan-300">
          Runs in your browser <span className="text-cyan-300/50">•</span> No market data
        </span>
        <span className="num ml-auto text-[11px] text-muted" aria-live="polite">
          {mc.running
            ? "Simulating…"
            : r
              ? `${fmtInt(r.paths)} paths × ${fmtInt(r.trades)} trades in ${r.elapsedMs.toFixed(0)} ms · seed ${r.seed}`
              : ""}
        </span>
      </div>

      <div className="grid gap-3 xl:grid-cols-[330px_minmax(0,1fr)]">
        {/* ------------------------------------------------ Sidebar */}
        <aside className="flex min-w-0 flex-col gap-3">
          <Panel title="Trade model">
            <div className="mb-3 grid grid-cols-2 overflow-hidden rounded border border-line text-xs font-semibold" role="tablist">
              {(["manual", "csv"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  role="tab"
                  aria-selected={s.mode === m}
                  onClick={() => s.set({ mode: m })}
                  className={`px-2 py-1.5 ${s.mode === m ? "bg-accent/20 text-fg" : "text-muted hover:text-fg"}`}
                >
                  {m === "manual" ? "Manual Stats" : "Upload CSV"}
                </button>
              ))}
            </div>

            {s.mode === "manual" ? (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-1.5">
                  {STRATEGY_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => s.applyPreset(p.id)}
                      aria-pressed={s.presetId === p.id}
                      title={p.note}
                      className={`min-w-0 rounded border px-2 py-1.5 text-left text-xs leading-tight hover:border-accent ${
                        s.presetId === p.id ? "border-accent/60 bg-accent/10 text-fg" : "border-line bg-panel-2 text-fg/90"
                      }`}
                    >
                      <span className={`block font-medium ${p.id === "negative" ? "text-down" : ""}`}>{p.label}</span>
                      <span className="num block text-[10px] text-muted">
                        {Math.round(p.winRate * 100)}% · {p.avgWinR}R
                      </span>
                    </button>
                  ))}
                </div>
                <Slider
                  label="Win rate"
                  display={`${s.winRatePct.toFixed(0)}%`}
                  value={s.winRatePct}
                  min={0}
                  max={100}
                  step={1}
                  onChange={(winRatePct) => s.set({ winRatePct })}
                />
                <div className="grid grid-cols-2 gap-2">
                  <Field label="Avg win (R)" hint="Reward-to-risk: average winner as a multiple of the amount risked">
                    <NumField aria-label="Average win in R" value={s.avgWinR} min={0} max={100} onCommit={(avgWinR) => s.set({ avgWinR })} />
                  </Field>
                  <Field label="Avg loss (R)" hint="Average loser in R. 1.0 means losers hit the full planned stop.">
                    <NumField aria-label="Average loss in R" value={s.avgLossR} min={0.01} max={100} onCommit={(avgLossR) => s.set({ avgLossR })} />
                  </Field>
                </div>
                <div className="space-y-2 rounded border border-line/70 p-2">
                  <Toggle
                    label="Fat tails / trade variance"
                    hint="Sample each win and loss size around its average instead of fixed ±R"
                    checked={s.fatTails}
                    onChange={(fatTails) => s.set({ fatTails })}
                  />
                  {s.fatTails && (
                    <>
                      <Segmented
                        ariaLabel="Magnitude distribution"
                        value={s.tailModel}
                        options={["lognormal", "normal"] as const}
                        labels={{ lognormal: "Log-normal", normal: "Normal" }}
                        onChange={(tailModel) => s.set({ tailModel })}
                      />
                      <Slider
                        label="Variance (σ / mean)"
                        display={s.tailCv.toFixed(2)}
                        value={s.tailCv}
                        min={0.1}
                        max={1.5}
                        step={0.05}
                        onChange={(tailCv) => s.set({ tailCv })}
                      />
                    </>
                  )}
                </div>
              </div>
            ) : (
              <CsvPanel s={s} />
            )}
            {edge && (
              <div className="num mt-3 flex justify-between border-t border-line pt-2 text-[11px]">
                <span className="text-muted">Expectancy{s.dragUnit === "R" && s.drag > 0 ? " after costs" : ""}</span>
                <span className={edge.expectancyR > 0 ? "text-up" : edge.expectancyR < 0 ? "text-down" : "text-fg"}>
                  {edge.expectancyR >= 0 ? "+" : "−"}
                  {Math.abs(edge.expectancyR).toFixed(3)}R / trade
                </span>
              </div>
            )}
          </Panel>

          <Panel title="Position sizing">
            <div className="space-y-3">
              <Field label="Starting capital (₹)">
                <NumField aria-label="Starting capital" value={s.startCapital} min={1000} max={1e11} decimals={0} onCommit={(startCapital) => s.set({ startCapital })} />
              </Field>
              <Segmented
                ariaLabel="Sizing model"
                value={s.sizing}
                options={["fractional", "fixed"] as const}
                labels={{ fractional: "% of equity (compounding)", fixed: "Fixed ₹ risk" }}
                onChange={(sizing) => s.set({ sizing })}
              />
              {s.sizing === "fractional" ? (
                <Slider
                  label="Risk per trade"
                  display={`${s.riskPct.toFixed(2)}%`}
                  value={Math.min(s.riskPct, riskMax)}
                  min={0.1}
                  max={riskMax}
                  step={0.05}
                  onChange={(riskPct) => s.set({ riskPct })}
                  badge={badge && <span className={`rounded-full border px-1.5 py-px text-[10px] font-semibold ${badge.cls}`}>{badge.text}</span>}
                  ends={["0.1%", `${riskMax}%`]}
                />
              ) : (
                <Field label="Risk per trade (₹)" hint="Non-compounding: the same rupee risk every trade">
                  <NumField aria-label="Risk per trade in rupees" value={s.riskAmount} min={1} max={1e10} decimals={0} onCommit={(riskAmount) => s.set({ riskAmount })} />
                  <span className="mt-1 flex items-center justify-between text-[10px] text-muted">
                    <span>≈ {pct(currentRisk, 2)} of starting capital</span>
                    {badge && <span className={`rounded-full border px-1.5 py-px font-semibold ${badge.cls}`}>{badge.text}</span>}
                  </span>
                </Field>
              )}
              {kelly && (
                <div className="num grid grid-cols-3 gap-1 text-center text-[10px]">
                  {[
                    ["¼ Kelly", kelly.riskFraction * 0.25],
                    ["½ Kelly", kelly.riskFraction * 0.5],
                    ["Full Kelly", kelly.riskFraction],
                  ].map(([l, v]) => (
                    <button
                      key={l as string}
                      type="button"
                      disabled={!kelly.hasEdge}
                      onClick={() =>
                        s.sizing === "fractional"
                          ? s.set({ riskPct: Math.max(0.1, Number(((v as number) * 100).toFixed(2))) })
                          : s.set({ riskAmount: Math.max(1, Math.round((v as number) * s.startCapital)) })
                      }
                      className="rounded border border-line bg-panel-2 px-1 py-1 text-muted hover:border-accent hover:text-fg disabled:opacity-40"
                      title="Use this size"
                    >
                      <span className="block">{l}</span>
                      <span className="block text-fg">{kelly.hasEdge ? pct(v as number, 2) : "—"}</span>
                    </button>
                  ))}
                </div>
              )}
              <div className="space-y-2 rounded border border-line/70 p-2">
                <Toggle
                  label="Drawdown throttle"
                  hint="Halve the risk per trade while equity is more than X% below its peak"
                  checked={s.throttle}
                  onChange={(throttle) => s.set({ throttle })}
                />
                {s.throttle && (
                  <Slider
                    label="Halve risk when drawdown exceeds"
                    display={`${s.throttlePct}%`}
                    value={s.throttlePct}
                    min={2}
                    max={50}
                    step={1}
                    onChange={(throttlePct) => s.set({ throttlePct })}
                  />
                )}
              </div>
              <Slider
                label="Ruin threshold (drawdown from start)"
                display={`−${s.ruinPct}% · ${rupees(s.startCapital * (1 - s.ruinPct / 100))}`}
                value={s.ruinPct}
                min={20}
                max={80}
                step={5}
                onChange={(ruinPct) => s.set({ ruinPct })}
                ends={["20%", "80%"]}
              />
            </div>
          </Panel>

          <Panel
            title="Simulation"
            right={
              <button type="button" onClick={() => setShowAdvanced(!showAdvanced)} className="text-xs text-muted hover:text-fg" aria-expanded={showAdvanced}>
                {showAdvanced ? "Hide costs & seed" : "Costs & seed"}
              </button>
            }
          >
            <div className="space-y-3">
              <Slider
                label="Trades per path"
                display={fmtInt(s.trades)}
                value={s.trades}
                min={100}
                max={1000}
                step={50}
                onChange={(trades) => s.set({ trades })}
                ends={["100", "1,000"]}
              />
              <Slider
                label="Simulation runs"
                display={fmtInt(s.paths)}
                value={s.paths}
                min={1000}
                max={10000}
                step={500}
                onChange={(paths) => s.set({ paths })}
                ends={["1,000", "10,000"]}
              />
              {showAdvanced && (
                <div className="space-y-3 rounded border border-line/70 p-2">
                  <div className="grid grid-cols-[1fr_auto] items-end gap-2">
                    <Field label={s.dragUnit === "R" ? "Costs per trade (R)" : "Costs per trade (% equity)"} hint="Slippage + brokerage + taxes per round trip">
                      <NumField aria-label="Costs per trade" value={s.drag} min={0} max={s.dragUnit === "R" ? 5 : 10} decimals={3} onCommit={(drag) => s.set({ drag })} />
                    </Field>
                    <Segmented ariaLabel="Cost unit" value={s.dragUnit} options={["R", "pctEquity"] as const} labels={{ R: "R", pctEquity: "%" }} onChange={(dragUnit) => s.set({ dragUnit })} />
                  </div>
                  <Toggle label="Lock seed" hint="Keep the same random trade sequences while you change sizing" checked={s.lockSeed} onChange={(lockSeed) => s.set({ lockSeed })} />
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="num text-muted">Seed {s.seed}</span>
                    <button type="button" onClick={() => s.newSeed()} className="text-accent hover:underline">
                      New seed
                    </button>
                  </div>
                </div>
              )}
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => run(true)}
                  disabled={!config}
                  className="flex-1 rounded-md bg-accent px-3 py-2 text-sm font-semibold text-white shadow hover:bg-accent/90 disabled:opacity-40"
                >
                  {mc.running ? "Running…" : "Run Simulation"}
                </button>
                <Toggle label="Auto" hint="Re-run automatically (debounced) when inputs change" checked={s.autoRun} onChange={(autoRun) => s.set({ autoRun })} />
              </div>
              {!s.lockSeed && <p className="text-[10px] text-muted">Seed unlocked: each Run draws new random trade sequences.</p>}
            </div>
          </Panel>
        </aside>

        {/* ------------------------------------------------ Results */}
        <section className={`flex min-w-0 flex-col gap-3 transition-opacity ${stale || mc.running ? "opacity-80" : ""}`}>
          {!config && (
            <div className="rounded-lg border border-line bg-panel p-6 text-center text-sm text-muted">
              Upload or paste a trade log to run the bootstrap, or switch to Manual Stats.
            </div>
          )}
          {mc.error && <div className="rounded-lg border border-down/50 bg-down/10 p-3 text-xs text-down">Simulation failed: {mc.error}</div>}

          <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-5">
            <Kpi
              label="Risk of ruin"
              value={r ? pct(r.riskOfRuin, r.riskOfRuin > 0 && r.riskOfRuin < 0.01 ? 2 : 1) : "—"}
              tone={r ? (rorTone === "good" ? "good" : rorTone === "warn" ? "warn" : "bad") : "neutral"}
              sub={r ? `Paths touching ${rupees(r.ruinLevel)} (−${s.ruinPct}%)` : undefined}
            />
            <Kpi
              label="Median ending equity"
              value={r ? rupees(r.medianEnd) : "—"}
              badge={
                r && (
                  <span className={`num rounded-full border px-1.5 py-px text-[10px] font-semibold ${r.medianReturn >= 0 ? "border-up/40 text-up" : "border-down/50 text-down"}`}>
                    {r.medianReturn >= 0 ? "+" : "−"}
                    {Math.abs(r.medianReturn * 100) >= 1000 ? fmtInt(Math.abs(r.medianReturn * 100)) : Math.abs(r.medianReturn * 100).toFixed(1)}%
                  </span>
                )
              }
              sub={r ? `from ${rupees(s.startCapital)} after ${fmtInt(r.trades)} trades` : undefined}
            />
            <Kpi
              label="95th pct max drawdown"
              value={r ? `−${pct(r.maxDrawdown.p95)}` : "—"}
              tone={r ? (r.maxDrawdown.p95 >= s.ruinPct / 100 ? "bad" : r.maxDrawdown.p95 >= 0.25 ? "warn" : "neutral") : "neutral"}
              sub="1-in-20 worst-case drawdown"
            />
            <Kpi
              label="Recommended size (½ Kelly)"
              value={kelly ? (kelly.hasEdge ? pct(kelly.riskFraction * 0.5, 2) : "No edge") : "—"}
              tone={kelly && !kelly.hasEdge ? "bad" : "neutral"}
              sub={kelly ? (kelly.hasEdge ? `Full Kelly ${pct(kelly.riskFraction, 2)} risk / trade` : "No statistical edge: don't size up") : undefined}
            />
            <Kpi
              label="Probability of profit"
              value={r ? pct(r.probProfit) : "—"}
              tone={r ? (r.probProfit >= 0.8 ? "good" : r.probProfit < 0.5 ? "bad" : "neutral") : "neutral"}
              sub={r ? `Ending above ${rupees(s.startCapital)}` : undefined}
            />
          </div>

          <Panel
            title="Equity curve fan"
            right={
              <>
                <span className="hidden items-center gap-3 text-[10px] text-muted sm:flex">
                  <Legend color={MC.up} label="95th" />
                  <Legend color={MC.median} label="Median" />
                  <Legend color={MC.coral} label="5th" />
                  <Legend color={MC.ruin} label="Ruin" dashed />
                </span>
                <Segmented ariaLabel="Y scale" value={s.logScale ? "log" : "lin"} options={["lin", "log"] as const} labels={{ lin: "Linear", log: "Log" }} onChange={(v) => s.set({ logScale: v === "log" })} />
              </>
            }
          >
            <div className="h-[300px] sm:h-[380px]">
              {r ? <FanChart result={r} startCapital={mc.config?.startCapital ?? s.startCapital} logScale={s.logScale} /> : <Skeleton />}
            </div>
            {r && (
              <p className="num mt-1 text-[10px] text-muted">
                Shaded: 25th–75th and 5th–95th percentile bands · grey: {r.sampleCount} of {fmtInt(r.paths)} simulated paths · x-axis: trade number
              </p>
            )}
          </Panel>

          <div className="grid gap-3 lg:grid-cols-2">
            <Panel
              title="Max drawdown distribution"
              right={r && <span className="num text-[10px] text-muted">mean −{pct(r.maxDrawdown.mean)} · 99th −{pct(r.maxDrawdown.p99)}</span>}
            >
              <div className="h-[240px]">{r ? <DrawdownHistogram result={r} /> : <Skeleton />}</div>
              <p className="mt-1 text-[10px] text-muted">Share of paths by worst peak-to-trough drawdown. Coral bars: the worst 5%.</p>
            </Panel>
            <Panel
              title="Kelly & risk-of-ruin sensitivity"
              right={mc.sweeping && <span className="text-[10px] text-muted">Sweeping…</span>}
            >
              <div className="h-[240px]">
                {mc.sweep && kelly ? (
                  <SensitivityChart sweep={mc.sweep} current={currentRisk} kelly={kelly.riskFraction} halfKelly={kelly.riskFraction / 2} />
                ) : (
                  <Skeleton />
                )}
              </div>
              <p className="mt-1 flex flex-wrap gap-x-3 text-[10px] text-muted">
                <Legend color={MC.up} label="Median growth / trade (left)" />
                <Legend color={MC.ruin} label="Risk of ruin (right)" />
                <Legend color="#4f8cff" label="Your risk" />
                <span>Fixed-fractional sweep, same random trades at every size.</span>
              </p>
            </Panel>
          </div>

          <p className="text-[10px] leading-relaxed text-muted">
            Trades are independent draws: real results can cluster (streaks, regime changes), so treat these as a lower bound on real-world
            drawdowns. Kelly assumes the win rate and payoff are known exactly; most traders size at ½ Kelly or less. For education and
            analysis only, not investment advice.
          </p>
        </section>
      </div>
    </div>
  );
}

function Legend({ color, label, dashed }: { color: string; label: string; dashed?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1">
      <span className={`w-3 ${dashed ? "border-t-2 border-dashed" : "h-0.5 rounded"}`} style={dashed ? { borderColor: color } : { background: color }} />
      {label}
    </span>
  );
}

function Skeleton() {
  return <div className="h-full w-full animate-pulse rounded bg-panel-2/60" />;
}
