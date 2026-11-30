import Link from "next/link";

export default function Home() {
  return (
    <section className="mx-auto max-w-3xl px-4 py-16">
      <h1 className="text-3xl font-semibold tracking-tight">Options analytics for Indian markets</h1>
      <p className="mt-3 text-muted">
        Option chains, multi-leg payoffs, OI and volatility analytics for NIFTY, BANKNIFTY,
        FINNIFTY, MIDCPNIFTY, SENSEX and top F&amp;O stocks. Analysis only, no order execution.
      </p>
      <Link
        href="/chain"
        className="mt-8 inline-block rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:opacity-90"
      >
        Open the option chain
      </Link>
    </section>
  );
}
