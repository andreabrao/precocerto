import { getRawDb } from "@/db";
import { ensureCuritibaDatabase } from "@/db/bootstrap";
import { createContributor, requireCommunityUser } from "@/db/community";
import { errorResponse } from "@/lib/platform-auth";

export const dynamic = "force-dynamic";

function validDisplayName(value: string) {
  return /^[\p{L}\p{N}][\p{L}\p{N} .'-]{1,27}$/u.test(value);
}

export async function POST(request: Request) {
  try {
    const db = getRawDb();
    await ensureCuritibaDatabase(db);
    const userId = await requireCommunityUser(db, request);
    const payload = (await request.json()) as { displayName?: string };
    const displayName = payload.displayName?.trim() ?? "";
    if (!validDisplayName(displayName)) {
      return Response.json({ error: "Use um nome de 2 a 28 caracteres." }, { status: 400 });
    }
    return Response.json({ profile: await createContributor(db, userId, displayName) }, { status: 201 });
  } catch (error) {
    return errorResponse(error, "Não foi possível criar seu perfil de participação.");
  }
}
