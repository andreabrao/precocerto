import { getRawDb } from "@/db";
import { ensureCuritibaDatabase } from "@/db/bootstrap";
import { markCommunityNotificationsRead, requireContributor } from "@/db/community";
import { errorResponse } from "@/lib/platform-auth";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const db = getRawDb();
    await ensureCuritibaDatabase(db);
    await markCommunityNotificationsRead(db, (await requireContributor(db, request)).id);
    return Response.json({ status: "read" });
  } catch (error) {
    return errorResponse(error, "Não foi possível marcar os alertas.");
  }
}
