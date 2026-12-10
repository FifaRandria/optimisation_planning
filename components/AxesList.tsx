"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState } from "react";
import { buildAxesList, type AxesListData } from "@/lib/axes-list";
import type { AxeCol } from "@/lib/axes-map";
import type { AxesVersion } from "@/lib/server/axis-tables";
import { SITES, type SiteId } from "@/lib/sites";
import type { AxeTable } from "@/lib/types";
import { norm } from "@/lib/util";
import { IconAlert, IconCheck, IconDownload, IconInfo, IconMap, IconSearch, IconSliders, IconTrash, IconUpload, IconX } from "./Icons";
import { axeColor } from "./axes-colors";

type ColUse = Record<AxeCol, { waves: string[]; direction: "ramassage" | "remisage" }>;

interface Props {
  site: SiteId;
  isAdmin: boolean;
  version: AxesVersion | null;
  data: AxesListData | null; // vue calculée côté serveur (temps de trajet de la carte s'il y en a)
  table: AxeTable | null; // table active, point de départ des modifications
  use: ColUse;
}

type View = "axes" | "communes";
type Row = AxeTable["rows"][number];

const KIND_LABEL: Record<AxesVersion["kind"], { label: string; cls: string }> = {
  carte: { label: "créée sur la carte", cls: "ok" },
  import: { label: "importée (Excel)", cls: "indigo" },
  liste: { label: "modifiée sur cette page", cls: "pickup" },
};

const fmtDate = (iso: string) => new Date(iso).toLocaleString("fr-FR", { day: "2-digit", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Indian/Antananarivo" });
const plural = (n: number, w: string) => `${n} ${w}${n > 1 ? "s" : ""}`;
const byName = (a: string, b: string) => a.localeCompare(b, "fr", { numeric: true, sensitivity: "base" });
const axeNum = (name: string) => {
  const m = name.match(/(\d+)/);
  return m ? parseInt(m[1], 10) : 0;
};
/** Couleur stable d'un axe d'après son numéro (« Axe 3 » -> 3e couleur), comme sur la carte. */
const colorOf = (name: string) => axeColor(Math.max(0, axeNum(name) - 1));
const DELETE = "__delete__";
const NONE = "";

export default function AxesList({ site, isAdmin, version, data, table, use }: Props) {
  const router = useRouter();
  const S = SITES[site];
  const [view, setView] = useState<View>("axes");
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // ---- modification ----------------------------------------------------------
  const [draft, setDraft] = useState<AxeTable | null>(null); // non nul = mode modification
  const [extraAxes, setExtraAxes] = useState<Record<string, string[]>>({}); // axes créés, encore vides
  const [changes, setChanges] = useState(0);
  const [comment, setComment] = useState("");
  const [addText, setAddText] = useState<Record<string, string>>({}); // champ « ajouter une commune » par axe
  const [newRow, setNewRow] = useState<{ commune: string; axes: Record<string, string>; duree: string }>({ commune: "", axes: {}, duree: "" });
  const editing = draft !== null;

  const emptyTable = (): AxeTable => ({ sheet: "Axes", file: "Table du site (page Axes)", rows: [], axeColumns: S.axesMode === "single" ? ["Axe"] : ["Axe 23h", "Axe 21h"] });

  function startEdit() {
    const t = structuredClone(table ?? emptyTable());
    // communes « hors axe » d'une version faite sur la carte : gardées dans la liste, sans axe
    const known = new Set(t.rows.map((r) => norm(r.commune)));
    for (const c of data?.communes ?? []) if (!known.has(norm(c.commune))) t.rows.push({ commune: c.commune, axes: {}, chauffeurs: {} });
    setDraft(t);
    setExtraAxes({});
    setChanges(0);
    setComment("");
    setMsg(null);
  }
  function cancelEdit() {
    if (changes && !confirm(`Abandonner ${plural(changes, "modification")} non enregistrée(s) ?`)) return;
    setDraft(null);
    setChanges(0);
  }
  /** Applique une modification à la table en cours. */
  function edit(fn: (rows: Row[]) => Row[] | void) {
    setDraft((d) => {
      if (!d) return d;
      const rows = d.rows.map((r) => ({ ...r, axes: { ...r.axes }, chauffeurs: { ...r.chauffeurs } }));
      const out = fn(rows);
      return { ...d, rows: out ?? rows };
    });
    setChanges((c) => c + 1);
    setMsg(null);
  }

  const axesOf = (col: string): string[] => {
    const set = new Set<string>(extraAxes[col] ?? []);
    for (const r of draft?.rows ?? []) if (r.axes[col]) set.add(r.axes[col]);
    return [...set].sort(byName);
  };
  const driverOf = (col: string, axe: string) => draft?.rows.find((r) => r.axes[col] === axe && r.chauffeurs[col])?.chauffeurs[col] ?? "";

  function setAxe(commune: string, col: string, axe: string) {
    if (axe === DELETE) return removeCommune(commune);
    edit((rows) => {
      const r = rows.find((x) => x.commune === commune);
      if (!r) return;
      if (axe === NONE) {
        delete r.axes[col];
        delete r.chauffeurs[col];
      } else {
        r.axes[col] = axe;
        const d = driverOf(col, axe);
        if (d) r.chauffeurs[col] = d;
        else delete r.chauffeurs[col];
      }
    });
  }
  function removeCommune(commune: string) {
    if (!confirm(`Supprimer la commune « ${commune} » de la table ? Ses agents n'auront plus d'axe.`)) return;
    edit((rows) => rows.filter((r) => r.commune !== commune));
  }
  function addCommuneToAxe(col: string, axe: string) {
    const key = `${col}|${axe}`;
    const name = (addText[key] ?? "").replace(/\s+/g, " ").trim();
    if (!name) return;
    const existing = draft?.rows.find((r) => norm(r.commune) === norm(name));
    if (existing?.axes[col] === axe) {
      setMsg({ kind: "err", text: `« ${existing.commune} » est déjà dans ${axe}.` });
      return;
    }
    edit((rows) => {
      const d = driverOf(col, axe);
      const r = rows.find((x) => norm(x.commune) === norm(name));
      if (r) {
        r.axes[col] = axe;
        if (d) r.chauffeurs[col] = d;
      } else rows.push({ commune: name, axes: { [col]: axe }, chauffeurs: d ? { [col]: d } : {} });
    });
    setAddText((t) => ({ ...t, [key]: "" }));
    if (!existing && draft && draft.axeColumns.length > 1)
      setMsg({ kind: "ok", text: `« ${name} » ajoutée dans ${axe} (« ${col} »). Donnez-lui aussi un axe dans l'autre colonne (vue « Par commune » ou liste « sans axe »).` });
  }
  function setDriver(col: string, axe: string, driver: string) {
    edit((rows) => {
      for (const r of rows) if (r.axes[col] === axe) driver.trim() ? (r.chauffeurs[col] = driver) : delete r.chauffeurs[col];
    });
  }
  function addAxe(col: string) {
    const used = axesOf(col);
    const n = Math.max(0, ...used.map(axeNum)) + 1;
    setExtraAxes((x) => ({ ...x, [col]: [...(x[col] ?? []), `Axe ${n}`] }));
    setChanges((c) => c + 1);
  }
  function deleteAxe(col: string, axe: string, count: number) {
    if (count && !confirm(`Supprimer ${axe}${draft && draft.axeColumns.length > 1 ? ` de « ${col} »` : ""} ? Ses ${plural(count, "commune")} passeront « sans axe » (elles restent dans la liste et peuvent être replacées).`)) return;
    setExtraAxes((x) => ({ ...x, [col]: (x[col] ?? []).filter((a) => a !== axe) }));
    edit((rows) => {
      for (const r of rows)
        if (r.axes[col] === axe) {
          delete r.axes[col];
          delete r.chauffeurs[col];
        }
    });
  }
  function setNum(commune: string, field: "duree" | "distance", v: string) {
    edit((rows) => {
      const r = rows.find((x) => x.commune === commune);
      if (!r) return;
      const n = Number(v.replace(",", "."));
      r[field] = v.trim() === "" || !Number.isFinite(n) ? undefined : n;
    });
  }
  function addRow() {
    const name = newRow.commune.replace(/\s+/g, " ").trim();
    if (!name) return;
    if (draft?.rows.some((r) => norm(r.commune) === norm(name))) {
      setMsg({ kind: "err", text: `« ${name} » est déjà dans la table.` });
      return;
    }
    edit((rows) => {
      const axes: Record<string, string> = {};
      const chauffeurs: Record<string, string> = {};
      for (const c of draft!.axeColumns)
        if (newRow.axes[c]) {
          axes[c] = newRow.axes[c];
          const d = driverOf(c, newRow.axes[c]);
          if (d) chauffeurs[c] = d;
        }
      const n = Number(newRow.duree.replace(",", "."));
      rows.push({ commune: name, axes, chauffeurs, duree: newRow.duree.trim() && Number.isFinite(n) ? n : undefined });
    });
    setNewRow({ commune: "", axes: {}, duree: "" });
  }

  async function save() {
    if (!draft) return;
    setBusy("Enregistrement…");
    setMsg(null);
    try {
      const res = await fetch(`/api/axes/${site}/table`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ table: draft, comment }) });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || "Enregistrement impossible.");
      setDraft(null);
      setChanges(0);
      setMsg({ kind: "ok", text: `Table enregistrée (${plural(j.rows, "commune")}). Elle sert dès maintenant à toutes les optimisations de ${S.name}.` });
      router.refresh();
    } catch (e) {
      setMsg({ kind: "err", text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function importFile(files: FileList | null) {
    if (!files?.length) return;
    setBusy("Import…");
    setMsg(null);
    try {
      const fd = new FormData();
      for (const f of Array.from(files)) fd.append("files", f);
      const res = await fetch(`/api/axes/${site}/import`, { method: "POST", body: fd });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || "Import impossible.");
      setMsg({ kind: "ok", text: `Table importée : ${plural(j.rows, "commune")}, colonnes ${j.columns.map((c: string) => `« ${c} »`).join(", ")}. Elle est maintenant la table de ${S.name}.` });
      router.refresh();
    } catch (e) {
      setMsg({ kind: "err", text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  // ---- données affichées -------------------------------------------------------
  const shown: AxesListData | null = useMemo(() => {
    if (!draft) return data;
    const d = buildAxesList(site, draft, null, use);
    // axes créés mais encore vides
    for (const c of d.columns) for (const a of extraAxes[c.header] ?? []) if (!c.axes.some((x) => x.name === a)) c.axes.push({ name: a, stops: [] });
    for (const c of d.columns) c.axes.sort((a, b) => byName(a.name, b.name));
    d.axesCount = d.columns.reduce((s, c) => s + c.axes.length, 0);
    return d;
  }, [draft, data, extraAxes, site, use]);

  const nq = norm(q);
  const match = (s: string) => !nq || norm(s).includes(nq);

  const importBtn = isAdmin && !editing && (
    <>
      <button className="btn small" onClick={() => inputRef.current?.click()} disabled={!!busy} title="Fichier Excel : colonne Commune + colonnes « Axe … ». Remplace la table du site (l'ancienne reste dans l'historique).">
        <IconUpload size={14} />Importer un Excel
      </button>
      <input ref={inputRef} type="file" accept=".xlsx,.xlsm,.xls" hidden onChange={(e) => { importFile(e.target.files); e.target.value = ""; }} />
    </>
  );
  const editBtn = isAdmin && !editing && (
    <button className="btn small primary" onClick={startEdit}><IconSliders size={14} />{table ? "Modifier les axes" : "Créer la table à la main"}</button>
  );
  const mapBtn = isAdmin && !editing && (
    <Link className="btn small" href={`/admin/axes?site=${site}`}><IconMap size={14} />{table ? "Refaire sur la carte" : "Créer sur la carte"}</Link>
  );
  const notice = msg && <div className={`callout ${msg.kind === "ok" ? "ok" : "err"}`}>{msg.kind === "err" ? <IconAlert size={15} /> : <IconCheck size={15} />}<span>{msg.text}</span></div>;

  if (!shown) {
    return (
      <div className="card axl-empty">
        <IconMap size={28} />
        <h2>Aucun axe enregistré pour {S.name}</h2>
        <p className="muted">
          {S.axesMode === "single"
            ? `${S.name} a un seul découpage : le même axe sert au ramassage du matin et au remisage du soir. Créez les axes sur la carte à partir de la liste des agents, saisissez-les à la main, ou importez un Excel.`
            : `Saisissez les axes de ${S.name} à la main, importez sa table Excel, ou créez-les sur la carte.`}
        </p>
        <div className="row-actions">{editBtn}{mapBtn}{importBtn}</div>
        {!isAdmin && <p className="muted small">Seul un administrateur peut créer les axes.</p>}
        {notice}
      </div>
    );
  }

  const single = shown.columns.length === 1;
  const headers = shown.columns.map((c) => c.header);
  const rowsForTable = editing ? draft!.rows : null;
  const communes = shown.communes.filter((c) => match(c.commune) || Object.values(c.axes).some(match));
  const changing = shown.communes.filter((c) => c.changes).length;
  const allCommunes = editing ? draft!.rows.map((r) => r.commune).sort(byName) : [];

  const axeSelect = (commune: string, col: string, value: string, withDelete: boolean) => (
    <select className="select small axl-sel" value={value} onChange={(e) => setAxe(commune, col, e.target.value)} aria-label={`Axe de ${commune}${single ? "" : ` (${col})`}`}>
      {axesOf(col).map((a) => <option key={a} value={a}>{a}</option>)}
      <option value={NONE}>— sans axe —</option>
      {withDelete && <option value={DELETE}>✕ supprimer la commune</option>}
    </select>
  );

  return (
    <>
      <datalist id="axl-communes">{allCommunes.map((c) => <option key={c} value={c} />)}</datalist>

      <div className="card axl-head">
        <div className="axl-meta">
          <div>
            <div className="axl-title">
              {editing ? `Modification des axes de ${S.name}` : `Axes de ${S.name}`}
              {!editing && version && <span className={"badge " + KIND_LABEL[version.kind].cls}>{KIND_LABEL[version.kind].label}</span>}
              {editing && <span className="badge warn">{changes ? `${plural(changes, "modification")} non enregistrée(s)` : "aucune modification"}</span>}
            </div>
            {!editing && version && (
              <p className="muted small">
                Version du {fmtDate(version.createdAt)}{version.userName ? ` · ${version.userName}` : ""}{version.comment ? ` · « ${version.comment} »` : ""} · utilisée automatiquement par chaque optimisation de {S.name}
              </p>
            )}
            {editing && <p className="muted small">Déplacez une commune avec la liste déroulante, ajoutez-en dans un axe, créez ou supprimez des axes. Rien n'est appliqué avant « Enregistrer ».</p>}
          </div>
          <div className="axl-stats">
            <span><b>{shown.axesCount}</b> {single ? "axes" : "axes (2 découpages)"}</span>
            <span><b>{shown.communes.length}</b> communes</span>
            {!single && <span><b>{changing}</b> changent d'axe</span>}
          </div>
        </div>

        {/* ce qu'il faut savoir pour ne pas se perdre entre les colonnes */}
        {!editing && (
          <div className="callout info axl-explain">
            <IconInfo size={15} />
            <div>
              {single ? (
                <span><b>Un seul découpage</b> : chaque commune a un axe, le même pour le ramassage du matin et le remisage du soir.</span>
              ) : (
                <>
                  <span><b>Deux découpages</b> : chaque commune a un axe dans chaque colonne. La colonne utilisée dépend de la vague :</span>
                  <ul>
                    {shown.columns.map((c) => <li key={c.header}><b>« {c.header} »</b> — {c.detail}</li>)}
                  </ul>
                  <span className="muted small">Le choix se règle dans les réglages du site (« Vagues utilisant « Axe 21h » »).</span>
                </>
              )}
            </div>
          </div>
        )}

        <div className="axl-tools">
          <div className="seg-ctl" role="tablist">
            <button className={view === "axes" ? "on" : ""} onClick={() => setView("axes")} role="tab" aria-selected={view === "axes"}>Par axe</button>
            <button className={view === "communes" ? "on" : ""} onClick={() => setView("communes")} role="tab" aria-selected={view === "communes"}>Par commune</button>
          </div>
          <label className="axl-search">
            <IconSearch size={14} />
            <input placeholder="Chercher une commune, un axe, un chauffeur…" value={q} onChange={(e) => setQ(e.target.value)} />
          </label>
          <div className="row-actions">
            {!editing && <a className="btn small" href={`/api/axes/${site}/export`}><IconDownload size={14} />Excel</a>}
            {editBtn}
            {mapBtn}
            {importBtn}
          </div>
        </div>
        {notice}
      </div>

      {/* barre d'enregistrement, toujours visible pendant la modification */}
      {editing && (
        <div className="axl-savebar">
          <span>{changes ? <><b>{plural(changes, "modification")}</b> à enregistrer</> : "Aucune modification pour l'instant"}</span>
          <input className="axl-in" placeholder="Commentaire (facultatif) : ex. « Ambohibao passe sur l'axe 2 »" value={comment} onChange={(e) => setComment(e.target.value)} />
          <button className="btn small" onClick={cancelEdit} disabled={!!busy}><IconX size={14} />Annuler</button>
          <button className="btn small primary" onClick={save} disabled={!!busy || !changes}>{busy ? <span className="spinner" /> : <IconCheck size={14} />}Enregistrer</button>
        </div>
      )}

      {view === "axes" &&
        shown.columns.map((c) => {
          const visible = c.axes.filter((a) => !nq || match(a.name) || match(a.driver ?? "") || a.stops.some((s) => match(s.commune)));
          return (
            <section key={c.header} className="card axl-col">
              <div className="axl-col-head">
                <h2>{single ? "Axes du site" : `« ${c.header} »`}</h2>
                <span className="muted small">{c.detail}</span>
                {editing && <button className="btn small axl-add-axe" onClick={() => addAxe(c.header)}>+ Nouvel axe</button>}
              </div>
              <div className="axl-grid">
                {visible.map((a) => (
                  <article key={a.name} className={"axl-axe" + (editing ? " edit" : "")} style={{ ["--axe" as string]: colorOf(a.name) }}>
                    <header>
                      <i />
                      <b>{a.name}</b>
                      <span className="muted small">{plural(a.stops.length, "commune")}</span>
                      {a.total != null && <span className="axl-dur">{a.total} min</span>}
                      {editing && (
                        <button className="axl-icon" onClick={() => deleteAxe(c.header, a.name, a.stops.length)} title={`Supprimer ${a.name}`} aria-label={`Supprimer ${a.name}`}>
                          <IconTrash size={14} />
                        </button>
                      )}
                    </header>
                    {editing ? (
                      <input className="axl-in axl-driver-in" placeholder="Chauffeur (nom, plaque, téléphone)" defaultValue={a.driver ?? ""} onBlur={(e) => e.target.value !== (a.driver ?? "") && setDriver(c.header, a.name, e.target.value)} />
                    ) : (
                      a.driver && <p className="axl-driver small">{a.driver}</p>
                    )}
                    <ol>
                      {a.stops.map((s) => (
                        <li key={s.commune} className={nq && match(s.commune) ? "hit" : ""}>
                          <span>{s.commune}</span>
                          {editing ? (
                            axeSelect(s.commune, c.header, a.name, true)
                          ) : (
                            <small className="muted">
                              {s.min != null ? `${s.min} min` : ""}
                              {s.km != null ? ` · ${s.km} km` : ""}
                              {s.agents ? ` · ${plural(s.agents, "agent")}` : ""}
                            </small>
                          )}
                        </li>
                      ))}
                      {!a.stops.length && <li className="axl-empty-axe">Aucune commune : ajoutez-en ci-dessous.</li>}
                    </ol>
                    {editing && (
                      <form className="axl-addline" onSubmit={(e) => { e.preventDefault(); addCommuneToAxe(c.header, a.name); }}>
                        <input className="axl-in" list="axl-communes" placeholder="Ajouter une commune…" value={addText[`${c.header}|${a.name}`] ?? ""} onChange={(e) => setAddText((t) => ({ ...t, [`${c.header}|${a.name}`]: e.target.value }))} />
                        <button className="btn small" type="submit">Ajouter</button>
                      </form>
                    )}
                  </article>
                ))}
                {!visible.length && <p className="muted">{nq ? `Aucun axe ne correspond à « ${q} ».` : "Aucun axe."}</p>}
              </div>
              {c.outside.length > 0 && (
                <div className="callout warn small axl-outside">
                  <IconAlert size={14} />
                  <div>
                    <b>{plural(c.outside.length, "commune")} sans axe</b>{single ? "" : ` dans « ${c.header} »`} : leurs agents ne seront pas échangés.
                    {editing ? (
                      <ul>
                        {c.outside.map((o) => (
                          <li key={o}><span>{o}</span>{axeSelect(o, c.header, NONE, true)}</li>
                        ))}
                      </ul>
                    ) : (
                      <> {c.outside.join(", ")}.</>
                    )}
                  </div>
                </div>
              )}
            </section>
          );
        })}

      {view === "communes" && (
        <section className="card axl-col">
          <div className="axl-col-head">
            <h2>Communes</h2>
            <span className="muted small">{single ? "axe de chaque commune (matin et soir)" : "axe de chaque commune dans les deux découpages ; en surbrillance, celles qui changent d'axe"}</span>
          </div>
          <div className="tablewrap">
            <table className="t axl-table">
              <thead>
                <tr>
                  <th>Commune</th>
                  {headers.map((h) => <th key={h}>{single ? "Axe" : h}</th>)}
                  <th className="c">Durée (min)</th>
                  <th className="c">Distance (km)</th>
                  {editing && <th />}
                </tr>
              </thead>
              <tbody>
                {communes.map((c) => {
                  const r = rowsForTable?.find((x) => x.commune === c.commune);
                  return (
                    <tr key={c.commune} className={c.changes ? "chg" : ""}>
                      <td>
                        {c.commune}
                        {c.changes && <span className="badge warn">change d'axe</span>}
                      </td>
                      {headers.map((h) => (
                        <td key={h}>
                          {editing ? axeSelect(c.commune, h, c.axes[h] ?? NONE, false) : c.axes[h] ? <span className="axl-pill" style={{ ["--axe" as string]: colorOf(c.axes[h]) }}>{c.axes[h]}</span> : <span className="muted">sans axe</span>}
                        </td>
                      ))}
                      <td className="c">
                        {editing ? <input className="axl-in axl-num" inputMode="decimal" defaultValue={r?.duree ?? ""} onBlur={(e) => String(r?.duree ?? "") !== e.target.value && setNum(c.commune, "duree", e.target.value)} /> : c.min != null ? c.min : "—"}
                      </td>
                      <td className="c">
                        {editing ? <input className="axl-in axl-num" inputMode="decimal" defaultValue={r?.distance ?? ""} onBlur={(e) => String(r?.distance ?? "") !== e.target.value && setNum(c.commune, "distance", e.target.value)} /> : c.km != null ? c.km : "—"}
                      </td>
                      {editing && (
                        <td className="c">
                          <button className="axl-icon" onClick={() => removeCommune(c.commune)} title={`Supprimer ${c.commune}`} aria-label={`Supprimer ${c.commune}`}><IconTrash size={14} /></button>
                        </td>
                      )}
                    </tr>
                  );
                })}
                {!communes.length && <tr><td colSpan={headers.length + 4} className="muted">{nq ? `Aucune commune ne correspond à « ${q} ».` : "Aucune commune."}</td></tr>}
              </tbody>
              {editing && (
                <tfoot>
                  <tr className="axl-newrow">
                    <td><input className="axl-in" placeholder="Nouvelle commune" value={newRow.commune} onChange={(e) => setNewRow({ ...newRow, commune: e.target.value })} onKeyDown={(e) => e.key === "Enter" && addRow()} /></td>
                    {headers.map((h) => (
                      <td key={h}>
                        <select className="select small axl-sel" value={newRow.axes[h] ?? NONE} onChange={(e) => setNewRow({ ...newRow, axes: { ...newRow.axes, [h]: e.target.value } })}>
                          {axesOf(h).map((a) => <option key={a} value={a}>{a}</option>)}
                          <option value={NONE}>— sans axe —</option>
                        </select>
                      </td>
                    ))}
                    <td className="c"><input className="axl-in axl-num" inputMode="decimal" placeholder="min" value={newRow.duree} onChange={(e) => setNewRow({ ...newRow, duree: e.target.value })} /></td>
                    <td />
                    <td className="c"><button className="btn small" onClick={addRow} disabled={!newRow.commune.trim()}>Ajouter</button></td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </section>
      )}
    </>
  );
}
