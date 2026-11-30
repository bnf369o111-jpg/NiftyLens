import Link from "next/link";
import type { Metadata } from "next";
import { AuthCard, Notice } from "@/components/auth/ui";
import { ResetPasswordForm } from "@/components/auth/forms";

export const metadata: Metadata = { title: "Choose a new password · NiftyLens" };

export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { token } = await searchParams;
  return (
    <AuthCard title="Choose a new password" footer={<Link href="/forgot-password" className="text-accent hover:underline">Request a new link</Link>}>
      {token ? <ResetPasswordForm token={token} /> : <Notice kind="error">This reset link is missing its token.</Notice>}
    </AuthCard>
  );
}
