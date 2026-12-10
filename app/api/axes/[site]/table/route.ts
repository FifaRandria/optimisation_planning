import { NextResponse } from "next/server";
import { errorResponse, HttpError, requireUser } from "@/lib/server/auth";
import { saveTable } from "@/lib/server/axis-tables";
import { sanitizeAxeTable } from "@/lib/server/axes-compute";
import { isSiteId } from "@/lib/sites";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Enregistrer la table modifiée sur la page « Axes » (axes et communes ajoutés, déplacés, supprimés).
 * Nouvelle version active du site ; les précédentes restent dans l'historique.
 */
export async function POST(req: Request, { params }: { params: { site: string } }) {
  try {
    const admin = await requireUser({ admin: true });
    if (!isSiteId(params.site)) throw new HttpError(404, "Site inconnu.");
    const body = (await req.json()) as { table?: unknown; comment?: string };
    const table = sanitizeAxeTable(body.table);
    const id = await saveTable(params.site, table, admin.id, String(body.comment ?? "").trim() || "Modifiée sur la page Axes", "liste");
    return NextResponse.json({ id, rows: table.rows.length });
  } catch (e) {
    return errorResponse(e);
  }
}
