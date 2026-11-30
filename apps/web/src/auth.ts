import NextAuth, { CredentialsSignin } from "next-auth";
import type { Provider } from "next-auth/providers";
import Credentials from "next-auth/providers/credentials";
import Google from "next-auth/providers/google";
import GitHub from "next-auth/providers/github";
import Apple from "next-auth/providers/apple";
import Twitter from "next-auth/providers/twitter";
import { PrismaAdapter } from "@auth/prisma-adapter";
import { z } from "zod";
import { authConfig } from "./auth.config";
import { prisma } from "@/lib/db";
import { verifyPassword } from "@/lib/password";
import { recomputeUserTier } from "@/lib/billing/service";
import type { AppClaims } from "@/lib/claims";
import { allow } from "@/lib/rate-limit";

class EmailNotVerified extends CredentialsSignin {
  code = "email_not_verified";
}
class InvalidCredentials extends CredentialsSignin {
  code = "invalid_credentials";
}
class TooManyAttempts extends CredentialsSignin {
  code = "rate_limited";
}

const credentialsSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1).max(200),
});

/** OAuth providers are enabled only when their credentials are present in the environment. */
function oauthProviders(): Provider[] {
  const list: Provider[] = [];
  // Google verifies email ownership, so linking a Google login to an existing email account is safe.
  if (process.env.AUTH_GOOGLE_ID && process.env.AUTH_GOOGLE_SECRET) list.push(Google({ allowDangerousEmailAccountLinking: true }));
  if (process.env.AUTH_GITHUB_ID && process.env.AUTH_GITHUB_SECRET) list.push(GitHub);
  if (process.env.AUTH_APPLE_ID && process.env.AUTH_APPLE_SECRET) list.push(Apple);
  if (process.env.AUTH_TWITTER_ID && process.env.AUTH_TWITTER_SECRET) list.push(Twitter);
  return list;
}

/** Claims in the session JWT are re-read from the database at most this often (seconds). */
const CLAIM_REFRESH_SECONDS = 60;

export const { handlers, auth, signIn, signOut, unstable_update } = NextAuth({
  ...authConfig,
  adapter: PrismaAdapter(prisma),
  providers: [
    Credentials({
      credentials: { email: { label: "Email", type: "email" }, password: { label: "Password", type: "password" } },
      async authorize(raw) {
        const parsed = credentialsSchema.safeParse(raw);
        if (!parsed.success) throw new InvalidCredentials();
        if (!allow(`login:${parsed.data.email}`, 10, 15 * 60 * 1000)) throw new TooManyAttempts();
        const user = await prisma.user.findUnique({ where: { email: parsed.data.email } });
        // Same error for unknown email and wrong password to avoid account enumeration.
        if (!user?.passwordHash || !(await verifyPassword(parsed.data.password, user.passwordHash))) throw new InvalidCredentials();
        if (!user.emailVerified) throw new EmailNotVerified();
        return { id: user.id, email: user.email, name: user.name, image: user.image };
      },
    }),
    ...oauthProviders(),
  ],
  callbacks: {
    ...authConfig.callbacks,
    // Every account must have an email. Providers that don't share one (e.g. X without email
    // permission, or a GitHub user with no verified public email) are refused with a clear message.
    signIn({ user, account }) {
      if (account?.type === "oidc" || account?.type === "oauth") {
        if (!user.email) return "/login?error=EmailRequired";
      }
      return true;
    },
    async jwt({ token: jwtToken, user, trigger }) {
      const token = jwtToken as typeof jwtToken & AppClaims;
      if (user?.id) token.sub = user.id;
      const now = Math.floor(Date.now() / 1000);
      const stale = !token.refreshedAt || now - token.refreshedAt > CLAIM_REFRESH_SECONDS;
      if (!token.sub || !(user || trigger === "update" || stale)) return token;

      const dbUser = await prisma.user.findUnique({ where: { id: token.sub } });
      if (!dbUser) return null; // user deleted: end the session

      let tier = dbUser.tier;
      if ((tier === "PRO_MONTHLY" || tier === "PRO_ANNUAL") && (!dbUser.tierExpiresAt || dbUser.tierExpiresAt.getTime() < Date.now())) {
        tier = await recomputeUserTier(dbUser.id);
      }
      token.email = dbUser.email;
      token.name = dbUser.name;
      token.picture = dbUser.image;
      token.tier = tier;
      token.emailVerified = !!dbUser.emailVerified;
      token.tierExp = tier === "PRO_MONTHLY" || tier === "PRO_ANNUAL" ? Math.floor((dbUser.tierExpiresAt?.getTime() ?? 0) / 1000) : null;
      token.refreshedAt = now;
      return token;
    },
  },
  events: {
    // OAuth providers have verified the address; mark it so the user is never asked to verify.
    // If the account was an unverified email/password signup, drop that password: whoever set it never
    // proved they own the address (prevents pre-registration account takeover). They can reset it later.
    async linkAccount({ user }) {
      if (!user.id) return;
      await prisma.user.updateMany({
        where: { id: user.id, emailVerified: null },
        data: { emailVerified: new Date(), passwordHash: null },
      });
    },
  },
});
