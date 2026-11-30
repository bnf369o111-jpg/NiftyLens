import "server-only";
import { prisma } from "@/lib/db";
import { appUrl, sendMail } from "@/lib/mail";
import { EMAIL_VERIFY_TTL_MS, hashToken, newToken } from "@/lib/tokens";

// Kept out of auth-actions.ts ("use server") so these can't be invoked directly from the browser.

export async function sendVerificationEmail(email: string) {
  const { raw, hash } = newToken();
  await prisma.verificationToken.deleteMany({ where: { identifier: email } });
  await prisma.verificationToken.create({ data: { identifier: email, token: hash, expires: new Date(Date.now() + EMAIL_VERIFY_TTL_MS) } });
  const link = appUrl(`/verify-email?token=${raw}&email=${encodeURIComponent(email)}`);
  await sendMail(
    email,
    "Verify your NiftyLens email",
    `Welcome to NiftyLens!\n\nConfirm your email address by opening this link (valid for 24 hours):\n${link}\n\nIf you did not sign up, ignore this email.`,
  );
}

export async function verifyEmailToken(email: string, rawToken: string): Promise<"verified" | "invalid" | "expired"> {
  const hash = hashToken(rawToken);
  const identifier = email.trim().toLowerCase();
  const key = { identifier_token: { identifier, token: hash } };
  const record = await prisma.verificationToken.findUnique({ where: key });
  if (!record) return "invalid";
  await prisma.verificationToken.delete({ where: key });
  if (record.expires.getTime() < Date.now()) return "expired";
  await prisma.user.update({ where: { email: record.identifier }, data: { emailVerified: new Date() } });
  return "verified";
}
