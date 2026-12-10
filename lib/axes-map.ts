// Page « Axes » : types partagés (serveur + client) et conversion en table d'axes pour l'optimiseur.
// Deux découpages par site, un par colonne d'axe lue par l'optimiseur : « Axe 23h » et « Axe 21h »
// Site à axe unique (SIRIUS) : un seul découpage, stocké sous la clé "23h", colonne « Axe », valable matin et soir.
import type { AxeTable, Settings } from "./types";
import { SITES, type SiteId } from "./sites";

export type AxeCol = "23h" | "21h";
export const AXE_COLS: AxeCol[] = ["23h", "21h"];
export const AXE_COL_HEADER: Record<AxeCol, string> = { "23h": "Axe 23h", "21h": "Axe 21h" };

export const isSingleAxes = (site: SiteId) => SITES[site].axesMode === "single";

/** Découpages du site : les deux colonnes, ou une seule (clé "23h") pour un site à axe unique. */
export function axeColsFor(site: SiteId): AxeCol[] {
  return isSingleAxes(site) ? ["23h"] : AXE_COLS;
}

/** En-tête de colonne dans la table d'axes (Excel, optimiseur). */
export function colHeader(site: SiteId, col: AxeCol): string {
  return isSingleAxes(site) ? "Axe" : AXE_COL_HEADER[col];
}

/** Libellé lisible d'un découpage : à quoi il sert. */
export function colLabel(site: SiteId, col: AxeCol, use: Record<AxeCol, { waves: string[] }>): { title: string; detail: string } {
  if (isSingleAxes(site)) return { title: "Axes du site", detail: "un seul découpage, le même axe pour le ramassage du matin et le remisage du soir" };
  const w = use[col].waves;
  return { title: AXE_COL_HEADER[col], detail: w.length ? `utilisé pour : ${w.join(", ")}` : "utilisé par aucune vague (réglages du site)" };
}

export type GeoStatus = "found" | "approx" | "none" | "manual" | "file" | "saved" | "gazetteer";
export const GEO_STATUS_LABEL: Record<GeoStatus, string> = {
  found: "trouvé",
  approx: "approximatif",
  none: "à placer",
  manual: "placé à la main",
  file: "coordonnées du fichier",
  saved: "position enregistrée",
  gazetteer: "fokontany (répertoire officiel)",
};

export interface MapPoint {
  key: string; // commune / quartier tel qu'écrit dans les fichiers (clé de la table d'axes)
  lat: number | null;
  lon: number | null;
  status: GeoStatus;
  agents: number; // nombre d'agents rattachés (équilibrage)
  hints: string[]; // adresses / points de remisage cités (aide au placement)
  place?: string; // lieu reconnu dans le répertoire des fokontany (« Andraharo (fokontany, 6e Arrondissement) »)
}

export interface AxesConfig {
  vehicles: number;
  maxDurationMin: number;
  maxDetourMin: number;
  drivers: string[]; // un nom par axe (facultatif)
}

export interface AxesSettings {
  site: { lat: number; lon: number };
  traffic: number; // coefficient appliqué aux durées OSRM (route libre)
  configs: Record<AxeCol, AxesConfig>;
}

export interface PlannedAxe {
  name: string; // « Axe 1 »
  driver?: string;
  stops: number[]; // index dans AxesDoc.points, du site vers l'extérieur
  total: number;
  times: number[];
  detours: number[];
  overDuration: boolean;
  overDetour: boolean[];
  km: number;
  geometry: [number, number][]; // [lat, lon]
}

export interface AxesPlan {
  direction: "ramassage" | "remisage";
  axes: PlannedAxe[];
  outside: { index: number; reason: string }[];
}

export interface AxesDoc {
  site: SiteId;
  settings: AxesSettings;
  points: MapPoint[];
  plans: Record<AxeCol, AxesPlan | null>;
  pointKm: (number | null)[]; // distance routière site -> point
  source: "osrm" | "routes" | "estimation";
  computedAt: string;
}

/** Vagues qui utilisent chaque colonne d'axe, et sens du trajet à optimiser pour cette colonne. */
export function columnUse(s: Pick<Settings, "pickupHours" | "dropHours" | "axe21Waves">): Record<AxeCol, { waves: string[]; direction: "ramassage" | "remisage" }> {
  const out = {} as Record<AxeCol, { waves: string[]; direction: "ramassage" | "remisage" }>;
  for (const col of AXE_COLS) {
    const uses = (h: number) => (col === "21h") === s.axe21Waves.includes(h);
    const pick = s.pickupHours.filter(uses);
    const drop = s.dropHours.filter(uses);
    const waves = [...pick.map((h) => `ramassage ${h}h`), ...drop.map((h) => `remisage ${h}h`)];
    // sens du trajet : remisage dès qu'une vague de remisage utilise la colonne (cas le plus fréquent)
    out[col] = { waves, direction: drop.length ? "remisage" : "ramassage" };
  }
  return out;
}

export const defaultConfig = (vehicles = 5): AxesConfig => ({ vehicles, maxDurationMin: 60, maxDetourMin: 10, drivers: [] });

/** Table d'axes lue par l'optimiseur (même format qu'une feuille « Axes » importée). */
export function toAxeTable(doc: AxesDoc, label: string): AxeTable {
  const rows: AxeTable["rows"] = [];
  const cols = axeColsFor(doc.site);
  const axeOf: Record<AxeCol, Map<number, { axe: PlannedAxe; pos: number }>> = { "23h": new Map(), "21h": new Map() };
  for (const col of cols) doc.plans[col]?.axes.forEach((a) => a.stops.forEach((s, pos) => axeOf[col].set(s, { axe: a, pos })));
  doc.points.forEach((p, i) => {
    const axes: Record<string, string> = {};
    const chauffeurs: Record<string, string> = {};
    let duree: number | undefined;
    for (const col of cols) {
      const hit = axeOf[col].get(i);
      if (!hit) continue;
      const h = colHeader(doc.site, col);
      axes[h] = hit.axe.name;
      if (hit.axe.driver) chauffeurs[h] = hit.axe.driver;
      // durée : temps de trajet de l'agent sur l'axe du soir (« Axe 21h ») de préférence
      if (duree === undefined || col === "21h") duree = Math.round(hit.axe.times[hit.pos]);
    }
    if (!Object.keys(axes).length) return;
    const km = doc.pointKm[i];
    rows.push({ commune: p.key, axes, chauffeurs, duree, distance: km == null ? undefined : Math.round(km * 10) / 10 });
  });
  return { sheet: label, file: "Axes enregistrés (page Axes)", rows, axeColumns: cols.map((c) => colHeader(doc.site, c)) };
}

/** Points sans axe dans au moins un découpage (à corriger avant d'enregistrer). */
export function unassigned(doc: AxesDoc): Record<AxeCol, number[]> {
  const out: Record<AxeCol, number[]> = { "23h": [], "21h": [] };
  for (const col of axeColsFor(doc.site)) {
    const plan = doc.plans[col];
    if (!plan) continue;
    const inAxe = new Set(plan.axes.flatMap((a) => a.stops));
    doc.points.forEach((_, i) => !inAxe.has(i) && out[col].push(i));
  }
  return out;
}
