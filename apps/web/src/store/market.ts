import { create } from "zustand";

interface MarketState {
  symbol: string;
  expiry: string | null;
  strikes: number;
  setSymbol: (symbol: string) => void;
  setExpiry: (expiry: string | null) => void;
  setStrikes: (strikes: number) => void;
}

export const useMarketStore = create<MarketState>((set) => ({
  symbol: "NIFTY",
  expiry: null,
  strikes: 15,
  setSymbol: (symbol) => set({ symbol, expiry: null }),
  setExpiry: (expiry) => set({ expiry }),
  setStrikes: (strikes) => set({ strikes }),
}));
