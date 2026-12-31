import { env } from "cloudflare:workers";
import { getRawDb } from "@/db";
import { ensureCuritibaDatabase } from "@/db/bootstrap";
import { applySubscriptionPayment, type MercadoPagoPayment } from "@/db/platform";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const token = (env as typeof env & { MERCADO_PAGO_ACCESS_TOKEN?: string }).MERCADO_PAGO_ACCESS_TOKEN;
  if (!token) return Response.json({ error: "Checkout indisponível." }, { status: 503 });
  try {
    const url = new URL(request.url);
    const body = await request.json().catch(() => ({})) as { data?: { id?: string | number }; type?: string; action?: string };
    const paymentId = String(body.data?.id ?? url.searchParams.get("data.id") ?? "").trim();
    const notificationType = body.type ?? url.searchParams.get("type") ?? "";
    if (!paymentId || (notificationType && notificationType !== "payment")) return Response.json({ received: true });
    const paymentResponse = await fetch(`https://api.mercadopago.com/v1/payments/${encodeURIComponent(paymentId)}`, { headers: { authorization: `Bearer ${token}` } });
    if (paymentResponse.status === 404) return Response.json({ received: true });
    if (!paymentResponse.ok) throw new Error(`Mercado Pago respondeu ${paymentResponse.status}.`);
    const payment = await paymentResponse.json() as Omit<MercadoPagoPayment, "id">;
    if (!payment.external_reference) return Response.json({ received: true });
    const db = getRawDb();
    await ensureCuritibaDatabase(db);
    await applySubscriptionPayment(db, { ...payment, id: paymentId });
    return Response.json({ received: true });
  } catch (error) {
    // Uma resposta de erro faz o Mercado Pago reenviar o aviso mais tarde.
    console.error("Falha ao processar pagamento", error);
    return Response.json({ error: "Não foi possível processar o aviso agora." }, { status: 500 });
  }
}
