import { beforeEach, describe, expect, it } from "vitest";
import { useStrategyStore } from "@/store/strategy";

const leg = { option_type: "CE" as const, strike: 26000, expiry: "2026-12-01", side: "BUY" as const, lots: 1, entry_price: 50 };

describe("strategy store", () => {
  beforeEach(() => useStrategyStore.setState({ symbol: "NIFTY", legs: [] }));

  it("enforces the plan's leg limit", () => {
    const { addLeg } = useStrategyStore.getState();
    expect(addLeg("NIFTY", leg, 2)).toBe("added");
    expect(addLeg("NIFTY", { ...leg, strike: 26100 }, 2)).toBe("added");
    expect(addLeg("NIFTY", { ...leg, strike: 26200 }, 2)).toBe("limit");
    expect(useStrategyStore.getState().legs).toHaveLength(2);
    expect(addLeg("NIFTY", { ...leg, strike: 26200 }, null)).toBe("added");
  });

  it("merges the same contract and side into one row unless told not to", () => {
    const { addLeg } = useStrategyStore.getState();
    addLeg("NIFTY", leg, 2);
    addLeg("NIFTY", leg, 2);
    expect(useStrategyStore.getState().legs).toEqual([expect.objectContaining({ lots: 2 })]);
    addLeg("NIFTY", leg, null, false);
    expect(useStrategyStore.getState().legs).toHaveLength(2);
  });

  it("starts over when a leg comes from another underlying", () => {
    const { addLeg } = useStrategyStore.getState();
    addLeg("NIFTY", leg, null);
    addLeg("BANKNIFTY", { ...leg, strike: 58000 }, null);
    const s = useStrategyStore.getState();
    expect(s.symbol).toBe("BANKNIFTY");
    expect(s.legs.map((l) => l.strike)).toEqual([58000]);
  });
});
