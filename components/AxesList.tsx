"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState } from "react";
import type { AxesListData } from "@/lib/axes-list";
import type { AxesVersion } from "@/lib/server/axis-tables";
import { SITES, type SiteId } from "@/lib/sites";
import { norm } from "@/lib/util";
import { IconAlert, IconDownload, IconInfo, IconMap, IconSearch, IconUpload } from "./Icons";
import { axeColor } from "./axes-colors";

interface Props {
  site: SiteId;
  isAdmin: boolean;
  version: AxesVersion | null;
  data: AxesListData | null;
}

type View = "axes" | "communes";

const fmtDate = (iso: string) => new Date(iso).toLocaleString("fr-FR", { day: "2-digit", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Indian/Antananarivo" });
const plural = (n: number, w: string) => `${n} ${w}${n > 1 ? "s" : ""}`;
/** Couleur stable d'un axe d'après son numéro (« Axe 3 » -> 3e couleur), comme sur la carte. */
const colorOf = (name: string) => {
  const m = name.match(/(\d+)/);
  return axeColor(m ? parseInt(m[1], 10) - 1 : 0);
};

export default function AxesList({ site, isAdmin, version, data }: Props) {
  const router = useRouter();
  const [view, setView] = useState<View>("axes");
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const S = SITES[site];
  const nq = norm(q);
  const match = (s: string) => !nq || norm(s).includes(nq);

  async function importFile(files: FileList | null) {
    if (!files?.length) return;
    setBusy(true);
    setMsg(null);
    try {
      const fd = new FormData();
      for (const f of Array.from(files)) fd.append("files", f);
      const res = await fetch(`/api/axes/${site}/import`, { method: "POST", body: fd });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || "Import impossible.");
      setMsg({ kind: "ok", text: `Table importée : ${plural(j.rows, "commune")}, colonnes ${j.columns.map((c: string) => `« ${c} »`).join(", ")}. Elle est maintenant la table active de ${S.name}.` });
      router.refresh();
    } catch (e) {
      setMsg({ kind: "err", text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  const importBtn = isAdmin && (
    <>
      <button className="btn small" onClick={() => inputRef.current?.click()} disabled={busy} title="Fichier Excel : colonne Commune + colonnes « Axe … » (même format que la table déposée à l'optimisation)">
        {busy ? <span className="spinner dark" /> : <IconUpload size={14} />}Importer une table Excel
      </button>
      <input ref={inputRef} type="file" accept=".xlsx,.xlsm,.xls" hidden onChange={(e) => { importFile(e.target.files); e.target.value = ""; }} />
    </>
  );
  const mapBtn = isAdmin && (
    <Link className="btn small" href={`/admin/axes?site=${site}`}><IconMap size={14} />{data ? "Modifier sur la carte" : "Créer sur la carte"}</Link>
  );
  const notice = msg && <div className={`callout ${msg.kind === "ok" ? "ok" : "err"}`}>{msg.kind === "err" && <IconAlert size={15} />}<span>{msg.text}</span></div>;

  const columns = useMemo(
    () => (data?.columns ?? []).map((c) => ({ ...c, axes: c.axes.map((a) => ({ ...a, hit: !nq || match(a.name) || match(a.driver ?? "") || a.stops.some((s) => match(s.commune)) })) })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, nq]
  );

  if (!data || !version) {
    return (
      <div className="card axl-empty">
        <IconMap size={28} />
        <h2>Aucun axe enregistré pour {S.name}</h2>
        <p className="muted">
          {S.axesMode === "single"
            ? `${S.name} a un seul découpage : le même axe sert au ramassage du matin et au remisage du soir. Créez-le sur la carte à partir de la liste des agents, ou importez une table Excel existante.`
            : `Importez la table d'axes Excel de ${S.name} (celle déposée à chaque optimisation), ou créez les axes sur la carte.`}
        </p>
        <div className="row-actions">{mapBtn}{importBtn}</div>
        {!isAdmin && <p className="muted small">Seul un administrateur peut créer ou importer les axes.</p>}
        {notice}
      </div>
    );
  }

  const single = data.columns.length === 1;
  const headers = data.columns.map((c) => c.header);
  const communes = data.communes.filter((c) => match(c.commune) || Object.values(c.axes).some(match));
  const changing = data.communes.filter((c) => c.changes).length;
  const outsideAll = data.columns.flatMap((c) => c.outside.map((o) => ({ col: c, o })));

  return (
    <>
      <div className="card axl-head">
        <div className="axl-meta">
          <div>
            <div className="axl-title">
              Table active de {S.name}
              <span className={"badge " + (version.kind === "import" ? "indigo" : "ok")}>{version.kind === "import" ? "importée (Excel)" : "créée sur la carte"}</span>
            </div>
            <p className="muted small">
              Version du {fmtDate(version.createdAt)}{version.userName ? ` · ${version.userName}` : ""}{version.comment ? ` · « ${version.comment} »` : ""}
            </p>
          </div>
          <div className="axl-stats">
            <span><b>{data.axesCount}</b> {single ? "axes" : "axes (2 découpages)"}</span>
            <span><b>{data.communes.length}</b> communes</span>
            {!single && <span><b>{changing}</b> changent d'axe</span>}
          </div>
        </div>

        {/* ce qu'il faut savoir pour ne pas se perdre entre les colonnes */}
        <div className="callout info axl-explain">
          <IconInfo size={15} />
          <div>
            {single ? (
              <span><b>Un seul découpage</b> : chaque commune a un axe, le même pour le ramassage du matin et le remisage du soir.</span>
            ) : (
              <>
                <span><b>Deux découpages</b> : chaque commune a un axe dans chaque colonne. La colonne utilisée dépend de la vague :</span>
                <ul>
                  {data.columns.map((c) => (
                    <li key={c.header}><b>« {c.header} »</b> — {c.detail}</li>
                  ))}
                </ul>
                <span className="muted small">Le choix se règle dans les réglages du site (« Vagues utilisant « Axe 21h » »).</span>
              </>
            )}
          </div>
        </div>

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
            <a className="btn small" href={`/api/axes/${site}/export`}><IconDownload size={14} />Excel</a>
            {mapBtn}
            {importBtn}
          </div>
        </div>
        {notice}
      </div>

      {view === "axes" &&
        columns.map((c) => (
          <section key={c.header} className="card axl-col">
            <div className="axl-col-head">
              <h2>{single ? "Axes du site" : `« ${c.header} »`}</h2>
              <span className="muted small">{c.detail}</span>
            </div>
            <div className="axl-grid">
              {c.axes.filter((a) => a.hit).map((a) => (
                <article key={a.name} className="axl-axe" style={{ ["--axe" as string]: colorOf(a.name) }}>
                  <header>
                    <i />
                    <b>{a.name}</b>
                    <span className="muted small">{plural(a.stops.length, "commune")}</span>
                    {a.total != null && <span className="axl-dur">{a.total} min</span>}
                  </header>
                  {a.driver && <p className="axl-driver small">{a.driver}</p>}
                  <ol>
                    {a.stops.map((s) => (
                      <li key={s.commune} className={nq && match(s.commune) ? "hit" : ""}>
                        <span>{s.commune}</span>
                        <small className="muted">
                          {s.min != null ? `${s.min} min` : ""}
                          {s.km != null ? ` · ${s.km} km` : ""}
                          {s.agents ? ` · ${plural(s.agents, "agent")}` : ""}
                        </small>
                      </li>
                    ))}
                  </ol>
                </article>
              ))}
              {!c.axes.some((a) => a.hit) && <p className="muted">Aucun axe ne correspond à « {q} ».</p>}
            </div>
            {c.outside.length > 0 && (
              <div className="callout warn small">
                <IconAlert size={14} />
                <span><b>{plural(c.outside.length, "commune")} sans axe</b>{single ? "" : ` dans « ${c.header} »`} : {c.outside.join(", ")}. Leurs agents ne seront pas échangés.</span>
              </div>
            )}
          </section>
        ))}

      {view === "communes" && (
        <section className="card axl-col">
          <div className="axl-col-head">
            <h2>Communes</h2>
            <span className="muted small">{single ? "axe de chaque commune (matin et soir)" : "axe de chaque commune dans les deux découpages ; en surbrillance, celles qui changent d'axe"}</span>
          </div>
          <div className="table-wrap">
            <table className="t axl-table">
              <thead>
                <tr>
                  <th>Commune</th>
                  {headers.map((h) => <th key={h}>{single ? "Axe" : h}</th>)}
                  <th className="c">Durée</th>
                  <th className="c">Distance</th>
                </tr>
              </thead>
              <tbody>
                {communes.map((c) => (
                  <tr key={c.commune} className={c.changes ? "chg" : ""}>
                    <td>
                      {c.commune}
                      {c.changes && <span className="badge warn">change d'axe</span>}
                    </td>
                    {headers.map((h) => (
                      <td key={h}>{c.axes[h] ? <span className="axl-pill" style={{ ["--axe" as string]: colorOf(c.axes[h]) }}>{c.axes[h]}</span> : <span className="muted">sans axe</span>}</td>
                    ))}
                    <td className="c">{c.min != null ? `${c.min} min` : "—"}</td>
                    <td className="c">{c.km != null ? `${c.km} km` : "—"}</td>
                  </tr>
                ))}
                {!communes.length && <tr><td colSpan={headers.length + 3} className="muted">Aucune commune ne correspond à « {q} ».</td></tr>}
              </tbody>
            </table>
          </div>
          {outsideAll.length > 0 && !single && <p className="muted small">« sans axe » : commune absente de ce découpage.</p>}
        </section>
      )}
    </>
  );
}
