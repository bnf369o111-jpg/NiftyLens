import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { sellerDetails } from "@/lib/billing/config";
import { renderReceiptHtml } from "@/lib/billing/receipt";

/** GET /api/billing/receipts/:id  (add ?download=1 to save as a file) */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user?.id) return new Response("Unauthorized", { status: 401 });
  const { id } = await ctx.params;
  const payment = await prisma.payment.findUnique({ where: { id }, include: { subscription: true } });
  if (!payment || payment.userId !== session.user.id) return new Response("Not found", { status: 404 });

  const html = renderReceiptHtml(payment, sellerDetails());
  const download = new URL(req.url).searchParams.get("download") === "1";
  const filename = `NiftyLens-${(payment.invoiceNumber ?? payment.id).replace(/[^A-Za-z0-9-]/g, "-")}.html`;
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'",
      ...(download ? { "Content-Disposition": `attachment; filename="${filename}"` } : {}),
    },
  });
}
