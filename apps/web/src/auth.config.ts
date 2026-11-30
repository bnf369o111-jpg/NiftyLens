import type { NextAuthConfig } from "next-auth";
import { decodeSessionJwt, encodeSessionJwt } from "@/lib/session-jwt";
import type { AppClaims } from "@/lib/claims";

export const SESSION_MAX_AGE = 30 * 24 * 3600;

/** Paths that require a signed-in user. */
const PROTECTED_PREFIXES = ["/account", "/dashboard"];

/**
 * Edge/proxy-safe part of the Auth.js config: no Prisma, no bcrypt. Used by proxy.ts (middleware)
 * and spread into the full config in auth.ts.
 */
export const authConfig = {
  trustHost: true,
  session: { strategy: "jwt", maxAge: SESSION_MAX_AGE },
  pages: { signIn: "/login", error: "/login", verifyRequest: "/verify-email" },
  providers: [],
  jwt: {
    maxAge: SESSION_MAX_AGE,
    encode: async ({ token, maxAge }) => encodeSessionJwt(token ?? {}, maxAge ?? SESSION_MAX_AGE),
    // Auth.js types decode() as returning JWT | null; our payload is a superset of it.
    decode: async ({ token }) => (await decodeSessionJwt(token)) as never,
  },
  callbacks: {
    authorized({ auth, request }) {
      const { pathname } = request.nextUrl;
      if (PROTECTED_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`))) return !!auth?.user;
      return true;
    },
    session({ session, token }) {
      const claims = token as AppClaims;
      if (claims.sub) session.user.id = claims.sub;
      session.user.tier = claims.tier ?? "FREE";
      session.user.verified = !!claims.emailVerified;
      session.user.tierExp = claims.tierExp ?? null;
      return session;
    },
  },
} satisfies NextAuthConfig;
