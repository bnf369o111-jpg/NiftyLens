import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";

export const metadata: Metadata = {
  title: "NiftyLens",
  description: "Indian options analytics: option chain, strategy builder, OI and volatility.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-IN">
      <body className="min-h-screen font-sans antialiased">
        <header className="flex h-12 items-center gap-6 border-b border-line bg-panel px-4">
          <Link href="/" className="font-semibold tracking-tight">
            Nifty<span className="text-accent">Lens</span>
          </Link>
          <nav className="flex gap-4 text-sm text-muted">
            <Link href="/chain" className="hover:text-fg">Option Chain</Link>
          </nav>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
