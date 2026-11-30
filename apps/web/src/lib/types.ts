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
