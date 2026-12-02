// Mirrors apps/api/app/market/models.py
export type Moneyness = "ITM" | "ATM" | "OTM";
export type MarketStatus = "PRE_OPEN" | "OPEN" | "CLOSED";

export interface Instrument {
  symbol: string;
  name: string;
  exchange: "NSE" | "BSE";
  kind: "INDEX" | "STOCK";
  lot_size: number;
  strike_step: number;
  has_weekly: boolean;
}

export interface OptionQuote {
  ltp: number;
  change: number;
  change_pct: number;
  bid: number;
  ask: number;
  volume: number;
  oi: number;
  oi_change: number;
  iv: number;
  /** Greeks are null when hidden by tier gating (Free plan). */
  delta: number | null;
  gamma: number | null;
  theta: number | null;
  vega: number | null;
  rho: number | null;
  moneyness: Moneyness;
  /** Broker instrument key ("NSE_FO|43885") for live ticks; absent on the simulator. */
  instrument_key?: string | null;
}

export interface ChainRow {
  strike: number;
  ce: OptionQuote;
  pe: OptionQuote;
}

export interface OptionChain {
  symbol: string;
  exchange: "NSE" | "BSE";
  expiry: string;
  expiries: string[];
  lot_size: number;
  strike_step: number;
  spot: number;
  spot_change: number;
  spot_change_pct: number;
  futures: number;
  vix: number;
  pcr: number;
  max_pain: number;
  atm_strike: number;
  days_to_expiry: number;
  risk_free_rate: number;
  market_status: MarketStatus;
  timestamp: string;
  total_strikes: number;
  rows: ChainRow[];
  /** What the API's tier gating did to this response. */
  access?: { tier: string; strikes_each_side_cap: number | null; greeks_hidden: boolean } | null;
}

// ---------------------------------------------------------------- strategy (apps/api/app/routers/strategy.py)
export type OptionType = "CE" | "PE";
export type Side = "BUY" | "SELL";

export interface StrategyTemplate {
  id: string;
  name: string;
  view: "bullish" | "bearish" | "neutral" | "volatile" | string;
  leg_count: number;
  needs_two_expiries: boolean;
}

export interface LegIn {
  option_type: OptionType;
  strike: number;
  expiry: string; // YYYY-MM-DD
  side: Side;
  lots: number;
  /** Per unit; null/omitted = current LTP. */
  entry_price?: number | null;
  /** Percent; omitted = market IV. */
  iv?: number | null;
}

export interface TemplateLegs {
  symbol: string;
  template: string;
  spot: number;
  lot_size: number;
  legs: LegIn[];
}

export interface WhatIfIn {
  spot_change_pct: number;
  days_forward: number | null;
  iv_shift: number;
}

export interface Greeks {
  delta: number;
  gamma: number;
  theta: number;
  vega: number;
  rho: number;
}

export interface LegOut extends Required<Omit<LegIn, "iv" | "entry_price">> {
  lot_size: number;
  quantity: number;
  entry_price: number;
  ltp: number;
  iv: number;
  days_to_expiry: number;
  theoretical_price: number;
  pnl: number;
  greeks: Greeks;
}

export interface StrategyAnalysis {
  symbol: string;
  spot: number;
  futures: number;
  lot_size: number;
  risk_free_rate: number;
  dividend_yield: number;
  expiry: string;
  days_to_expiry: number;
  pop_iv: number;
  target: { spot: number; datetime: string; days_forward: number; iv_shift: number };
  metrics: {
    max_profit: number | null;
    max_profit_unlimited: boolean;
    max_loss: number | null;
    max_loss_unlimited: boolean;
    extremes_exact: boolean;
    breakevens: number[];
    reward_to_risk: number | null;
    pop: number;
    net_premium: number;
    premium_type: "DEBIT" | "CREDIT";
    pnl_at_target: number;
  };
  net_greeks: Greeks;
  legs: LegOut[];
  payoff: { spots: number[]; expiry: number[]; target: number[] };
  access: { tier: string; max_legs: number | null; what_if: boolean };
}
