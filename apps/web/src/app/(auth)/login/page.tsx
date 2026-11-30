import Link from "next/link";
import type { Metadata } from "next";
import { AuthCard, Notice } from "@/components/auth/ui";
import { LoginForm } from "@/components/auth/forms";
import { OAuthButtons } from "@/components/auth/OAuthButtons";
import { enabledOAuthProviders } from "@/lib/oauth";

export const metadata: Metadata = { title: "Sign in · NiftyLens" };

const ERRORS: Record<string, string> = {
  OAuthAccountNotLinked: "That email already has an account. Sign in with your password, then link this provider from Account.",
  AccessDenied: "Access was denied.",
  Configuration: "Sign-in is misconfigured on the server.",
  EmailRequired: "That provider didn't share an email address, which NiftyLens needs. Allow email access for the app, or sign up with email instead.",
};

export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const callbackUrl = sp.callbackUrl?.startsWith("/") ? sp.callbackUrl : "/dashboard";
  return (
    <AuthCard
      title="Sign in"
      subtitle="Welcome back to the terminal."
      footer={<>New here? <Link href={`/signup?callbackUrl=${encodeURIComponent(callbackUrl)}`} className="text-accent hover:underline">Create an account</Link></>}
    >
      <div className="space-y-4">
        {sp.verified && <Notice kind="ok">Email verified. You can sign in now.</Notice>}
        {sp.reset && <Notice kind="ok">Password updated. Sign in with your new password.</Notice>}
        {sp.error && <Notice kind="error">{ERRORS[sp.error] ?? "Sign-in failed. Please try again."}</Notice>}
        <div>
          <OAuthButtons providers={enabledOAuthProviders()} callbackUrl={callbackUrl} />
          <LoginForm callbackUrl={callbackUrl} />
        </div>
      </div>
    </AuthCard>
  );
}
