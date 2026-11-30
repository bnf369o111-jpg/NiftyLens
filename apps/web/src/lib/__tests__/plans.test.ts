import { describe, expect, it } from "vitest";
import { PLANS, discountPercent, effectiveMonthlyRupees, formatINR, hasFeature, isPro, limitsFor } from "@/lib/plans";

describe("plans", () => {
  it("has the agreed prices", () => {
    expect(PLANS.PRO_MONTHLY.amountPaise).toBe(9_900);
    expect(PLANS.PRO_MONTHLY.originalAmountPaise).toBe(19_900);
    expect(PLANS.PRO_ANNUAL.amountPaise).toBe(49_900);
    expect(PLANS.PRO_ANNUAL.originalAmountPaise).toBe(100_000);
    expect(PLANS.PRO_ANNUAL.badges).toEqual(["50% OFF", "Best Value"]);
  });

  it("computes the annual effective monthly rate", () => {
    expect(effectiveMonthlyRupees(PLANS.PRO_ANNUAL)).toBe(41.58);
    expect(effectiveMonthlyRupees(PLANS.PRO_MONTHLY)).toBe(99);
  });

  it("shows 50% off (rounded) for both paid plans", () => {
    expect(discountPercent(PLANS.PRO_MONTHLY)).toBe(50);
    expect(discountPercent(PLANS.PRO_ANNUAL)).toBe(50);
    expect(discountPercent(PLANS.FREE)).toBeNull();
  });

  it("formats rupees with Indian grouping", () => {
    expect(formatINR(100_000)).toBe("₹1,000");
    expect(formatINR(1_00_00_000)).toBe("₹1,00,000");
    expect(formatINR(8_390, { decimals: true })).toBe("₹83.90");
  });

  it("gates features by tier", () => {
    expect(isPro("FREE")).toBe(false);
    expect(isPro(undefined)).toBe(false);
    for (const t of ["PRO_MONTHLY", "PRO_ANNUAL", "ADMIN"] as const) {
      expect(isPro(t)).toBe(true);
      expect(hasFeature(t, "whatIfSliders")).toBe(true);
    }
    expect(hasFeature("FREE", "oiAnalytics")).toBe(false);
    expect(limitsFor("FREE")).toEqual({ chainStrikesEachSide: 5, maxStrategyLegs: 2, maxDraftPortfolios: 1 });
    expect(limitsFor("PRO_ANNUAL").maxStrategyLegs).toBeNull();
  });
});
