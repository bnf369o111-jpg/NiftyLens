import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { paymentMode } from "@/lib/billing/config";
import { mockRenewal } from "@/lib/billing/mock";
import { handleSubscriptionEvent, recomputeUserTier } from "@/lib/billing/service";
import { jsonError, refreshSessionClaims, requireBillingUser } from "@/lib/billing/http";

const body = z.object({ event: z.enum(["charged", "pending", "halted", "cancelled"]) });

/** Dev tool (mock mode only): fire a lifecycle event on the user's latest mock subscription. */
export async function POST(req: Request) {
  if (paymentMode() !== "mock") return jsonError(404, "not_found");
  const who = await requireBillingUser();
  if (who instanceof NextResponse) return who;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(400, "invalid_event");

  const sub = await prisma.subscription.findFirst({
    where: { userId: who.userId, provider: "MOCK", status: { in: ["ACTIVE", "PENDING", "HALTED"] } },
    orderBy: { createdAt: "desc" },
  });
  if (!sub) return jsonError(404, "no_mock_subscription");

  const entity = {
    id: sub.providerSubscriptionId!,
    status: parsed.data.event,
    current_start: sub.currentPeriodStart ? Math.floor(sub.currentPeriodStart.getTime() / 1000) : null,
    current_end: sub.currentPeriodEnd ? Math.floor(sub.currentPeriodEnd.getTime() / 1000) : null,
  };

  if (parsed.data.event === "charged") {
    const { subscription, payment } = mockRenewal(sub);
    await handleSubscriptionEvent("subscription.charged", subscription, payment);
  } else {
    await handleSubscriptionEvent(`subscription.${parsed.data.event}`, entity);
  }
  const tier = await recomputeUserTier(who.userId);
  await refreshSessionClaims();
  return NextResponse.json({ ok: true, tier });
}
