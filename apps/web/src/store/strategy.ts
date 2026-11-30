import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { LegIn, OptionType, Side, WhatIfIn } from "@/lib/types";

export interface BuilderLeg {
  id: string;
  option_type: OptionType;
  strike: number;
  expiry: string;
  side: Side;
  lots: number;
  /** Per-unit entry premium. null = follow the live LTP. */
  entry_price: number | null;
}

export const DEFAULT_WHAT_IF: WhatIfIn = { spot_change_pct: 0, days_forward: null, iv_shift: 0 };

export const isDefaultWhatIf = (w: WhatIfIn) =>
  w.spot_change_pct === 0 && !w.days_forward && w.iv_shift === 0;

let seq = 0;
const newId = () => `${Date.now().toString(36)}-${(seq++).toString(36)}`;

export type AddResult = "added" | "limit";

interface StrategyState {
  symbol: string;
  legs: BuilderLeg[];
  whatIf: WhatIfIn;
  /** Switching symbol clears legs: strikes and expiries don't carry over. */
  setSymbol: (symbol: string) => void;
  /** maxLegs: the plan's leg limit (null = unlimited). Returns "limit" when it would be exceeded. */
  /** merge: same contract + side again adds lots to the existing row instead of a new row. */
  addLeg: (symbol: string, leg: Omit<BuilderLeg, "id">, maxLegs: number | null, merge?: boolean) => AddResult;
  setLegs: (symbol: string, legs: LegIn[]) => void;
  updateLeg: (id: string, patch: Partial<Omit<BuilderLeg, "id">>) => void;
  removeLeg: (id: string) => void;
  clear: () => void;
  setWhatIf: (patch: Partial<WhatIfIn>) => void;
  resetWhatIf: () => void;
}

export const useStrategyStore = create<StrategyState>()(
  persist(
    (set, get) => ({
      symbol: "NIFTY",
      legs: [],
      whatIf: DEFAULT_WHAT_IF,
      setSymbol: (symbol) =>
        set((s) => (s.symbol === symbol ? s : { symbol, legs: [], whatIf: DEFAULT_WHAT_IF })),
      addLeg: (symbol, leg, maxLegs, merge = true) => {
        const sameSymbol = get().symbol === symbol;
        const legs = sameSymbol ? get().legs : [];
        // Same contract and side again: add lots instead of a duplicate row.
        const twin = merge && legs.find(
          (l) =>
            l.option_type === leg.option_type &&
            l.strike === leg.strike &&
            l.expiry === leg.expiry &&
            l.side === leg.side,
        );
        if (twin) {
          set({ symbol, legs: legs.map((l) => (l === twin ? { ...l, lots: l.lots + leg.lots } : l)) });
          return "added";
        }
        if (maxLegs !== null && legs.length >= maxLegs) return "limit";
        set({ symbol, legs: [...legs, { ...leg, id: newId() }], ...(sameSymbol ? {} : { whatIf: DEFAULT_WHAT_IF }) });
        return "added";
      },
      setLegs: (symbol, legs) =>
        set({
          symbol,
          legs: legs.map((l) => ({
            id: newId(),
            option_type: l.option_type,
            strike: l.strike,
            expiry: l.expiry,
            side: l.side,
            lots: l.lots,
            entry_price: l.entry_price ?? null,
          })),
        }),
      updateLeg: (id, patch) => set((s) => ({ legs: s.legs.map((l) => (l.id === id ? { ...l, ...patch } : l)) })),
      removeLeg: (id) => set((s) => ({ legs: s.legs.filter((l) => l.id !== id) })),
      clear: () => set({ legs: [], whatIf: DEFAULT_WHAT_IF }),
      setWhatIf: (patch) => set((s) => ({ whatIf: { ...s.whatIf, ...patch } })),
      resetWhatIf: () => set({ whatIf: DEFAULT_WHAT_IF }),
    }),
    {
      name: "niftylens.strategy",
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({ symbol: s.symbol, legs: s.legs }),
    },
  ),
);
