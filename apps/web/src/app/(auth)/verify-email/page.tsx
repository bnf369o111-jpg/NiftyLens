import Link from "next/link";
import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { AuthCard, Notice } from "@/components/auth/ui";
import { ResendForm } from "@/components/auth/forms";
import { verifyEmailToken } from "@/lib/verification";

export const metadata: Metadata = { title: "Verify email · NiftyLens" };

export default async function VerifyEmailPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { token, email } = await searchParams;
  if (token && email) {
    const result = await verifyEmailToken(email, token);
    if (result === "verified") redirect("/login?verified=1");
    return (
      <AuthCard title="Link didn't work" subtitle={result === "expired" ? "That verification link has expired." : "That verification link is invalid or was already used."}>
        <ResendForm email={email} />
      </AuthCard>
    );
  }
  return (
    <AuthCard title="Check your email" subtitle="We sent you a link to verify your address." footer={<Link href="/login" className="text-accent hover:underline">Back to sign in</Link>}>
      <div className="space-y-4">
        <Notice kind="ok">Didn&apos;t get it? Check spam, or request a new link.</Notice>
        <ResendForm email={email} />
      </div>
    </AuthCard>
  );
}
