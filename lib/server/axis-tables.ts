// Tables d'axes enregistrées : versions par site, une seule active.
// Origines : 'carte' (page « Axes (carte) », AxesDoc complet), 'import' (table Excel importée, AxeTable)
// et 'liste' (table modifiée à la main sur la page « Axes », AxeTable).
// La table active est LA référence du site : l'optimisation l'utilise toujours, plus besoin de déposer les axes.
// Table initiale : si un site n'a encore aucune version, map-data/axes/<site>.xlsx (ou AXES_SEED_DIR) est chargé une fois.
import fs from "fs";
import path from "path";
import { gunzipSync, gzipSync } from "zlib";
import { toAxeTable, type AxesDoc } from "../axes-map";
import { parseWorkbooks } from "../parse";
import type { AxeTable, ParsedInputs } from "../types";
import type { SiteId } from "../sites";
import { HttpError } from "./auth";
import { pool, q, q1 } from "./db";

export interface AxesVersion {
  id: number;
  createdAt: string;
  userName: string | null;
  comment: string;
  points: number;
  axes: number;
  active: boolean;
  kind: AxesKind;
}

export type AxesKind = "carte" | "import" | "liste";

interface Row {
  id: number;
  created_at: Date;
  user_name: string | null;
  comment: string;
  points: number;
  axes: number;
  active: boolean;
  kind: string;
}

const toVersion = (r: Row): AxesVersion => ({
  id: r.id,
  createdAt: new Date(r.created_at).toISOString(),
  userName: r.user_name,
  comment: r.comment,
  points: r.points,
  axes: r.axes,
  active: r.active,
  kind: r.kind === "import" || r.kind === "liste" ? r.kind : "carte",
});

const COLS = `t.id, t.created_at, u.display_name AS user_name, t.comment, t.points, t.axes, t.active, t.kind`;
const FROM = `axis_tables t LEFT JOIN users u ON u.id = t.user_id`;

// ---------------------------------------------------------------------------
// Table initiale chargée automatiquement (une seule fois par site, si aucune version n'existe)
// ---------------------------------------------------------------------------
const seedChecked = new Set<SiteId>();

export function seedFile(site: SiteId): string {
  return path.join(process.env.AXES_SEED_DIR || path.join(process.cwd(), "map-data", "axes"), `${site}.xlsx`);
}

async function ensureSeed(site: SiteId): Promise<void> {
  if (seedChecked.has(site)) return;
  const f = seedFile(site);
  if (fs.existsSync(f)) {
    const has = await q1<{ n: number }>(`SELECT count(*)::int AS n FROM axis_tables WHERE site = $1`, [site]);
    if (!has?.n) {
      const table = parseWorkbooks([{ name: path.basename(f), buffer: fs.readFileSync(f) }]).axes;
      if (table?.rows.length) {
        try {
          await saveTable(site, table, null, "Table initiale chargée automatiquement", "import");
        } catch (e) {
          // deux chargements simultanés : l'index « une seule active » en refuse un, sans conséquence
          if (!(await q1(`SELECT 1 FROM axis_tables WHERE site = $1`, [site]))) throw e;
        }
      }
    }
  }
  seedChecked.add(site);
}

export async function listAxesVersions(site: SiteId): Promise<AxesVersion[]> {
  await ensureSeed(site);
  return (await q<Row>(`SELECT ${COLS} FROM ${FROM} WHERE t.site = $1 ORDER BY t.created_at DESC LIMIT 50`, [site])).map(toVersion);
}

type DocRow = Row & { doc_gz: Buffer };
const unzip = (r: DocRow) => JSON.parse(gunzipSync(r.doc_gz).toString("utf8"));

/** Version enregistrée, quelle que soit son origine, avec sa table d'axes (format lu par l'optimiseur). */
export interface SavedAxes {
  version: AxesVersion;
  doc: AxesDoc | null; // seulement pour une version 'carte'
  table: AxeTable;
}

export async function getSavedAxes(site: SiteId, id?: number): Promise<SavedAxes | null> {
  await ensureSeed(site);
  const r = await q1<DocRow>(`SELECT ${COLS}, t.doc_gz FROM ${FROM} WHERE t.site = $1 AND ${id ? "t.id = $2" : "t.active"} LIMIT 1`, id ? [site, id] : [site]);
  if (!r) return null;
  const version = toVersion(r);
  const label = `version du ${fmt(version.createdAt)}`;
  if (version.kind !== "carte") {
    const table = unzip(r) as AxeTable;
    return { version, doc: null, table: { ...table, sheet: label } };
  }
  const doc = unzip(r) as AxesDoc;
  return { version, doc, table: toAxeTable(doc, label) };
}

/** Document de la page carte : version active (ou ?id) si elle vient de la carte. */
export async function getAxes(site: SiteId, id?: number): Promise<{ version: AxesVersion; doc: AxesDoc } | null> {
  const s = await getSavedAxes(site, id);
  return s?.doc ? { version: s.version, doc: s.doc } : null;
}

/** Dernière version faite sur la carte (positions des quartiers déjà placés), même si une table importée est active. */
export async function latestMapDoc(site: SiteId): Promise<AxesDoc | null> {
  const r = await q1<DocRow>(`SELECT ${COLS}, t.doc_gz FROM ${FROM} WHERE t.site = $1 AND t.kind = 'carte' ORDER BY t.active DESC, t.created_at DESC LIMIT 1`, [site]);
  return r ? (unzip(r) as AxesDoc) : null;
}

async function insertActive(site: SiteId, kind: AxesKind, payload: unknown, points: number, nAxes: number, userId: number | null, comment: string): Promise<number> {
  const client = await pool().connect();
  try {
    await client.query("BEGIN");
    await client.query(`UPDATE axis_tables SET active = FALSE WHERE site = $1 AND active`, [site]);
    const r = await client.query<{ id: number }>(
      `INSERT INTO axis_tables (site, user_id, comment, points, axes, active, doc_gz, kind) VALUES ($1, $2, $3, $4, $5, TRUE, $6, $7) RETURNING id`,
      [site, userId, comment.slice(0, 500), points, nAxes, gzipSync(Buffer.from(JSON.stringify(payload))), kind]
    );
    await client.query("COMMIT");
    return r.rows[0].id;
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}

/** Enregistre une table d'axes de la carte et la rend active pour le site (l'ancienne reste dans l'historique). */
export async function saveAxes(site: SiteId, doc: AxesDoc, userId: number, comment: string): Promise<number> {
  if (doc.site !== site) throw new HttpError(400, "La table d'axes ne correspond pas au site.");
  const nAxes = Object.values(doc.plans).reduce((s, p) => s + (p?.axes.filter((a) => a.stops.length).length ?? 0), 0);
  return insertActive(site, "carte", doc, doc.points.length, nAxes, userId, comment);
}

/**
 * Enregistre une table (Excel importé ou modifiée sur la page Axes) et la rend active.
 * `kind` : 'import' (fichier Excel) ou 'liste' (modifications à la main).
 */
export async function saveTable(site: SiteId, table: AxeTable, userId: number | null, comment: string, kind: "import" | "liste"): Promise<number> {
  if (!table.rows.length) throw new HttpError(400, "La table d'axes est vide.");
  const nAxes = table.axeColumns.reduce((s, c) => s + new Set(table.rows.map((r) => r.axes[c]).filter(Boolean)).size, 0);
  const file = kind === "import" ? `Table importée (${table.file})` : "Table du site (page Axes)";
  return insertActive(site, kind, { ...table, file }, table.rows.length, nAxes, userId, comment);
}

export const saveImportedAxes = (site: SiteId, table: AxeTable, userId: number, comment: string) => saveTable(site, table, userId, comment, "import");

/** Réactive une ancienne version. */
export async function activateAxes(site: SiteId, id: number): Promise<void> {
  const client = await pool().connect();
  try {
    await client.query("BEGIN");
    const ok = await client.query(`SELECT 1 FROM axis_tables WHERE site = $1 AND id = $2`, [site, id]);
    if (!ok.rowCount) throw new HttpError(404, "Version d'axes introuvable.");
    await client.query(`UPDATE axis_tables SET active = FALSE WHERE site = $1 AND active`, [site]);
    await client.query(`UPDATE axis_tables SET active = TRUE WHERE id = $1`, [id]);
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}

const fmt = (iso: string) => new Date(iso).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Indian/Antananarivo" });

/**
 * Optimisation : la table active du site (page « Axes ») est la référence. Elle remplace une table d'axes
 * contenue dans les fichiers déposés, et prime sur les axes écrits dans la liste des agents.
 * Sans table enregistrée, on garde les axes des fichiers (comportement d'avant).
 */
export async function withSavedAxes(inputs: ParsedInputs, site: SiteId): Promise<ParsedInputs> {
  const saved = await getSavedAxes(site);
  if (!saved) return inputs;
  const axes = saved.table;
  const alerts = inputs.alerts.filter((a) => a.code !== "axes-absent");
  if (inputs.axes)
    alerts.push({
      level: "info",
      code: "axes-fichier",
      message: `La table d'axes du fichier « ${inputs.axes.file} » (feuille ${inputs.axes.sheet}) n'est pas utilisée : c'est la table du site, page « Axes » (${axes.sheet}), qui sert. Pour changer un axe, modifiez-le sur la page « Axes ».`,
    });
  const direct = inputs.agents.filter((a) => a.axes && Object.values(a.axes).some(Boolean)).length;
  if (direct)
    alerts.push({
      level: "info",
      code: "axes-agents",
      message: `${direct} agent(s) ont un axe écrit dans la liste des agents : la table du site est utilisée à la place (l'axe de la liste ne sert que si la commune de l'agent n'est pas dans la table).`,
    });
  return {
    ...inputs,
    axes,
    axesFromSite: true,
    alerts,
    detection: [
      ...inputs.detection.filter((d) => d.role !== "axes"),
      { role: "axes", file: `Axes du site · ${axes.file}`, sheet: axes.sheet, rows: axes.rows.length, note: `colonnes d'axe : ${axes.axeColumns.join(", ")}` },
    ],
  };
}
