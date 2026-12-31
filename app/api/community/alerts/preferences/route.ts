import { getRawDb } from "@/db";
import { ensureCuritibaDatabase } from "@/db/bootstrap";
import { requireContributor, savePriceAlertPreference } from "@/db/community";
import { errorResponse } from "@/lib/platform-auth";
import { isKnownStoreAndProduct } from "@/db/queries";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const payload = (await request.json()) as { productId?: string; targetCents?: number };
    const productId = payload.productId?.trim() ?? "";
    const targetCents = payload.targetCents;
    if (!productId || typeof targetCents !== "number" || !Number.isInteger(targetCents) || targetCents <= 0) {
      return Response.json({ error: "Alerta inválido." }, { status: 400 });
    }
    const db = getRawDb();
    await ensureCuritibaDatabase(db);
    const contributor = await requireContributor(db, request);
    if (!(await isKnownStoreAndProduct(db, "muffato-portao", productId))) {
      return Response.json({ error: "Produto não monitorado." }, { status: 404 });
    }
    await savePriceAlertPreference(db, contributor.id, productId, targetCents);
    return Response.json({ status: "active" }, { status: 201 });
  } catch (error) {
    return errorResponse(error, "Não foi possível criar o alerta.");
  }
}
