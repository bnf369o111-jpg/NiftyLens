import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { DragUnit, PresetId, SizingModel, TailModel } from "@/lib/montecarlo/engine";
import { STRATEGY_PRESETS } from "@/lib/montecarlo/engine";
import type { ReturnFormat } from "@/lib/montecarlo/csv";
import { randomSeed } from "@/lib/montecarlo/rng";

export type LabMode = "manual" | "csv";

export interface LabInputs {
  mode: LabMode;
  presetId: PresetId | null;
  startCapital: number;
  winRatePct: number;
  avgWinR: number;
  avgLossR: number;
  fatTails: boolean;
  tailModel: Exclude<TailModel, "none">;
  tailCv: number;
  sizing: SizingModel;
  riskPct: number;
  riskAmount: number;
  drag: number;
  dragUnit: DragUnit;
  throttle: boolean;
  throttlePct: number;
  ruinPct: number;
  trades: number;
  paths: number;
  seed: number;
  lockSeed: boolean;
  autoRun: boolean;
  logScale: boolean;
  csvText: string;
  csvName: string | null;
  /** null = auto-detect. */
  csvFormat: ReturnFormat | null;
}

interface LabState extends LabInputs {
  set: (patch: Partial<LabInputs>) => void;
  applyPreset: (id: PresetId) => void;
  newSeed: () => void;
  reset: () => void;
}

export const DEFAULTS: LabInputs = {
  mode: "manual",
  presetId: "swing",
  startCapital: 500_000,
  winRatePct: 54,
  avgWinR: 1.8,
  avgLossR: 1,
  fatTails: false,
  tailModel: "lognormal",
  tailCv: 0.5,
  sizing: "fractional",
  riskPct: 1,
  riskAmount: 5000,
  drag: 0.05,
  dragUnit: "R",
  throttle: false,
  throttlePct: 15,
  ruinPct: 50,
  trades: 250,
  paths: 5000,
  seed: 20261204,
  lockSeed: true,
  autoRun: true,
  logScale: false,
  csvText: "",
  csvName: null,
  csvFormat: null,
};

/** Inputs that describe the edge: editing one of them clears the preset highlight. */
const EDGE_KEYS: (keyof LabInputs)[] = ["winRatePct", "avgWinR", "avgLossR"];
/** Saved CSV text is capped so localStorage stays small. */
const MAX_SAVED_CSV = 200_000;

export const useLabStore = create<LabState>()(
  persist(
    (set) => ({
      ...DEFAULTS,
      set: (patch) => set(() => ({ ...patch, ...(EDGE_KEYS.some((k) => k in patch) && !("presetId" in patch) ? { presetId: null } : {}) })),
      applyPreset: (id) => {
        const p = STRATEGY_PRESETS.find((x) => x.id === id)!;
        set({ presetId: id, mode: "manual", winRatePct: p.winRate * 100, avgWinR: p.avgWinR, avgLossR: 1 });
      },
      newSeed: () => set({ seed: randomSeed() }),
      reset: () => set({ ...DEFAULTS }),
    }),
    {
      name: "niftylens-montecarlo",
      version: 1,
      storage: createJSONStorage(() => localStorage),
      skipHydration: true,
      partialize: ({ set: _s, applyPreset: _a, newSeed: _n, reset: _r, ...rest }) => ({
        ...rest,
        csvText: rest.csvText.length <= MAX_SAVED_CSV ? rest.csvText : "",
        csvName: rest.csvText.length <= MAX_SAVED_CSV ? rest.csvName : null,
      }),
    },
  ),
);
