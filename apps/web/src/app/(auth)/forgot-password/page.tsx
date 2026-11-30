import Link from "next/link";
import type { Metadata } from "next";
import { AuthCard } from "@/components/auth/ui";
import { ForgotPasswordForm } from "@/components/auth/forms";

export const metadata: Metadata = { title: "Reset password · NiftyLens" };

export default function ForgotPasswordPage() {
  return (
    <AuthCard title="Reset your password" subtitle="We'll email you a link that's valid for 1 hour." footer={<Link href="/login" className="text-accent hover:underline">Back to sign in</Link>}>
      <ForgotPasswordForm />
    </AuthCard>
  );
}
