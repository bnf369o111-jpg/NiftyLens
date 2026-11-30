"use client";

import { useSession } from "next-auth/react";
import { hasFeature, isPro, limitsFor, type Feature, type Tier } from "@/lib/plans";

export function useTier() {
  const { data, status } = useSession();
  const tier: Tier = data?.user?.tier ?? "FREE";
  return {
    tier,
    status,
    signedIn: status === "authenticated",
    isPro: isPro(tier),
    limits: limitsFor(tier),
    can: (f: Feature) => hasFeature(tier, f),
  };
}
