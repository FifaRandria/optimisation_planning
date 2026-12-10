// Historique des optimisations : chacun voit les siennes, un admin voit tout. Chaque optimisation appartient à un site.
import { gunzipSync, gzipSync } from "zlib";
import type { OptimizationResult, ParsedInputs } from "../types";
import type { PublicUser } from "../settings-meta";
import { dayLabel } from "../util";
import { SITES, siteOf, type SiteId } from "../sites";
import { HttpError } from "./auth";
import { q, q1 } from "./db";

export interface HistoryItem {
  id: number;
  site: SiteId;
  createdAt: string;
  label: string;
  userId: number | null;
  userName: string | null;
  files: string[];
  periodStart: string | null;
  periodEnd: string | null;
  agents: number;
  vehiclesBefore: number;
  vehiclesAfter: number;
  swaps: number;
  swapsOff: number;
  swapsReserve: number;
  durationMs: number;
  version: number; // dernière version du planning (0 = pas de modification manuelle)
  editable: boolean; // entrées d'origine conservées : le planning corrigé peut être modifié
}

// vehicles_after = véhicules de la DERNIÈRE version (modifications manuelles comprises)
const COLS = `o.id, o.site, o.created_at, o.label, o.user_id, u.display_name AS user_name, o.files, o.period_start, o.period_end, o.agents,
  o.vehicles_before, COALESCE(lv.vehicles, o.vehicles_after) AS vehicles_after, o.swaps, o.swaps_off, o.swaps_reserve, o.duration_ms,
  COALESCE(lv.version, 0) AS version, (o.inputs_gz IS NOT NULL) AS editable`;
const FROM = `optimizations o LEFT JOIN users u ON u.id = o.user_id
  LEFT JOIN LATERAL (SELECT v.version, v.vehicles FROM planning_versions v WHERE v.optimization_id = o.id ORDER BY v.version DESC LIMIT 1) lv ON TRUE`;

interface Row {
  id: number;
  site: string;
  created_at: Date;
  label: string;
  user_id: number | null;
  user_name: string | null;
  files: string[];
  period_start: Date | string | null;
  period_end: Date | string | null;
  agents: number;
  vehicles_before: number;
  vehicles_after: number;
  swaps: number;
  swaps_off: number;
  swaps_reserve: number;
  duration_ms: number;
  version: number;
  editable: boolean;
}

const iso = (d: Date | string | null) => (d == null ? null : typeof d === "string" ? d.slice(0, 10) : new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10));

const toItem = (r: Row): HistoryItem => ({
  id: r.id,
  site: siteOf(r.site),
  createdAt: new Date(r.created_at).toISOString(),
  label: r.label,
  userId: r.user_id,
  userName: r.user_name,
  files: r.files,
  periodStart: iso(r.period_start),
  periodEnd: iso(r.period_end),
  agents: r.agents,
  vehiclesBefore: r.vehicles_before,
  vehiclesAfter: r.vehicles_after,
  swaps: r.swaps,
  swapsOff: r.swaps_off,
  swapsReserve: r.swaps_reserve,
  durationMs: r.duration_ms,
  version: r.version,
  editable: r.editable,
});

/** Filtre de visibilité : un utilisateur ne voit que ses optimisations. */
const scope = (user: PublicUser, alias = "o") => (user.role === "admin" ? { sql: "TRUE", params: [] as unknown[] } : { sql: `${alias}.user_id = $1`, params: [user.id] as unknown[] });

export async function saveOptimization(user: PublicUser, files: string[], result: OptimizationResult, durationMs: number, inputs: ParsedInputs): Promise<number> {
  const d = result.dates;
  const site = siteOf(result.site);
  const label = `${SITES[site].name} · ` + (d.length ? `Planning du ${dayLabel(d[0])} au ${dayLabel(d[d.length - 1])}` : "Planning");
  const row = await q1<{ id: number }>(
    `INSERT INTO optimizations (user_id, label, files, period_start, period_end, agents, vehicles_before, vehicles_after,
       swaps, swaps_off, swaps_reserve, duration_ms, settings, result_gz, inputs_gz, site)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
    [
      user.id,
      label,
      JSON.stringify(files),
      d[0] ?? null,
      d[d.length - 1] ?? null,
      result.agents.filter((a) => !a.reserve).length,
      result.metricsBefore.vehicles,
      result.metricsAfter.vehicles,
      result.swaps.length,
      result.swaps.filter((s) => s.kind === "off").length,
      result.swaps.filter((s) => s.kind === "reserve").length,
      Math.round(durationMs),
      JSON.stringify(result.settings),
      gzipSync(Buffer.from(JSON.stringify(result))),
      gzipSync(Buffer.from(JSON.stringify(inputs))),
      site,
    ]
  );
  return row!.id;
}

export async function listOptimizations(user: PublicUser, limit = 500): Promise<HistoryItem[]> {
  const s = scope(user);
  const rows = await q<Row>(
    `SELECT ${COLS} FROM ${FROM} WHERE ${s.sql} ORDER BY o.created_at DESC LIMIT ${Number(limit)}`,
    s.params
  );
  return rows.map(toItem);
}

export async function getOptimization(user: PublicUser, id: number): Promise<{ item: HistoryItem; result: OptimizationResult }> {
  const r = await q1<Row & { result_gz: Buffer }>(`SELECT ${COLS}, o.result_gz FROM ${FROM} WHERE o.id = $1`, [id]);
  if (!r) throw new HttpError(404, "Optimisation introuvable.");
  if (user.role !== "admin" && r.user_id !== user.id) throw new HttpError(403, "Cette optimisation ne vous appartient pas.");
  const result = JSON.parse(gunzipSync(r.result_gz).toString("utf8")) as OptimizationResult;
  return { item: toItem(r), result: { ...result, site: siteOf(r.site), historyId: r.id, version: 0 } };
}

export async function deleteOptimization(user: PublicUser, id: number): Promise<void> {
  const r = await q1<{ user_id: number | null }>(`SELECT user_id FROM optimizations WHERE id = $1`, [id]);
  if (!r) throw new HttpError(404, "Optimisation introuvable.");
  if (user.role !== "admin" && r.user_id !== user.id) throw new HttpError(403, "Cette optimisation ne vous appartient pas.");
  await q(`DELETE FROM optimizations WHERE id = $1`, [id]);
}

/** Suppression groupée (administrateur) : versions du planning supprimées avec (ON DELETE CASCADE). */
export async function deleteOptimizations(user: PublicUser, ids: number[]): Promise<number> {
  if (user.role !== "admin") throw new HttpError(403, "Réservé aux administrateurs.");
  const clean = [...new Set(ids.filter((x) => Number.isInteger(x) && x > 0))].slice(0, 5000);
  if (!clean.length) throw new HttpError(400, "Aucune optimisation sélectionnée.");
  const rows = await q<{ id: number }>(`DELETE FROM optimizations WHERE id = ANY($1::int[]) RETURNING id`, [clean]);
  return rows.length;
}

export interface Dashboard {
  scope: "all" | "mine";
  runs: number;
  vehiclesSaved: number;
  vehiclesBefore: number;
  avgGainPct: number;
  swaps: { jour: number; off: number; reserve: number };
  lastRunAt: string | null;
  series: { id: number; label: string; date: string; before: number; after: number }[];
  recent: HistoryItem[];
  perUser: { name: string; runs: number; saved: number }[];
  perSite: { site: SiteId; runs: number; saved: number; before: number }[];
  users?: { total: number; admins: number; active: number; pendingPassword: number };
}

export async function dashboard(user: PublicUser): Promise<Dashboard> {
  const items = await listOptimizations(user, 1000);
  const runs = items.length;
  const vehiclesBefore = items.reduce((s, i) => s + i.vehiclesBefore, 0);
  const vehiclesSaved = items.reduce((s, i) => s + (i.vehiclesBefore - i.vehiclesAfter), 0);
  const gains = items.filter((i) => i.vehiclesBefore > 0).map((i) => (100 * (i.vehiclesBefore - i.vehiclesAfter)) / i.vehiclesBefore);
  const perUserMap = new Map<string, { runs: number; saved: number }>();
  for (const i of items) {
    const k = i.userName ?? "Compte supprimé";
    const cur = perUserMap.get(k) ?? { runs: 0, saved: 0 };
    cur.runs++;
    cur.saved += i.vehiclesBefore - i.vehiclesAfter;
    perUserMap.set(k, cur);
  }
  const out: Dashboard = {
    scope: user.role === "admin" ? "all" : "mine",
    runs,
    vehiclesSaved,
    vehiclesBefore,
    avgGainPct: gains.length ? gains.reduce((a, b) => a + b, 0) / gains.length : 0,
    swaps: {
      jour: items.reduce((s, i) => s + i.swaps - i.swapsOff - i.swapsReserve, 0),
      off: items.reduce((s, i) => s + i.swapsOff, 0),
      reserve: items.reduce((s, i) => s + i.swapsReserve, 0),
    },
    lastRunAt: items[0]?.createdAt ?? null,
    series: items
      .slice(0, 12)
      .reverse()
      .map((i) => ({ id: i.id, label: i.label, date: i.createdAt, before: i.vehiclesBefore, after: i.vehiclesAfter })),
    recent: items.slice(0, 6),
    perUser: [...perUserMap.entries()].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.saved - a.saved),
    perSite: (Object.keys(SITES) as SiteId[]).map((site) => {
      const l = items.filter((i) => i.site === site);
      return { site, runs: l.length, saved: l.reduce((s, i) => s + i.vehiclesBefore - i.vehiclesAfter, 0), before: l.reduce((s, i) => s + i.vehiclesBefore, 0) };
    }),
  };
  if (user.role === "admin") {
    const u = await q1<{ total: string; admins: string; active: string; pending: string }>(
      `SELECT count(*) AS total, count(*) FILTER (WHERE role = 'admin') AS admins, count(*) FILTER (WHERE active) AS active,
              count(*) FILTER (WHERE must_change_password AND active) AS pending FROM users`
    );
    out.users = { total: Number(u?.total ?? 0), admins: Number(u?.admins ?? 0), active: Number(u?.active ?? 0), pendingPassword: Number(u?.pending ?? 0) };
  }
  return out;
}
