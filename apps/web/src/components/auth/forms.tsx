"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import {
  changePasswordAction,
  forgotPasswordAction,
  loginAction,
  registerAction,
  resendVerificationAction,
  resetPasswordAction,
  updateBillingDetailsAction,
} from "@/lib/auth-actions";
import { Field, Notice, SubmitButton } from "./ui";

export function LoginForm({ callbackUrl, initialEmail }: { callbackUrl?: string; initialEmail?: string }) {
  const [state, action, pending] = useActionState(loginAction, undefined);
  const [email, setEmail] = useState(initialEmail ?? "");
  return (
    <div className="space-y-4">
      <form action={action} className="space-y-4">
        <input type="hidden" name="callbackUrl" value={callbackUrl ?? "/dashboard"} />
        <Field label="Email" name="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        <Field
          label="Password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          hint={<Link href="/forgot-password" className="text-accent hover:underline">Forgot?</Link>}
        />
        {state?.error && state.error !== "email_not_verified" && <Notice kind="error">{state.error}</Notice>}
        <SubmitButton pending={pending}>Sign in</SubmitButton>
      </form>
      {state?.error === "email_not_verified" && <ResendVerification email={email} />}
    </div>
  );
}

function ResendVerification({ email }: { email: string }) {
  const [state, action, pending] = useActionState(resendVerificationAction, undefined);
  return (
    <form action={action} className="space-y-2 rounded-md border border-line bg-bg p-3 text-sm">
      <p className="text-fg">Please verify your email first. Check your inbox for the link.</p>
      <input type="hidden" name="email" value={email} />
      {state?.message ? <Notice kind="ok">{state.message}</Notice> : (
        <button type="submit" disabled={pending} className="text-accent hover:underline disabled:opacity-60">Resend verification email</button>
      )}
    </form>
  );
}

export function SignupForm() {
  const [state, action, pending] = useActionState(registerAction, undefined);
  if (state?.ok) return <Notice kind="ok">{state.message}</Notice>;
  return (
    <form action={action} className="space-y-4">
      <Field label="Name" name="name" autoComplete="name" required maxLength={80} />
      <Field label="Email" name="email" type="email" autoComplete="email" required />
      <Field label="Password" name="password" type="password" autoComplete="new-password" required minLength={8} hint={<span>8+ chars, letter and number</span>} />
      {state?.error && <Notice kind="error">{state.error}</Notice>}
      <SubmitButton pending={pending}>Create account</SubmitButton>
      <p className="text-xs text-muted">By signing up you agree that NiftyLens provides analytics only, not investment advice.</p>
    </form>
  );
}

export function ResendForm({ email }: { email?: string }) {
  const [state, action, pending] = useActionState(resendVerificationAction, undefined);
  return (
    <form action={action} className="space-y-3">
      <Field label="Email" name="email" type="email" required defaultValue={email} />
      {state?.error && <Notice kind="error">{state.error}</Notice>}
      {state?.message && <Notice kind="ok">{state.message}</Notice>}
      <SubmitButton pending={pending}>Send a new link</SubmitButton>
    </form>
  );
}

export function ForgotPasswordForm() {
  const [state, action, pending] = useActionState(forgotPasswordAction, undefined);
  if (state?.ok) return <Notice kind="ok">{state.message}</Notice>;
  return (
    <form action={action} className="space-y-4">
      <Field label="Email" name="email" type="email" autoComplete="email" required />
      {state?.error && <Notice kind="error">{state.error}</Notice>}
      <SubmitButton pending={pending}>Email me a reset link</SubmitButton>
    </form>
  );
}

export function ResetPasswordForm({ token }: { token: string }) {
  const [state, action, pending] = useActionState(resetPasswordAction, undefined);
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="token" value={token} />
      <Field label="New password" name="password" type="password" autoComplete="new-password" required minLength={8} />
      <Field label="Confirm new password" name="confirm" type="password" autoComplete="new-password" required minLength={8} />
      {state?.error && <Notice kind="error">{state.error}</Notice>}
      <SubmitButton pending={pending}>Set new password</SubmitButton>
    </form>
  );
}

export function ChangePasswordForm({ hasPassword }: { hasPassword: boolean }) {
  const [state, action, pending] = useActionState(changePasswordAction, undefined);
  return (
    <form action={action} className="space-y-3">
      {hasPassword && <Field label="Current password" name="current" type="password" autoComplete="current-password" required />}
      <Field label={hasPassword ? "New password" : "Set a password"} name="password" type="password" autoComplete="new-password" required minLength={8} />
      {state?.error && <Notice kind="error">{state.error}</Notice>}
      {state?.message && <Notice kind="ok">{state.message}</Notice>}
      <div className="sm:w-48"><SubmitButton pending={pending}>{hasPassword ? "Change password" : "Set password"}</SubmitButton></div>
    </form>
  );
}

export function BillingDetailsForm(props: { billingName: string | null; billingGstin: string | null; billingState: string | null; states: string[] }) {
  const [state, action, pending] = useActionState(updateBillingDetailsAction, undefined);
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-3">
      <Field label="Name on invoice" name="billingName" defaultValue={props.billingName ?? ""} maxLength={120} />
      <Field label="GSTIN (optional)" name="billingGstin" defaultValue={props.billingGstin ?? ""} maxLength={15} placeholder="29ABCDE1234F1Z5" />
      <label className="block">
        <span className="text-xs font-medium text-muted">State (place of supply)</span>
        <select name="billingState" defaultValue={props.billingState ?? ""} className="mt-1 w-full rounded-md border border-line bg-bg px-3 py-2 text-sm text-fg focus:border-accent">
          <option value="">Select state</option>
          {props.states.map((s) => <option key={s}>{s}</option>)}
        </select>
      </label>
      <div className="sm:col-span-3 flex flex-wrap items-center gap-3">
        <div className="w-full sm:w-48"><SubmitButton pending={pending}>Save billing details</SubmitButton></div>
        {state?.error && <Notice kind="error">{state.error}</Notice>}
        {state?.message && <Notice kind="ok">{state.message}</Notice>}
      </div>
    </form>
  );
}
