"use server";

import { AuthError } from "next-auth";
import { redirect } from "next/navigation";
import { z } from "zod";
import { auth, signIn, signOut } from "@/auth";
import { prisma } from "@/lib/db";
import { appUrl, sendMail } from "@/lib/mail";
import { hashPassword, passwordProblem } from "@/lib/password";
import { PASSWORD_RESET_TTL_MS, hashToken, newToken } from "@/lib/tokens";
import { sendVerificationEmail } from "@/lib/verification";
import { isValidGstin } from "@/lib/billing/gst";
import { EMAIL_LIMIT, allow } from "@/lib/rate-limit";

const TOO_MANY = "Too many emails requested. Please wait a few minutes and try again.";

export type FormState = { ok?: boolean; error?: string; message?: string } | undefined;

const emailSchema = z.string().trim().toLowerCase().email("Enter a valid email address.");

function safeCallback(url: FormDataEntryValue | null): string {
  const s = typeof url === "string" ? url : "";
  return s.startsWith("/") && !s.startsWith("//") ? s : "/dashboard";
}

// ---------------------------------------------------------------------------
// Sign up / verify
// ---------------------------------------------------------------------------

export async function registerAction(_: FormState, form: FormData): Promise<FormState> {
  const parsed = z
    .object({ name: z.string().trim().min(1, "Enter your name.").max(80), email: emailSchema, password: z.string() })
    .safeParse({ name: form.get("name"), email: form.get("email"), password: form.get("password") });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message };
  const problem = passwordProblem(parsed.data.password);
  if (problem) return { error: problem };

  if (!allow(`register:${parsed.data.email}`, EMAIL_LIMIT.max, EMAIL_LIMIT.windowMs)) return { error: TOO_MANY };

  const existing = await prisma.user.findUnique({ where: { email: parsed.data.email } });
  if (existing?.emailVerified) {
    // Don't reveal whether the address is registered; tell the owner by email instead.
    await sendMail(parsed.data.email, "NiftyLens sign-up attempt", `Someone tried to create a NiftyLens account with this email, which already has one.\nSign in at ${appUrl("/login")} or reset your password at ${appUrl("/forgot-password")}.`);
  } else {
    const passwordHash = await hashPassword(parsed.data.password);
    await prisma.user.upsert({
      where: { email: parsed.data.email },
      update: { name: parsed.data.name, passwordHash },
      create: { email: parsed.data.email, name: parsed.data.name, passwordHash },
    });
    await sendVerificationEmail(parsed.data.email);
  }
  return { ok: true, message: `We sent a verification link to ${parsed.data.email}. Open it to activate your account.` };
}

export async function resendVerificationAction(_: FormState, form: FormData): Promise<FormState> {
  const email = emailSchema.safeParse(form.get("email"));
  if (!email.success) return { error: email.error.issues[0]?.message };
  if (!allow(`verify:${email.data}`, EMAIL_LIMIT.max, EMAIL_LIMIT.windowMs)) return { error: TOO_MANY };
  const user = await prisma.user.findUnique({ where: { email: email.data } });
  if (user && !user.emailVerified) await sendVerificationEmail(email.data);
  return { ok: true, message: "If that account needs verification, a new link is on its way." };
}

// ---------------------------------------------------------------------------
// Login / logout
// ---------------------------------------------------------------------------

export async function loginAction(_: FormState, form: FormData): Promise<FormState> {
  try {
    await signIn("credentials", {
      email: form.get("email"),
      password: form.get("password"),
      redirectTo: safeCallback(form.get("callbackUrl")),
    });
  } catch (err) {
    if (err instanceof AuthError) {
      const code = (err as AuthError & { code?: string }).code;
      if (code === "email_not_verified") return { error: "email_not_verified" };
      if (code === "rate_limited") return { error: "Too many sign-in attempts. Try again in 15 minutes." };
      return { error: "Incorrect email or password." };
    }
    throw err; // NEXT_REDIRECT on success
  }
  return { ok: true };
}

export async function oauthSignInAction(form: FormData) {
  const provider = String(form.get("provider") ?? "");
  await signIn(provider, { redirectTo: safeCallback(form.get("callbackUrl")) });
}

export async function logoutAction() {
  await signOut({ redirectTo: "/" });
}

// ---------------------------------------------------------------------------
// Password reset
// ---------------------------------------------------------------------------

export async function forgotPasswordAction(_: FormState, form: FormData): Promise<FormState> {
  const email = emailSchema.safeParse(form.get("email"));
  if (!email.success) return { error: email.error.issues[0]?.message };
  if (!allow(`reset:${email.data}`, EMAIL_LIMIT.max, EMAIL_LIMIT.windowMs)) return { error: TOO_MANY };
  const user = await prisma.user.findUnique({ where: { email: email.data } });
  if (user) {
    const { raw, hash } = newToken();
    await prisma.passwordResetToken.deleteMany({ where: { userId: user.id } });
    await prisma.passwordResetToken.create({ data: { userId: user.id, tokenHash: hash, expires: new Date(Date.now() + PASSWORD_RESET_TTL_MS) } });
    await sendMail(
      email.data,
      "Reset your NiftyLens password",
      `Reset your password using this link (valid for 1 hour):\n${appUrl(`/reset-password?token=${raw}`)}\n\nIf you didn't ask for this, ignore this email.`,
    );
  }
  return { ok: true, message: "If an account exists for that email, a reset link is on its way." };
}

export async function resetPasswordAction(_: FormState, form: FormData): Promise<FormState> {
  const token = String(form.get("token") ?? "");
  const password = String(form.get("password") ?? "");
  if (password !== String(form.get("confirm") ?? "")) return { error: "Passwords don't match." };
  const problem = passwordProblem(password);
  if (problem) return { error: problem };

  const record = await prisma.passwordResetToken.findUnique({ where: { tokenHash: hashToken(token) } });
  if (!record || record.usedAt || record.expires.getTime() < Date.now()) return { error: "This reset link is invalid or has expired." };

  await prisma.$transaction([
    prisma.user.update({
      where: { id: record.userId },
      // Proving control of the inbox also verifies the email.
      data: { passwordHash: await hashPassword(password), emailVerified: new Date() },
    }),
    prisma.passwordResetToken.update({ where: { id: record.id }, data: { usedAt: new Date() } }),
  ]);
  redirect("/login?reset=1");
}

// ---------------------------------------------------------------------------
// Account
// ---------------------------------------------------------------------------

async function requireUserId(): Promise<string> {
  const session = await auth();
  if (!session?.user?.id) redirect("/login?callbackUrl=/account");
  return session.user.id;
}

export async function unlinkAccountAction(form: FormData) {
  const userId = await requireUserId();
  const provider = String(form.get("provider") ?? "");
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, include: { accounts: true } });
  const remaining = user.accounts.filter((a) => a.provider !== provider);
  // Never remove the last way to sign in.
  if (!user.passwordHash && remaining.length === 0) redirect("/account?error=last_login_method");
  await prisma.account.deleteMany({ where: { userId, provider } });
  redirect("/account?unlinked=" + encodeURIComponent(provider));
}

export async function updateBillingDetailsAction(_: FormState, form: FormData): Promise<FormState> {
  const userId = await requireUserId();
  const billingName = String(form.get("billingName") ?? "").trim() || null;
  const billingGstin = String(form.get("billingGstin") ?? "").trim().toUpperCase() || null;
  const billingState = String(form.get("billingState") ?? "").trim() || null;
  if (billingGstin && !isValidGstin(billingGstin)) return { error: "That GSTIN doesn't look valid (15 characters, e.g. 29ABCDE1234F1Z5)." };
  await prisma.user.update({ where: { id: userId }, data: { billingName, billingGstin, billingState } });
  return { ok: true, message: "Billing details saved. They apply to future invoices." };
}

export async function changePasswordAction(_: FormState, form: FormData): Promise<FormState> {
  const userId = await requireUserId();
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  const current = String(form.get("current") ?? "");
  const next = String(form.get("password") ?? "");
  if (user.passwordHash) {
    const { verifyPassword } = await import("@/lib/password");
    if (!(await verifyPassword(current, user.passwordHash))) return { error: "Current password is incorrect." };
  }
  const problem = passwordProblem(next);
  if (problem) return { error: problem };
  await prisma.user.update({ where: { id: userId }, data: { passwordHash: await hashPassword(next) } });
  return { ok: true, message: user.passwordHash ? "Password changed." : "Password set. You can now also sign in with email." };
}
