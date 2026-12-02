"use client";

import { SessionProvider } from "next-auth/react";
import type { Session } from "next-auth";
import { UpgradeModal } from "@/components/gating/UpgradeModal";
import { BrokerHubModal } from "@/components/brokers/BrokerHubModal";

/** Session is re-fetched every 5 minutes and on focus, which also refreshes tier claims in the cookie. */
export function Providers({ session, children }: { session: Session | null; children: React.ReactNode }) {
  return (
    <SessionProvider session={session} refetchInterval={300} refetchOnWindowFocus>
      {children}
      <UpgradeModal />
      <BrokerHubModal />
    </SessionProvider>
  );
}
