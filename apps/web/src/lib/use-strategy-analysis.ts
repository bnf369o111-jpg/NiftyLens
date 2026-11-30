"use client";

import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { ProRequiredError } from "@/lib/api-client";
import type { LegIn, StrategyAnalysis, WhatIfIn } from "@/lib/types";
import { isDefaultWhatIf, type BuilderLeg } from "@/store/strategy";

const DEBOUNCE_MS = 150;
const REFRESH_MS = 2000;

/**
 * Re-analyses the position whenever legs or What-If inputs change (debounced, previous request
 * aborted) and every couple of seconds so P&L follows the ticking market.
 * `enabled=false` skips the call entirely (e.g. a Free user with more legs than the plan allows,
 * where the API would answer 403 on every refresh).
 */
export function useStrategyAnalysis(symbol: string, legs: BuilderLeg[], whatIf: WhatIfIn, allowWhatIf: boolean, enabled: boolean) {
  const [data, setData] = useState<StrategyAnalysis | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const ctrl = useRef<AbortController | null>(null);

  const payload: LegIn[] = legs.map((l) => ({
    option_type: l.option_type,
    strike: l.strike,
    expiry: l.expiry,
    side: l.side,
    lots: l.lots,
    entry_price: l.entry_price,
  }));
  const wi = allowWhatIf && !isDefaultWhatIf(whatIf) ? whatIf : null;
  const key = JSON.stringify([symbol, payload, wi, enabled]);

  useEffect(() => {
    if (!enabled || payload.length === 0) return;
    let alive = true;
    const run = (quiet: boolean) => {
      ctrl.current?.abort();
      const c = new AbortController();
      ctrl.current = c;
      if (!quiet) setLoading(true);
      api
        .analyze(symbol, payload, wi, c.signal)
        .then((d) => {
          if (!alive) return;
          setData(d);
          setError(null);
        })
        .catch((e) => {
          if (!alive || c.signal.aborted) return;
          setError(e instanceof ProRequiredError ? "This needs NiftyLens Pro." : String(e.message ?? e));
        })
        .finally(() => alive && !quiet && setLoading(false));
    };
    const first = setTimeout(() => run(false), DEBOUNCE_MS);
    const tick = setInterval(() => run(true), REFRESH_MS);
    return () => {
      alive = false;
      clearTimeout(first);
      clearInterval(tick);
      ctrl.current?.abort();
    };
    // `key` captures every input; payload/wi are rebuilt each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const on = enabled && payload.length > 0;
  return { data: on ? data : null, error: on ? error : null, loading: on && loading };
}
