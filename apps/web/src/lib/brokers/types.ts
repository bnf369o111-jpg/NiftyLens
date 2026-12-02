/**
 * Read-only BYOK broker layer: normalized types and the BrokerReadAdapter interface.
 * Mirrors apps/api/app/brokers/models.py. The UI only ever sees these shapes, so it does not
 * know or care which broker (or the EOD fallback) is behind them.
 *
 * There are deliberately no order types or methods anywhere in this module.
 */
import type { OptionChain } from "@/lib/types";

export type BrokerId = "upstox" | "angelone" | "breeze" | "bhavcopy";
export type SessionState = "CONNECTED" | "EXPIRED" | "DISCONNECTED" | "ERROR" | "FALLBACK";
export type FeedKind = "LIVE" | "EOD" | "SIMULATED";

export interface SessionStatus {
  broker: BrokerId;
  state: SessionState;
  feed: FeedKind;
  connected_at: string | null;
  /** 23:59 IST on the day of login. */
  expires_at: string | null;
  latency_ms: number | null;
  account_hint: string | null;
  message: string | null;
  read_only: true;
  data_as_of: string | null;
}

export interface Tick {
  broker: BrokerId;
  instrument_key: string;
  ltp: number;
  ltt: string | null;
  close: number | null;
  volume: number | null;
  oi: number | null;
  received_at: string;
}

export interface Position {
  broker: BrokerId;
  instrument_key: string | null;
  trading_symbol: string;
  underlying: string | null;
  option_type: "CE" | "PE" | null;
  strike: number | null;
  expiry: string | null;
  product: string | null;
  /** Signed units: + long, - short. */
  quantity: number;
  avg_price: number;
  ltp: number | null;
  realised_pnl: number;
  unrealised_pnl: number;
}

export interface Trade {
  broker: BrokerId;
  trade_id: string;
  order_id: string | null;
  instrument_key: string | null;
  trading_symbol: string;
  underlying: string | null;
  option_type: "CE" | "PE" | null;
  strike: number | null;
  expiry: string | null;
  side: "BUY" | "SELL";
  quantity: number;
  price: number;
  traded_at: string | null;
  exchange: string | null;
}

export interface BrokerField {
  name: string;
  label: string;
  secret: boolean;
  hint: string | null;
}

export interface BrokerInfo {
  id: BrokerId;
  name: string;
  available: boolean;
  auth: "oauth" | "totp" | "none";
  fields: BrokerField[];
  feed: string;
  read_scopes: string[];
  docs_url: string | null;
  note: string | null;
}

export interface UpstoxCredentials {
  broker: "upstox";
  api_key: string;
  api_secret: string;
  redirect_uri: string;
  auth_code: string;
}

export interface AngelOneCredentials {
  broker: "angelone";
  api_key: string;
  client_code: string;
  pin: string;
  totp: string;
}

export type BrokerCredentials = UpstoxCredentials | AngelOneCredentials;

/** EOD fallback mode: user-editable BSM inputs (percent units). */
export interface EodInputs {
  r?: number;
  q?: number;
  iv?: number;
  spot?: number;
}

export type Unsubscribe = () => void;

/** The one interface the frontend uses for broker data. Read-only by construction. */
export interface BrokerReadAdapter {
  /** Log in with the user's own keys; returns the ephemeral session and its latency. */
  connect(credentials: BrokerCredentials): Promise<SessionStatus>;
  status(): Promise<SessionStatus>;
  getOptionChain(symbol: string, expiry?: string | null, strikes?: number | null, eod?: EodInputs): Promise<OptionChain>;
  /** Unified live LTP stream. Returns a function that closes the subscription. */
  subscribeTicks(instrumentKeys: string[], onTick: (tick: Tick) => void, onStatus?: (s: SessionState) => void): Unsubscribe;
  getOpenPositions(): Promise<Position[]>;
  getTradebook(): Promise<Trade[]>;
  disconnect(): Promise<SessionStatus>;
}
