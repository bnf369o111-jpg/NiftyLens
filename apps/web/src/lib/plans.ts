/**
 * Single source of truth for plans, prices and feature entitlements.
 * Amounts are in paise (₹1 = 100 paise) and are GST-inclusive.
 * The FastAPI mirror of the entitlement table lives in apps/api/app/core/entitlements.py.
 */

export type Tier = "FREE" | "PRO_MONTHLY" | "PRO_ANNUAL" | "ADMIN";
export type PaidPlan = "PRO_MONTHLY" | "PRO_ANNUAL";

export interface PlanDefinition {
  id: "FREE" | PaidPlan;
  name: string;
  tagline: string;
  amountPaise: number;
  originalAmountPaise: number | null;
  /** Billing period in months; 0 for free. */
  periodMonths: number;
  periodLabel: string;
  badges: string[];
  features: string[];
}

export const PLANS: Record<"FREE" | PaidPlan, PlanDefinition> = {
  FREE: {
    id: "FREE",
    name: "Free",
    tagline: "Get a feel for the terminal",
    amountPaise: 0,
    originalAmountPaise: null,
    periodMonths: 0,
    periodLabel: "forever",
    badges: [],
    features: [
      "Option Chain (ATM ± 5 strikes)",
      "Strategy Builder up to 2 legs",
      "Expiry payoff chart",
      "1 saved Draft Portfolio",
    ],
  },
  PRO_MONTHLY: {
    id: "PRO_MONTHLY",
    name: "Pro Monthly",
    tagline: "Full terminal, billed monthly",
    amountPaise: 9_900,
    originalAmountPaise: 19_900,
    periodMonths: 1,
    periodLabel: "month",
    badges: ["50% OFF"],
    features: [
      "Full Option Chain: all strikes + Greeks",
      "Unlimited Strategy Builder legs",
      "What-If sliders: Spot, Date, IV",
      "Intraday PCR & OI analytics",
      "IV Skew, IV Rank & IV Percentile",
      "Unlimited Draft Portfolios",
    ],
  },
  PRO_ANNUAL: {
    id: "PRO_ANNUAL",
    name: "Pro Annual",
    tagline: "Everything in Pro, 12 months",
    amountPaise: 49_900,
    originalAmountPaise: 100_000,
    periodMonths: 12,
    periodLabel: "12 months",
    badges: ["50% OFF", "Best Value"],
    features: [
      "Everything in Pro Monthly",
      "Locked-in price for 12 months",
      "Priority access to new modules",
    ],
  },
};

export const PAID_PLANS: PaidPlan[] = ["PRO_MONTHLY", "PRO_ANNUAL"];

export function isPaidPlan(value: unknown): value is PaidPlan {
  return value === "PRO_MONTHLY" || value === "PRO_ANNUAL";
}

/** Effective monthly price in rupees, e.g. 499/12 = 41.58. */
export function effectiveMonthlyRupees(plan: PlanDefinition): number {
  if (plan.periodMonths === 0) return 0;
  return Math.round((plan.amountPaise / plan.periodMonths)) / 100;
}

export function discountPercent(plan: PlanDefinition): number | null {
  if (!plan.originalAmountPaise) return null;
  return Math.round((1 - plan.amountPaise / plan.originalAmountPaise) * 100);
}

const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2, minimumFractionDigits: 0 });
const inr2 = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function formatINR(paise: number, opts: { decimals?: boolean } = {}): string {
  return (opts.decimals ? inr2 : inr).format(paise / 100);
}

// ---------------------------------------------------------------------------
// Entitlements
// ---------------------------------------------------------------------------

export type Feature =
  | "fullOptionChain"
  | "unlimitedLegs"
  | "whatIfSliders"
  | "oiAnalytics"
  | "volatilityAnalytics"
  | "unlimitedPortfolios";

export interface Limits {
  /** Strikes shown on each side of ATM; null = all. */
  chainStrikesEachSide: number | null;
  maxStrategyLegs: number | null;
  maxDraftPortfolios: number | null;
}

export const FREE_LIMITS: Limits = { chainStrikesEachSide: 5, maxStrategyLegs: 2, maxDraftPortfolios: 1 };
export const PRO_LIMITS: Limits = { chainStrikesEachSide: null, maxStrategyLegs: null, maxDraftPortfolios: null };

export function isPro(tier: Tier | null | undefined): boolean {
  return tier === "PRO_MONTHLY" || tier === "PRO_ANNUAL" || tier === "ADMIN";
}

export function hasFeature(tier: Tier | null | undefined, _feature: Feature): boolean {
  // Every gated feature is currently Pro-only; kept per-feature so plans can diverge later.
  return isPro(tier);
}

export function limitsFor(tier: Tier | null | undefined): Limits {
  return isPro(tier) ? PRO_LIMITS : FREE_LIMITS;
}

export const FEATURE_LABELS: Record<Feature, string> = {
  fullOptionChain: "Full Option Chain with Greeks",
  unlimitedLegs: "Unlimited strategy legs",
  whatIfSliders: "What-If simulator",
  oiAnalytics: "OI & PCR analytics",
  volatilityAnalytics: "IV Skew, IVR & IVP",
  unlimitedPortfolios: "Unlimited Draft Portfolios",
};
