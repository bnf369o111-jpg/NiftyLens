import type { DefaultSession } from "next-auth";
import type { Tier } from "@/lib/plans";

declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      tier: Tier;
      /** Email ownership confirmed (link clicked or OAuth provider). */
      verified: boolean;
      /** Unix seconds when paid access lapses, if on a paid plan. */
      tierExp: number | null;
    } & DefaultSession["user"];
  }
}
