import { getRawDb } from "@/db";
import { ensureCuritibaDatabase } from "@/db/bootstrap";
import { getCommunitySummary, requireCommunityUser } from "@/db/community";
import { errorResponse } from "@/lib/platform-auth";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const db = getRawDb();
    await ensureCuritibaDatabase(db);
    return Response.json(await getCommunitySummary(db, await requireCommunityUser(db, request)));
  } catch (error) {
    return errorResponse(error, "Não foi possível carregar a comunidade.");
  }
}
