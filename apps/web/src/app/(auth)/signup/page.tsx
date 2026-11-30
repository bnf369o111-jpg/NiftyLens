import Link from "next/link";
import type { Metadata } from "next";
import { AuthCard } from "@/components/auth/ui";
import { SignupForm } from "@/components/auth/forms";
import { OAuthButtons } from "@/components/auth/OAuthButtons";
import { enabledOAuthProviders } from "@/lib/oauth";

export const metadata: Metadata = { title: "Create account · NiftyLens" };

export default async function SignupPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const callbackUrl = sp.callbackUrl?.startsWith("/") ? sp.callbackUrl : "/dashboard";
  return (
    <AuthCard
      title="Create your free account"
      subtitle="Option chain, strategy builder and payoff charts. Upgrade anytime."
      footer={<>Already have an account? <Link href={`/login?callbackUrl=${encodeURIComponent(callbackUrl)}`} className="text-accent hover:underline">Sign in</Link></>}
    >
      <OAuthButtons providers={enabledOAuthProviders()} callbackUrl={callbackUrl} />
      <SignupForm />
    </AuthCard>
  );
}
