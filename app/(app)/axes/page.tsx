import Link from "next/link";
import { PageHeader } from "@/components/AppShell";
import AxesList from "@/components/AxesList";
import { pageUser } from "@/lib/server/auth";
import { getAppSettings } from "@/lib/server/app-settings";
import { getSavedAxes } from "@/lib/server/axis-tables";
import { buildAxesList } from "@/lib/axes-list";
import { columnUse } from "@/lib/axes-map";
import { SITES, SITE_IDS, siteOf } from "@/lib/sites";

export const dynamic = "force-dynamic";
export const metadata = { title: "Axes · Optimiseur de transport" };

/** Liste des axes de chaque site (sans carte) : axes, communes, et à quelles vagues sert chaque découpage. */
export default async function AxesListPage({ searchParams }: { searchParams: { site?: string } }) {
  const user = await pageUser();
  const site = siteOf(searchParams.site);
  const [{ values }, saved] = await Promise.all([getAppSettings(site), getSavedAxes(site)]);
  const data = saved ? buildAxesList(site, saved.table, saved.doc, columnUse(values)) : null;
  return (
    <div className="page wide">
      <PageHeader title="Axes" subtitle="Les axes enregistrés de chaque site, avec leurs communes. C'est cette table que l'optimisation utilise quand aucun fichier d'axes n'est déposé." />
      <nav className="site-tabs" aria-label="Site">
        {SITE_IDS.map((id) => (
          <Link key={id} href={`/axes?site=${id}`} className={"site-tab " + id + (id === site ? " on" : "")} aria-current={id === site ? "page" : undefined}>
            <b>{SITES[id].name}</b> <span>{SITES[id].place}</span>
          </Link>
        ))}
      </nav>
      <AxesList key={site} site={site} isAdmin={user.role === "admin"} version={saved?.version ?? null} data={data} />
    </div>
  );
}
