import type { Tier } from "@/lib/plans";

/** NiftyLens claims carried in the session JWT (alongside sub, email, name, picture). */
export interface AppClaims {
  sub?: string;
  tier?: Tier;
  emailVerified?: boolean;
  /** Unix seconds when paid access lapses; null when not on a paid plan. */
  tierExp?: number | null;
  /** Unix seconds when the claims were last re-read from the database. */
  refreshedAt?: number;
}
