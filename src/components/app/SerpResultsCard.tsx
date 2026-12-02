"use client";

import { useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import Pill from "@/components/app/Pill";
import UrlLink from "@/components/app/UrlLink";
import type { OrganicResult } from "@/lib/serp/organic-results";

type Check = { checkedAt: string; position: number | null; results: OrganicResult[] };
type Payload = {
  depth: number;
  projectDomain: string | null;
  competitorDomains: string[];
  current: Check | null;
  previous: Check | null;
};

const PAGE = 10;

function matches(domain: string, target: string | null): boolean {
  if (!target) return false;
  const d = domain.toLowerCase().replace(/^www\./, "");
  return d === target || d.endsWith("." + target);
}

// Quién sale en Google para esta búsqueda (el SERP orgánico completo del último chequeo) y cómo ha cambiado
// frente al chequeo anterior. Todo viene del mismo SERP que ya se paga para medir la posición.
export default function SerpResultsCard({ projectId, keywordId, refreshKey }: { projectId: string; keywordId: string; refreshKey?: string | number | null }) {
  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch(`/api/proyectos/${projectId}/rank/keywords/${keywordId}/serp`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: Payload | null) => {
        if (alive) {
          setData(d);
          setLoading(false);
        }
      })
      .catch(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [projectId, keywordId, refreshKey]);

  const prevByDomain = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of data?.previous?.results ?? []) if (!m.has(r.domain)) m.set(r.domain, r.position);
    return m;
  }, [data]);

  if (loading) return <Loader2 className="h-4 w-4 animate-spin text-ink-faint" />;
  if (!data?.current) {
    return <p className="text-xs text-ink-faint">Quién sale en Google se guarda desde la próxima comprobación de esta keyword.</p>;
  }

  const results = data.current.results;
  const own = results.filter((r) => matches(r.domain, data.projectDomain));
  const lastPos = results.length ? results[results.length - 1].position : data.depth;
  const gone = (data.previous?.results ?? []).filter((r) => !results.some((c) => c.domain === r.domain)).slice(0, 6);
  const visible = showAll ? results : results.slice(0, PAGE);
  const anyApprox = results.some((r) => !r.urlExact);

  return (
    <div className="space-y-2 rounded-xl border border-line bg-background p-3 text-xs">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="font-semibold text-ink-soft">Quién sale en Google</span>
        <span className="text-ink-faint">
          · {results.length} resultados orgánicos · {new Date(data.current.checkedAt).toLocaleDateString("es-ES")}
        </span>
      </div>
      {own.length === 0 && (
        <p className="rounded-lg bg-alert-tint px-2.5 py-1.5 text-alert-ink">
          Tu dominio no aparece entre los {results.length} resultados orgánicos revisados (hasta la posición {lastPos}).
        </p>
      )}
      <div className="overflow-x-auto">
        <table className="w-full text-left">
          <thead>
            <tr className="text-ink-faint">
              <th className="w-10 py-1 pr-2 font-medium">#</th>
              <th className="w-14 py-1 pr-2 font-medium">Cambio</th>
              <th className="py-1 pr-2 font-medium">Resultado</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((r) => {
              const isOwn = matches(r.domain, data.projectDomain);
              const isComp = !isOwn && data.competitorDomains.some((d) => matches(r.domain, d));
              const before = prevByDomain.get(r.domain);
              const delta = data.previous ? (before === undefined ? "new" : before - r.position) : null;
              return (
                <tr key={`${r.position}-${r.domain}`} className={cn("border-t border-line align-top", isOwn && "bg-accent-tint")}>
                  <td className="py-1.5 pr-2 font-semibold tabular-nums text-ink">{r.position}</td>
                  <td className="py-1.5 pr-2 tabular-nums">
                    {delta === null ? <span className="text-ink-faint">—</span> : delta === "new" ? <Pill tone="info">nuevo</Pill> : delta > 0 ? <span className="text-accent-ink">▲ {delta}</span> : delta < 0 ? <span className="text-alert-ink">▼ {-delta}</span> : <span className="text-ink-faint">=</span>}
                  </td>
                  <td className="py-1.5 pr-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-ink">{r.domain}</span>
                      {isOwn && <Pill tone="brand">tu web</Pill>}
                      {isComp && <Pill tone="neutral">competidor</Pill>}
                      {r.sitelinks > 0 && <span className="text-ink-faint">· {r.sitelinks} sitelinks</span>}
                      {r.rating !== null && <span className="text-ink-faint">· ★ {r.rating}</span>}
                      {r.isVideo && <span className="text-ink-faint">· vídeo</span>}
                    </div>
                    {r.title && <p className="text-ink-soft">{r.title}</p>}
                    {r.description && <p className="line-clamp-2 text-ink-faint">{r.description}</p>}
                    {r.url && (r.urlExact ? <UrlLink url={r.url} className="text-xs" /> : <span className="text-ink-faint">{r.breadcrumb ?? r.domain}</span>)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {results.length > PAGE && (
        <button type="button" onClick={() => setShowAll((v) => !v)} className="font-semibold text-accent-ink hover:underline">
          {showAll ? "Ver solo el top 10" : `Ver los ${results.length} resultados`}
        </button>
      )}
      {gone.length > 0 && (
        <p className="text-ink-soft">
          Ya no salen desde el chequeo anterior: {gone.map((g) => `${g.domain} (#${g.position})`).join(", ")}.
        </p>
      )}
      {anyApprox && (
        <p className="text-ink-faint">
          Google oculta la dirección exacta de algunos resultados. Se completa sola unos minutos después de cada comprobación; mientras tanto solo se ve el dominio.
        </p>
      )}
    </div>
  );
}
