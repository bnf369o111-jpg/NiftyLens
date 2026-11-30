import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { razorpayConfig } from "@/lib/billing/config";
import { verifyWebhookSignature } from "@/lib/billing/signature";
import { handleSubscriptionEvent, isSubscriptionEvent, type PaymentEntity, type SubscriptionEntity } from "@/lib/billing/service";

interface RazorpayWebhook {
  event: string;
  payload: {
    subscription?: { entity: SubscriptionEntity };
    payment?: { entity: PaymentEntity };
  };
}

/**
 * Razorpay webhook receiver. Configure in Dashboard > Webhooks with URL <APP_URL>/api/billing/webhook,
 * the RAZORPAY_WEBHOOK_SECRET, and the events subscription.activated / charged / pending / halted /
 * cancelled / completed / authenticated.
 */
export async function POST(req: Request) {
  const raw = await req.text();
  let secret: string;
  try {
    secret = razorpayConfig().webhookSecret;
  } catch {
    return NextResponse.json({ error: "razorpay_not_configured" }, { status: 503 });
  }
  if (!secret || !verifyWebhookSignature(raw, req.headers.get("x-razorpay-signature"), secret)) {
    return NextResponse.json({ error: "invalid_signature" }, { status: 400 });
  }

  const body = JSON.parse(raw) as RazorpayWebhook;
  const eventId = req.headers.get("x-razorpay-event-id");
  if (eventId) {
    const seen = await prisma.webhookEvent.findUnique({ where: { id: eventId } });
    if (seen) return NextResponse.json({ ok: true, duplicate: true });
  }

  let result: { handled: boolean; reason?: string } = { handled: false, reason: "ignored event" };
  const subscription = body.payload.subscription?.entity;
  if (isSubscriptionEvent(body.event) && subscription) {
    result = await handleSubscriptionEvent(body.event, subscription, body.payload.payment?.entity);
  }

  if (eventId) await prisma.webhookEvent.create({ data: { id: eventId, event: body.event } }).catch(() => undefined);
  // Always 2xx for verified deliveries so Razorpay doesn't disable the webhook over unknown subscriptions.
  return NextResponse.json({ ok: true, ...result });
}
