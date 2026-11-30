import Link from "next/link";
import type { Metadata } from "next";
import { auth } from "@/auth";
import { PLANS, discountPercent, effectiveMonthlyRupees, formatINR, type PlanDefinition } from "@/lib/plans";
import { CheckoutButton } from "@/components/billing/CheckoutButton";
import { paymentMode } from "@/lib/billing/config";

export const metadata: Metadata = { title: "Pricing · NiftyLens" };

const COMPARISON: [string, string, string][] = [
  ["Option Chain", "ATM ± 5 strikes", "All strikes + Greeks"],
  ["Strategy Builder legs", "Up to 2", "Unlimited"],
  ["What-If sliders (Spot / Date / IV)", "—", "✓"],
  ["Intraday PCR & OI analytics", "—", "✓"],
  ["IV Skew, IV Rank, IV Percentile", "—", "✓"],
  ["Draft Portfolios", "1", "Unlimited"],
];

export default async function PricingPage() {
  const session = await auth();
  const tier = session?.user?.tier ?? null;
  const mock = paymentMode() === "mock";

  return (
    <main className="mx-auto max-w-6xl px-4 py-12 sm:py-16">
      <header className="mx-auto max-w-2xl text-center">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-up">Launch pricing · 50% off</p>
        <h1 className="mt-3 text-3xl font-bold tracking-tight text-fg sm:text-4xl">Trade with the full picture</h1>
        <p className="mt-3 text-muted">Option chain, payoff simulation, OI and volatility analytics for NIFTY, BANKNIFTY, FINNIFTY, MIDCPNIFTY, SENSEX and F&amp;O stocks.</p>
      </header>

      <div className="mt-10 grid gap-5 lg:grid-cols-3">
        <PlanCard plan={PLANS.FREE} current={tier === "FREE"} signedIn={!!session}>
          {session ? (
            <span className="block rounded-md border border-line py-2 text-center text-sm text-muted">{tier === "FREE" ? "Your current plan" : "Included"}</span>
          ) : (
            <Link href="/signup" className="block rounded-md border border-line py-2 text-center text-sm font-semibold text-fg hover:bg-panel-2">Start free</Link>
          )}
        </PlanCard>
        <PlanCard plan={PLANS.PRO_MONTHLY} current={tier === "PRO_MONTHLY"} signedIn={!!session}>
          <PlanCta plan="PRO_MONTHLY" tier={tier} signedIn={!!session} />
        </PlanCard>
        <PlanCard plan={PLANS.PRO_ANNUAL} current={tier === "PRO_ANNUAL"} highlight signedIn={!!session}>
          <PlanCta plan="PRO_ANNUAL" tier={tier} signedIn={!!session} />
        </PlanCard>
      </div>

      <p className="mt-6 text-center text-xs text-fg0">
        Prices include 18% GST. Pay with UPI Autopay, credit or debit card. Cancel anytime from your account; Pro stays active until the end of the paid period.
        {mock && <span className="ml-1 rounded bg-amber-400/15 px-1.5 py-0.5 font-semibold text-amber-300">Mock payment mode is on</span>}
      </p>

      <section className="mx-auto mt-14 max-w-3xl">
        <h2 className="text-lg font-semibold text-fg">Compare plans</h2>
        <div className="mt-4 overflow-x-auto rounded-xl border border-line">
          <table className="w-full min-w-[480px] text-sm">
            <thead className="bg-panel text-left text-xs uppercase tracking-wide text-muted">
              <tr><th className="px-4 py-3 font-medium">Feature</th><th className="px-4 py-3 font-medium">Free</th><th className="px-4 py-3 font-medium text-accent">Pro</th></tr>
            </thead>
            <tbody className="divide-y divide-line">
              {COMPARISON.map(([f, free, pro]) => (
                <tr key={f}><td className="px-4 py-2.5 text-fg">{f}</td><td className="px-4 py-2.5 text-muted">{free}</td><td className="px-4 py-2.5 text-fg">{pro}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-6 text-xs text-fg0">NiftyLens is an analytics and simulation tool. It does not place orders or give investment advice.</p>
      </section>
    </main>
  );
}

function PlanCard({ plan, current, highlight, children }: { plan: PlanDefinition; current: boolean; highlight?: boolean; signedIn: boolean; children: React.ReactNode }) {
  const off = discountPercent(plan);
  return (
    <section
      aria-labelledby={`plan-${plan.id}`}
      className={`relative flex flex-col rounded-2xl border p-6 ${highlight ? "border-accent/70 bg-gradient-to-b from-accent/10 to-panel shadow-[0_0_40px_-12px] shadow-accent/40" : "border-line bg-panel/60"}`}
    >
      {plan.badges.includes("Best Value") && (
        <span className="absolute -top-3 left-1/2 -translate-x-1/2 rounded-full bg-amber-400 px-3 py-1 text-[11px] font-bold uppercase tracking-wide text-zinc-950">Best Value</span>
      )}
      <div className="flex items-center justify-between gap-2">
        <h2 id={`plan-${plan.id}`} className="text-base font-semibold text-fg">{plan.name}</h2>
        {off ? <span className="rounded bg-up/15 px-2 py-0.5 text-[11px] font-bold text-up">{off}% OFF</span> : null}
      </div>
      <p className="mt-1 text-sm text-muted">{plan.tagline}</p>
      <div className="mt-5 flex items-baseline gap-2">
        <span className="text-4xl font-bold tracking-tight text-fg">{formatINR(plan.amountPaise)}</span>
        {plan.originalAmountPaise && <span className="text-lg text-fg0 line-through decoration-down/70">{formatINR(plan.originalAmountPaise)}</span>}
      </div>
      <p className="text-sm text-muted">/ {plan.periodLabel}</p>
      {plan.periodMonths > 1 && (
        <p className="mt-1 text-sm font-medium text-accent">Just ₹{effectiveMonthlyRupees(plan).toFixed(2)}/month, billed {formatINR(plan.amountPaise)} yearly</p>
      )}
      <ul className="mt-6 flex-1 space-y-2 text-sm text-fg/85">
        {plan.features.map((f) => (
          <li key={f} className="flex gap-2"><span className="text-up">✓</span>{f}</li>
        ))}
      </ul>
      <div className="mt-6">{current && plan.id !== "FREE" ? <span className="block rounded-md border border-accent py-2 text-center text-sm text-accent">Your current plan</span> : children}</div>
    </section>
  );
}

function PlanCta({ plan, tier, signedIn }: { plan: "PRO_MONTHLY" | "PRO_ANNUAL"; tier: string | null; signedIn: boolean }) {
  if (!signedIn) {
    return <Link href={`/signup?callbackUrl=/pricing`} className="block rounded-md bg-accent py-2 text-center text-sm font-semibold text-white hover:opacity-90">Get {PLANS[plan].name}</Link>;
  }
  if (tier === "ADMIN") return <span className="block rounded-md border border-line py-2 text-center text-sm text-muted">Admin has full access</span>;
  if (tier === "PRO_ANNUAL" && plan === "PRO_MONTHLY") return <span className="block rounded-md border border-line py-2 text-center text-sm text-muted">Included in your Annual plan</span>;
  const label = tier === "PRO_MONTHLY" && plan === "PRO_ANNUAL" ? "Upgrade to Annual" : undefined;
  return <CheckoutButton plan={plan} label={label} className="w-full" />;
}
