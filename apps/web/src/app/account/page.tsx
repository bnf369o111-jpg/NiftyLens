import Link from "next/link";
import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { PLANS, formatINR, isPro } from "@/lib/plans";
import { paymentMode } from "@/lib/billing/config";
import { enabledOAuthProviders, OAUTH_PROVIDER_META } from "@/lib/oauth";
import { INDIAN_STATES, formatDateIST } from "@/lib/india";
import { logoutAction, oauthSignInAction, unlinkAccountAction } from "@/lib/auth-actions";
import { BillingDetailsForm, ChangePasswordForm } from "@/components/auth/forms";
import { Notice } from "@/components/auth/ui";
import { CancelSubscription, MockTools } from "@/components/account/SubscriptionActions";
import { CheckoutButton } from "@/components/billing/CheckoutButton";

export const metadata: Metadata = { title: "Account · NiftyLens" };

const STATUS_LABEL: Record<string, string> = {
  ACTIVE: "Active",
  PENDING: "Payment retrying",
  HALTED: "Payment failed",
  AUTHENTICATED: "Starting",
  CANCELLED: "Cancelled",
  COMPLETED: "Completed",
};

export default async function AccountPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await auth();
  if (!session?.user?.id) redirect("/login?callbackUrl=/account");
  const sp = await searchParams;

  const user = await prisma.user.findUniqueOrThrow({
    where: { id: session.user.id },
    include: {
      accounts: { select: { provider: true, createdAt: true } },
      subscriptions: { where: { status: { not: "CREATED" } }, orderBy: { createdAt: "desc" }, take: 5 },
      payments: { where: { status: "CAPTURED" }, orderBy: { paidAt: "desc" }, include: { subscription: { select: { plan: true } } } },
    },
  });

  const tier = session.user.tier;
  const current = user.subscriptions.find((s) => ["ACTIVE", "PENDING", "HALTED", "AUTHENTICATED"].includes(s.status));
  const linked = new Set(user.accounts.map((a) => a.provider));
  const available = enabledOAuthProviders();
  const mock = paymentMode() === "mock";

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-4 py-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-fg">Account</h1>
          <p className="text-sm text-muted">{user.email}</p>
        </div>
        <form action={logoutAction}><button className="rounded-md border border-line px-3 py-1.5 text-sm text-muted hover:text-fg">Sign out</button></form>
      </div>

      {sp.upgraded && <Notice kind="ok">You&apos;re on Pro now. Everything is unlocked.</Notice>}
      {sp.error === "last_login_method" && <Notice kind="error">You can&apos;t remove your only sign-in method. Set a password first.</Notice>}

      {/* Plan */}
      <Section title="Plan">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-lg font-semibold text-fg">{tier === "ADMIN" ? "Admin" : tier === "FREE" ? "Free" : PLANS[tier].name}</span>
              {isPro(tier) && <span className="rounded bg-accent/15 px-1.5 py-0.5 text-[11px] font-bold uppercase text-accent">Pro</span>}
              {current && <span className="rounded bg-panel-2 px-1.5 py-0.5 text-xs text-muted">{STATUS_LABEL[current.status] ?? current.status}</span>}
            </div>
            {current?.currentPeriodEnd && (
              <p className="mt-1 text-sm text-muted">
                {current.cancelAtPeriodEnd ? "Access ends" : "Renews"} on <span className="text-fg">{formatDateIST(current.currentPeriodEnd)}</span>
                {!current.cancelAtPeriodEnd && <> for {formatINR(current.amountPaise)}</>}
                {current.provider === "MOCK" && <span className="ml-1 text-amber-300">(mock)</span>}
              </p>
            )}
            {current?.status === "HALTED" && <p className="mt-1 text-sm text-down">Renewal payments failed. Update your payment method by subscribing again.</p>}
            {tier === "FREE" && <p className="mt-1 text-sm text-muted">ATM ± 5 strikes, 2-leg strategies, 1 draft portfolio.</p>}
          </div>
          <div className="flex flex-col items-start gap-2 sm:items-end">
            {tier === "FREE" && <Link href="/pricing" className="rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white hover:opacity-90">See Pro plans</Link>}
            {tier === "PRO_MONTHLY" && !current?.cancelAtPeriodEnd && <CheckoutButton plan="PRO_ANNUAL" label="Upgrade to Annual (₹499/yr)" />}
            {current && !current.cancelAtPeriodEnd && ["ACTIVE", "PENDING"].includes(current.status) && (
              <CancelSubscription periodEnd={formatDateIST(current.currentPeriodEnd)} />
            )}
          </div>
        </div>
        {mock && tier !== "ADMIN" && current && <div className="mt-4"><MockTools /></div>}
      </Section>

      {/* Billing history */}
      <Section title="Billing history" subtitle="GST tax invoices for every payment. Open one to print or save as PDF.">
        {user.payments.length === 0 ? (
          <p className="text-sm text-muted">No payments yet.</p>
        ) : (
          <div className="-mx-4 overflow-x-auto sm:mx-0">
            <table className="w-full min-w-[560px] text-sm">
              <thead className="text-left text-xs uppercase tracking-wide text-muted">
                <tr><th className="px-4 py-2 font-medium">Date</th><th className="px-4 py-2 font-medium">Invoice</th><th className="px-4 py-2 font-medium">Plan</th><th className="px-4 py-2 text-right font-medium">Amount</th><th className="px-4 py-2" /></tr>
              </thead>
              <tbody className="divide-y divide-line">
                {user.payments.map((p) => (
                  <tr key={p.id}>
                    <td className="px-4 py-2 text-fg">{formatDateIST(p.paidAt)}</td>
                    <td className="num px-4 py-2 text-muted">{p.invoiceNumber}</td>
                    <td className="px-4 py-2 text-fg">{p.subscription ? PLANS[p.subscription.plan].name : "—"}{p.provider === "MOCK" && <span className="ml-1 text-xs text-amber-300">mock</span>}</td>
                    <td className="num px-4 py-2 text-right text-fg">{formatINR(p.amountPaise, { decimals: true })}</td>
                    <td className="whitespace-nowrap px-4 py-2 text-right">
                      <a href={`/api/billing/receipts/${p.id}`} target="_blank" rel="noopener" className="text-accent hover:underline">View</a>
                      <span className="mx-1.5 text-line">|</span>
                      <a href={`/api/billing/receipts/${p.id}?download=1`} className="text-accent hover:underline">Download</a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="mt-5 border-t border-line pt-4">
          <h3 className="mb-3 text-sm font-medium text-fg">Invoice details</h3>
          <BillingDetailsForm billingName={user.billingName} billingGstin={user.billingGstin} billingState={user.billingState} states={INDIAN_STATES} />
        </div>
      </Section>

      {/* Sign-in methods */}
      <Section title="Sign-in methods">
        <ul className="divide-y divide-line">
          <li className="flex items-center justify-between py-2.5 text-sm">
            <span className="text-fg">Email &amp; password</span>
            <span className="text-muted">{user.passwordHash ? "Set" : "Not set"}</span>
          </li>
          {Object.entries(OAUTH_PROVIDER_META)
            .filter(([id]) => linked.has(id) || available.includes(id))
            .map(([id, meta]) => (
              <li key={id} className="flex items-center justify-between py-2.5 text-sm">
                <span className="text-fg">{meta.label}</span>
                {linked.has(id) ? (
                  <form action={unlinkAccountAction}>
                    <input type="hidden" name="provider" value={id} />
                    <button className="text-muted hover:text-down">Unlink</button>
                  </form>
                ) : (
                  <form action={oauthSignInAction}>
                    <input type="hidden" name="provider" value={id} />
                    <input type="hidden" name="callbackUrl" value="/account" />
                    <button className="text-accent hover:underline">Link {meta.label}</button>
                  </form>
                )}
              </li>
            ))}
        </ul>
        <div className="mt-4 border-t border-line pt-4">
          <ChangePasswordForm hasPassword={!!user.passwordHash} />
        </div>
      </Section>
    </div>
  );
}

function Section({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-line bg-panel p-4 sm:p-5">
      <h2 className="text-base font-semibold text-fg">{title}</h2>
      {subtitle && <p className="mt-0.5 text-xs text-muted">{subtitle}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}
