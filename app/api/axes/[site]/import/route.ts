import { NextResponse } from "next/server";
import { errorResponse, HttpError, requireUser } from "@/lib/server/auth";
import { saveImportedAxes } from "@/lib/server/axis-tables";
import { parseWorkbooks } from "@/lib/parse";
import { isSiteId } from "@/lib/sites";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Importer une table d'axes Excel (Commune + colonnes « Axe… ») : même lecture que l'optimisation.
 * Elle devient la table active du site (les versions précédentes restent dans l'historique).
 */
export async function POST(req: Request, { params }: { params: { site: string } }) {
  try {
    const admin = await requireUser({ admin: true });
    if (!isSiteId(params.site)) throw new HttpError(404, "Site inconnu.");
    const form = await req.formData();
    const files: { name: string; buffer: Buffer }[] = [];
    for (const v of form.getAll("files")) if (typeof v !== "string") files.push({ name: v.name, buffer: Buffer.from(await v.arrayBuffer()) });
    if (!files.length) throw new HttpError(400, "Aucun fichier reçu.");
    const table = parseWorkbooks(files).axes;
    if (!table || !table.rows.length)
      throw new HttpError(400, "Aucune table d'axes reconnue : il faut une colonne « Commune » (ou Quartier, Repère…) et au moins une colonne dont l'en-tête commence par « Axe ».");
    const comment = String(form.get("comment") ?? "") || `Import de ${table.file}`;
    const id = await saveImportedAxes(params.site, table, admin.id, comment);
    return NextResponse.json({ id, rows: table.rows.length, columns: table.axeColumns, file: table.file, sheet: table.sheet });
  } catch (e) {
    return errorResponse(e);
  }
}
