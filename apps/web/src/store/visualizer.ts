import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { buildPreset, PRESETS, type Leg, type PresetId } from "@/lib/options/portfolio";
import type { SharedSetup } from "@/lib/options/share";

/** Sandbox defaults per underlying. Lot sizes follow the NSE/BSE contract specs used across the app. */
export const UNDERLYINGS = {
  NIFTY: { label: "NIFTY", spot: 26150, lot: 65, step: 50, iv: 12 },
  BANKNIFTY: { label: "BANKNIFTY", spot: 59400, lot: 30, step: 100, iv: 13.5 },
  FINNIFTY: { label: "FINNIFTY", spot: 27650, lot: 60, step: 50, iv: 13 },
  MIDCPNIFTY: { label: "MIDCPNIFTY", spot: 13850, lot: 120, step: 25, iv: 15.5 },
  SENSEX: { label: "SENSEX", spot: 85600, lot: 20, step: 100, iv: 12 },
  CUSTOM: { label: "Custom", spot: 1000, lot: 1, step: 10, iv: 25 },
} as const;
export type UnderlyingId = keyof typeof UNDERLYINGS;

export interface SimState {
  /** Simulated spot as % change from the initial spot (−25 … +25). */
  spotPct: number;
  /** Calendar days elapsed (0 … nearest DTE). */
  daysElapsed: number;
  /** Relative IV shift in % (−50 … +100). */
  ivShiftPct: number;
}

export const DEFAULT_SIM: SimState = { spotPct: 0, daysElapsed: 0, ivShiftPct: 0 };
export const isDefaultSim = (s: SimState) => s.spotPct === 0 && s.daysElapsed === 0 && s.ivShiftPct === 0;

let seq = 0;
const newId = () => `${Date.now().toString(36)}${(seq++).toString(36)}`;
const withId = (l: Omit<Leg, "id">): Leg => ({ ...l, id: newId() });

interface VisualizerState {
  underlying: UnderlyingId;
  spot: number;
  ratePct: number;
  /** Contract multiplier / lot size. */
  multiplier: number;
  /** Strike interval presets snap to. */
  step: number;
  /** DTE and IV (%) for new legs and presets. */
  newDte: number;
  newIvPct: number;
  legs: Leg[];
  /** Preset the legs came from (names the share card); null once legs are edited by hand. */
  presetId: PresetId | null;
  sim: SimState;
  setUnderlying: (u: UnderlyingId) => void;
  setInputs: (patch: Partial<Pick<VisualizerState, "spot" | "ratePct" | "multiplier" | "step" | "newDte" | "newIvPct">>) => void;
  applyPreset: (id: PresetId) => void;
  addLeg: () => void;
  updateLeg: (id: string, patch: Partial<Omit<Leg, "id">>) => void;
  duplicateLeg: (id: string) => void;
  removeLeg: (id: string) => void;
  clearLegs: () => void;
  setSim: (patch: Partial<SimState>) => void;
  resetSim: () => void;
  /** Replace the whole setup with one decoded from a share link. */
  loadShared: (s: SharedSetup) => void;
}

const initial = UNDERLYINGS.NIFTY;
const presetLegs = (id: PresetId, spot: number, step: number, dte: number, ivPct: number) =>
  buildPreset(id, { spot, step, dte, iv: ivPct / 100 }).map(withId);

export const useVisualizerStore = create<VisualizerState>()(
  persist(
    (set, get) => ({
      underlying: "NIFTY",
      spot: initial.spot,
      ratePct: 6,
      multiplier: initial.lot,
      step: initial.step,
      newDte: 14,
      newIvPct: initial.iv,
      legs: presetLegs("iron_condor", initial.spot, initial.step, 14, initial.iv),
      presetId: "iron_condor",
      sim: DEFAULT_SIM,

      setUnderlying: (u) => {
        if (u === "CUSTOM") return set({ underlying: u });
        const d = UNDERLYINGS[u];
        const s = get();
        // Keep the strategy's shape: scale strikes to the new spot and snap them to its strike grid.
        const k = d.spot / s.spot;
        const legs = s.legs.map((l) => ({ ...l, strike: Math.max(d.step, Math.round((l.strike * k) / d.step) * d.step), iv: d.iv / 100, premium: null }));
        set({ underlying: u, spot: d.spot, multiplier: d.lot, step: d.step, newIvPct: d.iv, sim: DEFAULT_SIM, legs });
      },
      setInputs: (patch) =>
        set((s) => {
          const custom = ("spot" in patch || "multiplier" in patch || "step" in patch) && s.underlying !== "CUSTOM";
          return { ...patch, ...(custom ? { underlying: "CUSTOM" as UnderlyingId } : {}) };
        }),
      applyPreset: (id) => {
        const s = get();
        set({ legs: presetLegs(id, s.spot, s.step, s.newDte, s.newIvPct), presetId: id, sim: DEFAULT_SIM });
      },
      addLeg: () => {
        const s = get();
        const atm = Math.round(s.spot / s.step) * s.step;
        set({ legs: [...s.legs, withId({ enabled: true, action: "BUY", type: "CALL", strike: atm, lots: 1, dte: s.newDte, iv: s.newIvPct / 100, premium: null })], presetId: null });
      },
      updateLeg: (id, patch) => set((s) => ({ legs: s.legs.map((l) => (l.id === id ? { ...l, ...patch } : l)), presetId: null })),
      duplicateLeg: (id) =>
        set((s) => {
          const i = s.legs.findIndex((l) => l.id === id);
          if (i < 0) return s;
          const legs = [...s.legs];
          legs.splice(i + 1, 0, { ...s.legs[i], id: newId() });
          return { legs, presetId: null };
        }),
      removeLeg: (id) => set((s) => ({ legs: s.legs.filter((l) => l.id !== id), presetId: null })),
      clearLegs: () => set({ legs: [], presetId: null, sim: DEFAULT_SIM }),
      setSim: (patch) => set((s) => ({ sim: { ...s.sim, ...patch } })),
      resetSim: () => set({ sim: DEFAULT_SIM }),
      loadShared: (sh) =>
        set({
          underlying: sh.underlying in UNDERLYINGS ? (sh.underlying as UnderlyingId) : "CUSTOM",
          spot: sh.spot,
          ratePct: sh.ratePct,
          multiplier: sh.multiplier,
          step: sh.step,
          newDte: sh.newDte,
          newIvPct: sh.newIvPct,
          legs: sh.legs.map(withId),
          presetId: PRESETS.find((p) => p.id === sh.preset)?.id ?? null,
          sim: DEFAULT_SIM,
        }),
    }),
    {
      name: "niftylens-visualizer",
      version: 1,
      storage: createJSONStorage(() => localStorage),
      // Loaded after mount (see GreeksVisualizer) so server and first client render match.
      skipHydration: true,
      partialize: (s) => ({
        underlying: s.underlying,
        spot: s.spot,
        ratePct: s.ratePct,
        multiplier: s.multiplier,
        step: s.step,
        newDte: s.newDte,
        newIvPct: s.newIvPct,
        legs: s.legs,
        presetId: s.presetId,
      }),
    },
  ),
);
