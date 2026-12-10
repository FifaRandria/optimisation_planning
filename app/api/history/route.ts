import { NextResponse } from "next/server";
import { errorResponse, requireUser } from "@/lib/server/auth";
import { deleteOptimizations, listOptimizations } from "@/lib/server/history";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Historique : les siennes pour un utilisateur, toutes pour un admin. */
export async function GET() {
  try {
    const user = await requireUser();
    return NextResponse.json({ items: await listOptimizations(user) });
  } catch (e) {
    return errorResponse(e);
  }
}

/** Suppression groupée (administrateur) : { ids: number[] }. */
export async function DELETE(req: Request) {
  try {
    const user = await requireUser({ admin: true });
    const body = (await req.json().catch(() => ({}))) as { ids?: unknown };
    const ids = Array.isArray(body.ids) ? body.ids.map(Number) : [];
    return NextResponse.json({ deleted: await deleteOptimizations(user, ids) });
  } catch (e) {
    return errorResponse(e);
  }
}
