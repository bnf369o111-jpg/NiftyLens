import type { Metadata } from "next";
import Link from "next/link";
import { auth } from "@/auth";
import { Providers } from "@/components/providers";
import { UserMenu } from "@/components/UserMenu";
import { BrokerHubButton } from "@/components/brokers/BrokerHubModal";
import "./globals.css";

export const metadata: Metadata = {
  title: "NiftyLens",
  description: "Indian options analytics: option chain, strategy builder, OI and volatility.",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const session = await auth();
  return (
    <html lang="en-IN">
      <body className="min-h-screen font-sans antialiased">
        <Providers session={session}>
          <header className="flex h-12 items-center gap-4 overflow-hidden border-b border-line bg-panel px-4 sm:gap-6">
            <Link href="/" className="shrink-0 font-semibold tracking-tight">
              Nifty<span className="text-accent">Lens</span>
            </Link>
            <nav className="flex min-w-0 gap-4 overflow-x-auto whitespace-nowrap text-sm text-muted">
              <Link href="/chain" className="hover:text-fg">Option Chain</Link>
              <Link href="/strategy" className="hover:text-fg">Strategy Builder</Link>
              <Link href="/visualizer" className="hover:text-fg">Greeks Visualizer</Link>
              <Link href="/montecarlo" className="hover:text-fg">Monte Carlo Lab</Link>
              <Link href="/pricing" className="hover:text-fg">Pricing</Link>
            </nav>
            <div className="ml-auto flex shrink-0 items-center gap-3">
              <BrokerHubButton />
              <UserMenu />
            </div>
          </header>
          <main>{children}</main>
        </Providers>
      </body>
    </html>
  );
}
