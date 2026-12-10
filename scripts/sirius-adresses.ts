// Liste des agents SIRIUS avec leur commune / adresse, prête à déposer sur la page « Axes (carte) ».
// Les agents viennent de la liste SIRIUS (feuilles MAJ et Feuil1). Leurs adresses sont cherchées dans la
// grande liste (fichier WFM : Planning du jour, Adresses à confirmer, Pas d'adresse, Planning),
// puis dans Personnes-par-fonction, puis dans la liste SIRIUS elle-même (colonne QUARTIER).
// Usage : npx tsx scripts/sirius-adresses.ts [sortie.xlsx]
// Les fichiers lus et produits restent dans docs/ (hors git : données réelles).
import fs from "fs";
import path from "path";
import ExcelJS from "exceljs";
import * as XLSX from "xlsx";
import { readPoints } from "../lib/axes-input";
import { lookupPlace } from "../lib/geo/gazetteer";
import { SITES } from "../lib/sites";
import { isBlank, norm, normMatricule, str } from "../lib/util";

const DOCS = path.join(__dirname, "..", "docs");
const SIRIUS = path.join(DOCS, "LISTE_CSA_BO_MVOLA_SHIFTE_SIRUIS_2026.xlsx");
const WFM = path.join(DOCS, "[WFM] Gestion transport_Version_finale.xlsx");
const PPF = path.join(DOCS, "Personnes-par-fonction.xlsx");
const OUT = process.argv[2] || path.join(DOCS, "fichiers-test", "axes-carte", "sirius-agents-adresses.xlsx");

type Rows = unknown[][];
const sheet = (wb: XLSX.WorkBook, name: string): Rows => (wb.Sheets[name] ? XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, raw: true, defval: null }) : []);
const clean = (v: unknown) => {
  const s = str(v).replace(/\s+/g, " ").trim();
  return !s || isBlank(s) || s === "#N/A" || s === "-" ? "" : s;
};

interface Addr {
  commune: string; // Commune/Fokotany/Repère map
  quartier: string;
  remisage: string; // point de remisage / lieu / adresse
  source: string;
}

/** Lit une feuille « par en-têtes » : renvoie les adresses par matricule et par nom. */
function collect(rows: Rows, label: string, byMat: Map<string, Addr[]>, byName: Map<string, Addr[]>) {
  for (let h = 0; h < Math.min(rows.length, 6); h++) {
    const head = (rows[h] || []).map(norm);
    const mat = head.findIndex((n) => n === "matricule");
    if (mat < 0) continue;
    const find = (f: (n: string) => boolean) => head.findIndex((n) => !!n && f(n));
    const nom = find((n) => n.startsWith("nom"));
    const com = find((n) => n.startsWith("commune"));
    const qua = find((n) => n === "quartier");
    const rem = find((n) => n.includes("point de remisage") || n.includes("lieu de remisage") || n === "repere" || n.startsWith("adresse"));
    if (com < 0 && qua < 0 && rem < 0) return;
    for (let r = h + 1; r < rows.length; r++) {
      const row = rows[r] || [];
      const a: Addr = { commune: com >= 0 ? clean(row[com]) : "", quartier: qua >= 0 ? clean(row[qua]) : "", remisage: rem >= 0 ? clean(row[rem]) : "", source: label };
      if (!a.commune && !a.quartier && !a.remisage) continue;
      const m = normMatricule(row[mat]);
      if (m) byMat.set(m, [...(byMat.get(m) ?? []), a]);
      const n = nom >= 0 ? norm(row[nom]) : "";
      if (n) byName.set(n, [...(byName.get(n) ?? []), a]);
    }
    return;
  }
}

async function main() {
  const sir = XLSX.read(fs.readFileSync(SIRIUS), { type: "buffer" });
  const wfm = XLSX.read(fs.readFileSync(WFM), { type: "buffer" });
  const ppf = fs.existsSync(PPF) ? XLSX.read(fs.readFileSync(PPF), { type: "buffer" }) : null;

  // 1) agents SIRIUS : MAJ (fonction) + Feuil1 (shift, quartier, point de remisage)
  const agents = new Map<string, { mat: string; nom: string; fonction: string; shift: string; own: Addr | null }>();
  const maj = sheet(sir, "MAJ");
  for (const row of maj.slice(1)) {
    const mat = normMatricule(row[0]);
    if (mat) agents.set(mat, { mat, nom: clean(row[1]), fonction: clean(row[2]), shift: "", own: null });
  }
  const f1 = sheet(sir, "Feuil1");
  const h1 = f1.findIndex((r) => (r || []).some((v) => norm(v) === "matricule"));
  const head1 = (f1[h1] || []).map(norm);
  const c = (n: string) => head1.indexOf(n);
  for (const row of f1.slice(h1 + 1)) {
    const mat = normMatricule(row[c("matricule")]);
    if (!mat) continue;
    const a = agents.get(mat) ?? { mat, nom: clean(row[c("nom & prenom")]), fonction: "", shift: "", own: null };
    a.shift = clean(row[c("shift")]);
    const q = clean(row[c("quartier")]);
    const p = clean(row[c("point de remisage/ramassage")]);
    if (q || p) a.own = { commune: "", quartier: q, remisage: p, source: "Liste SIRIUS (QUARTIER)" };
    agents.set(mat, a);
  }

  // 2) grande liste et autres sources, par ordre de confiance
  const byMat = new Map<string, Addr[]>();
  const byName = new Map<string, Addr[]>();
  collect(sheet(wfm, "Planning du jour").slice(1), "WFM › Planning du jour", byMat, byName); // ligne 0 = titres de groupe
  collect(sheet(wfm, "Adresses à confirmer"), "WFM › Adresses à confirmer", byMat, byName);
  collect(sheet(wfm, "Pas dadresse"), "WFM › Pas d'adresse", byMat, byName);
  if (ppf) collect(sheet(ppf, "Liste à plat"), "Personnes-par-fonction", byMat, byName);
  collect(sheet(wfm, "Planning").slice(1), "WFM › Planning (lieu de remisage)", byMat, byName);

  // 3) une ligne par agent : meilleure adresse trouvée
  const site = SITES.sirius.coords;
  const lines = [...agents.values()].sort((a, b) => a.nom.localeCompare(b.nom, "fr")).map((a) => {
    const found = [...(byMat.get(a.mat) ?? []), ...(byMat.has(a.mat) ? [] : byName.get(norm(a.nom)) ?? [])];
    const viaName = !byMat.has(a.mat) && found.length > 0;
    const best = found.find((x) => x.commune) ?? found.find((x) => x.quartier) ?? found[0] ?? null;
    const merged: Addr = {
      commune: best?.commune || found.find((x) => x.commune)?.commune || "",
      quartier: best?.quartier || found.find((x) => x.quartier)?.quartier || a.own?.quartier || "",
      remisage: best?.remisage || found.find((x) => x.remisage)?.remisage || a.own?.remisage || "",
      source: best ? best.source + (viaName ? " (par le nom)" : "") : a.own ? a.own.source : "",
    };
    // contrôle : le lieu reconnu dans le répertoire des fokontany
    const texts = [merged.commune, merged.quartier, merged.remisage].filter(Boolean);
    const place = texts.length ? lookupPlace(texts, site) : null;
    const notes: string[] = [];
    if (!best && !a.own) notes.push("aucune adresse trouvée");
    else if (!best) notes.push("absent de la grande liste : quartier de la liste SIRIUS");
    if (viaName) notes.push("retrouvé par le nom (matricule absent de la grande liste)");
    // désaccord seulement si l'adresse de la liste SIRIUS ne cite ni le quartier ni la commune de la grande liste
    const own = a.own?.quartier ? ` ${norm(a.own.quartier)} ` : "";
    const cites = (v: string) => !!v && own.includes(` ${norm(v.split(" - ")[0])} `);
    if (best && own && !cites(merged.quartier) && !cites(merged.commune)) notes.push(`adresse différente dans la liste SIRIUS : « ${a.own!.quartier} » (à confirmer)`);
    if (texts.length && !place) notes.push("lieu non reconnu : à placer à la main sur la carte");
    return { ...a, addr: merged, place: place?.label ?? "", notes };
  });

  // 4) classeur : la feuille « Agents » se dépose telle quelle sur la page « Axes (carte) »
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Agents SIRIUS");
  ws.addRow(["Matricule", "Nom et prénom", "Fonction", "Shift", "Commune/Fokotany/Repère map", "Quartier", "Point de remisage", "Lieu reconnu (fokontany)", "Source de l'adresse", "À vérifier"]);
  ws.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  ws.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF4338CA" } };
  [12, 38, 30, 7, 40, 22, 40, 40, 34, 60].forEach((w, i) => (ws.getColumn(i + 1).width = w));
  for (const l of lines) {
    const row = ws.addRow([l.mat, l.nom, l.fonction, l.shift, l.addr.commune, l.addr.quartier, l.addr.remisage, l.place, l.addr.source, l.notes.join(" ; ")]);
    if (l.notes.length) row.getCell(10).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFEF3C7" } };
  }
  ws.views = [{ state: "frozen", ySplit: 1 }];
  ws.autoFilter = { from: "A1", to: "J1" };
  const info = wb.addWorksheet("LISEZ-MOI");
  info.getColumn(1).width = 120;
  [
    "Agents SIRIUS (Galaxie Andraharo) avec leur commune / adresse, pour créer les axes sur la page « Axes (carte) ».",
    "Agents : liste SIRIUS (feuilles MAJ et Feuil1). Adresses, par ordre de priorité : WFM › Planning du jour, WFM › Adresses à confirmer, WFM › Pas d'adresse, Personnes-par-fonction, WFM › Planning ; à défaut, la colonne QUARTIER de la liste SIRIUS.",
    "Sur la carte, un point = une valeur de « Commune/Fokotany/Repère map » (ou du Quartier si la commune est vide). Le point de remisage aide au placement.",
    "Colonne « À vérifier » : agents sans adresse, adresses en désaccord, lieux non reconnus (à placer d'un clic sur la carte).",
    "Données personnelles : ne pas diffuser.",
  ].forEach((t, i) => (info.getCell(i + 1, 1).value = t));
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  const buf = Buffer.from((await wb.xlsx.writeBuffer()) as ArrayBuffer);
  fs.writeFileSync(OUT, buf);

  // 5) bilan, et contrôle par la même lecture que la page carte
  const n = lines.length;
  const withAddr = lines.filter((l) => l.addr.commune || l.addr.quartier || l.addr.remisage).length;
  const fromBig = lines.filter((l) => l.addr.source && !l.addr.source.startsWith("Liste SIRIUS")).length;
  const recognized = lines.filter((l) => l.place).length;
  const pts = readPoints([{ name: path.basename(OUT), buffer: buf }]).points;
  const placed = pts.filter((p) => lookupPlace([p.key, ...p.hints], site)).length;
  console.log(`Écrit : ${OUT}`);
  console.log(`${n} agents SIRIUS · ${withAddr} avec une adresse (${fromBig} trouvées dans la grande liste) · ${recognized} lieux reconnus`);
  console.log(`Sur la carte : ${pts.length} points (quartiers), ${placed} placés automatiquement, ${pts.length - placed} à placer à la main`);
  const bySrc = new Map<string, number>();
  for (const l of lines) bySrc.set(l.addr.source || "(aucune)", (bySrc.get(l.addr.source || "(aucune)") ?? 0) + 1);
  console.log("Sources :", [...bySrc].map(([k, v]) => `${k} ${v}`).join(" | "));
  const todo = lines.filter((l) => l.notes.length);
  if (todo.length) console.log(`À vérifier (${todo.length}) :\n` + todo.map((l) => `  ${l.mat} — ${l.notes.join(" ; ")}`).join("\n"));
}
main().catch((e) => { console.error(e); process.exit(1); });
