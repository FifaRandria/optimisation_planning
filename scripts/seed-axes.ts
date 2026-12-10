// Prépare la table d'axes initiale d'un site : extrait la table d'axes d'un classeur (ex. le fichier WFM)
// et l'écrit dans map-data/axes/<site>.xlsx (hors git : données réelles).
// Au premier affichage, un site sans aucune version d'axes charge ce fichier automatiquement.
// Usage : npx tsx scripts/seed-axes.ts <site> <classeur.xlsx>
import fs from "fs";
import path from "path";
import { parseWorkbooks } from "../lib/parse";
import { axesTableWorkbook } from "../lib/templates";
import { isSiteId, SITES } from "../lib/sites";

async function main() {
  const [site, file] = process.argv.slice(2);
  if (!isSiteId(site) || !file) throw new Error("Usage : npx tsx scripts/seed-axes.ts <connecteo|sirius> <classeur.xlsx>");
  const table = parseWorkbooks([{ name: path.basename(file), buffer: fs.readFileSync(file) }]).axes;
  if (!table?.rows.length) throw new Error("Aucune table d'axes trouvée dans ce classeur.");
  const out = path.join(process.env.AXES_SEED_DIR || path.join("map-data", "axes"), `${site}.xlsx`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, await axesTableWorkbook({ ...table, sheet: "Axes" }, `${SITES[site].name} · ${SITES[site].place}`));
  console.log(`${out} : ${table.rows.length} communes, colonnes ${table.axeColumns.join(", ")} (lu dans ${table.file} / ${table.sheet})`);
}
main().catch((e) => { console.error(e.message); process.exit(1); });
