import "server-only";
import nodemailer from "nodemailer";

/**
 * Sends transactional email over SMTP when SMTP_HOST is set. Without it (local dev) the message,
 * including any verification/reset link, is printed to the server console instead.
 */
export async function sendMail(to: string, subject: string, text: string, html?: string) {
  const from = process.env.EMAIL_FROM ?? "NiftyLens <no-reply@niftylens.local>";
  if (!process.env.SMTP_HOST) {
    console.info(`\n[mail:dev] To: ${to}\n[mail:dev] Subject: ${subject}\n${text}\n`);
    return;
  }
  const transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT ?? 587),
    secure: process.env.SMTP_SECURE === "true",
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD } : undefined,
  });
  await transport.sendMail({ from, to, subject, text, html });
}

export function appUrl(path = ""): string {
  const base = (process.env.APP_URL ?? process.env.AUTH_URL ?? "http://localhost:3000").replace(/\/$/, "");
  return `${base}${path}`;
}
