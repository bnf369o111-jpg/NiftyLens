import Link from "next/link";
import type { Metadata } from "next";
import { auth } from "@/auth";
import { FEATURE_LABELS, hasFeature, limitsFor, type Feature } from "@/lib/plans";
import { BackendCheck } from "@/components/BackendCheck";
import { LockedModuleButton } from "@/components/gating/LockedModuleButton";

export const metadata: Metadata = { title: "Dashboard · NiftyLens" };

const MODULES: { title: string; desc: string; href: string | null; feature?: Feature }[] = [
  { title: "Option Chain", desc: "CE / strike / PE with OI, IV and Greeks", href: "/chain" },
  { title: "Strategy Builder", desc: "Multi-leg payoff, breakevens, POP", href: "/strategy" },
  { title: "What-If Simulator", desc: "Spot, date and IV sliders", href: "/strategy", feature: "whatIfSliders" },
  { title: "Greeks Visualizer", desc: "Offline BSM sandbox: payoff, Greeks, P&L matrix", href: "/visualizer" },
  { title: "Monte Carlo Lab", desc: "Risk of ruin, drawdowns and Kelly sizing for your strategy", href: "/montecarlo" },
  { title: "OI & Sentiment", desc: "OI buildup, intraday PCR, max pain", href: null, feature: "oiAnalytics" },
  { title: "Volatility", desc: "IV smile / skew, IV Rank, IV Percentile", href: null, feature: "volatilityAnalytics" },
  { title: "Draft Portfolios", desc: "Paper-trade strategies with live MTM", href: null },
];

export default async function DashboardPage() {
  const session = await auth();
  const tier = session?.user?.tier ?? "FREE";
  const limits = limitsFor(tier);

  return (
    <div className="mx-auto max-w-5xl space-y-6 px-4 py-8">
      <div>
        <h1 className="text-2xl font-semibold text-fg">Hi{session?.user?.name ? `, ${session.user.name.split(" ")[0]}` : ""}</h1>
        <p className="text-sm text-muted">
          {hasFeature(tier, "oiAnalytics")
            ? "You have full Pro access."
            : `Free plan: ATM ± ${limits.chainStrikesEachSide} strikes, ${limits.maxStrategyLegs}-leg strategies, ${limits.maxDraftPortfolios} draft portfolio.`}
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {MODULES.map((m) => {
          const locked = m.feature ? !hasFeature(tier, m.feature) : false;
          const body = (
            <>
              <div className="flex items-center justify-between">
                <h2 className="font-semibold text-fg">{m.title}</h2>
                {locked ? (
                  <span className="rounded bg-amber-400/15 px-1.5 py-0.5 text-[10px] font-bold uppercase text-amber-300">Pro</span>
                ) : !m.href ? (
                  <span className="text-[10px] uppercase tracking-wide text-muted">Coming soon</span>
                ) : null}
              </div>
              <p className="mt-1 text-sm text-muted">{m.desc}</p>
            </>
          );
          const cls = "block rounded-xl border border-line bg-panel p-4 text-left transition";
          if (locked) return <LockedModuleButton key={m.title} feature={m.feature!} className={`${cls} hover:border-amber-400/50`} label={FEATURE_LABELS[m.feature!]}>{body}</LockedModuleButton>;
          if (m.href) return <Link key={m.title} href={m.href} className={`${cls} hover:border-accent`}>{body}</Link>;
          return <div key={m.title} className={`${cls} opacity-70`}>{body}</div>;
        })}
      </div>

      <BackendCheck />
    </div>
  );
}
