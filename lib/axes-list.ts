// Page « Axes » (liste) : vue lisible d'une table d'axes enregistrée, par axe et par commune.
// Fonctionne pour une version faite sur la carte (ordre des arrêts, temps de trajet) comme pour une table importée.
import { colLabel, isSingleAxes, type AxeCol, type AxesDoc } from "./axes-map";
import type { SiteId } from "./sites";
import type { AxeTable } from "./types";
import { axeKey } from "./util";

export interface ListStop {
  commune: string;
  min?: number; // temps de trajet site <-> commune sur l'axe
  km?: number;
  agents?: number;
}

export interface ListAxe {
  name: string;
  driver?: string;
  stops: ListStop[];
  total?: number; // durée de l'axe (min)
  km?: number;
}

export interface ListColumn {
  header: string; // en-tête de colonne (« Axe 23h », « Axe 21h », « Axe »)
  title: string;
  detail: string; // à quoi sert ce découpage
  axes: ListAxe[];
  outside: string[]; // communes sans axe dans ce découpage
}

export interface ListCommune {
  commune: string;
  axes: Record<string, string>; // en-tête -> axe
  min?: number;
  km?: number;
  changes: boolean; // axe différent d'un découpage à l'autre
}

export interface AxesListData {
  columns: ListColumn[];
  communes: ListCommune[];
  axesCount: number;
}

type ColUse = Record<AxeCol, { waves: string[] }>;
const byName = (a: string, b: string) => a.localeCompare(b, "fr", { numeric: true, sensitivity: "base" });
const r1 = (x: number | null | undefined) => (x == null ? undefined : Math.round(x * 10) / 10);

/** Libellé d'une colonne d'une table importée : « Axe 21h » -> découpage 21h ; une seule colonne -> axe unique. */
function headerLabel(site: SiteId, header: string, nCols: number, use: ColUse): { title: string; detail: string } {
  const k = axeKey(header);
  if (nCols === 1) return { title: header, detail: "une seule colonne : le même axe sert à toutes les vagues (matin et soir)" };
  if (k === "21h" || k === "23h") {
    if (isSingleAxes(site)) return { title: header, detail: "table à deux colonnes importée pour un site à axe unique" };
    return colLabel(site, k, use);
  }
  return { title: header, detail: "colonne d'axe sans heure : utilisée quand aucune autre colonne ne correspond à la vague" };
}

function fromDoc(doc: AxesDoc, use: ColUse, table: AxeTable): ListColumn[] {
  const cols: AxeCol[] = isSingleAxes(doc.site) ? ["23h"] : ["23h", "21h"];
  return cols.flatMap((col, ci) => {
    const plan = doc.plans[col];
    if (!plan) return [];
    const header = table.axeColumns[ci] ?? col;
    const inAxe = new Set(plan.axes.flatMap((a) => a.stops));
    return [
      {
        header,
        ...colLabel(doc.site, col, use),
        axes: plan.axes
          .filter((a) => a.stops.length)
          .map((a) => ({
            name: a.name,
            driver: a.driver,
            total: Math.round(a.total),
            km: r1(a.km),
            stops: a.stops.map((s, pos) => ({ commune: doc.points[s].key, min: Math.round(a.times[pos]), km: r1(doc.pointKm[s]), agents: doc.points[s].agents || undefined })),
          })),
        outside: doc.points.filter((_, i) => !inAxe.has(i)).map((p) => p.key).sort(byName),
      },
    ];
  });
}

function fromTable(site: SiteId, table: AxeTable, use: ColUse): ListColumn[] {
  return table.axeColumns.map((header) => {
    const groups = new Map<string, ListAxe>();
    const outside: string[] = [];
    for (const r of table.rows) {
      const axe = r.axes[header];
      if (!axe) {
        outside.push(r.commune);
        continue;
      }
      if (!groups.has(axe)) groups.set(axe, { name: axe, stops: [] });
      const g = groups.get(axe)!;
      if (!g.driver && r.chauffeurs[header]) g.driver = r.chauffeurs[header];
      g.stops.push({ commune: r.commune, min: r.duree, km: r.distance });
    }
    const axes = [...groups.values()].sort((a, b) => byName(a.name, b.name));
    for (const a of axes) {
      a.stops.sort((x, y) => (x.min ?? 1e9) - (y.min ?? 1e9) || byName(x.commune, y.commune));
      const mins = a.stops.map((s) => s.min).filter((m): m is number => m != null);
      if (mins.length) a.total = Math.max(...mins);
    }
    return { header, ...headerLabel(site, header, table.axeColumns.length, use), axes, outside: outside.sort(byName) };
  });
}

export function buildAxesList(site: SiteId, table: AxeTable, doc: AxesDoc | null, use: ColUse): AxesListData {
  const columns = doc ? fromDoc(doc, use, table) : fromTable(site, table, use);
  const communes = table.rows
    .map((r) => {
      const vals = table.axeColumns.map((c) => r.axes[c]).filter(Boolean);
      return { commune: r.commune, axes: r.axes, min: r.duree, km: r.distance, changes: new Set(vals).size > 1 };
    })
    .sort((a, b) => byName(a.commune, b.commune));
  // communes hors axe partout (versions carte) : listées aussi, sans axe
  const known = new Set(communes.map((c) => c.commune));
  for (const c of columns) for (const o of c.outside) if (!known.has(o)) (known.add(o), communes.push({ commune: o, axes: {}, min: undefined, km: undefined, changes: false }));
  communes.sort((a, b) => byName(a.commune, b.commune));
  return { columns, communes, axesCount: columns.reduce((s, c) => s + c.axes.length, 0) };
}
