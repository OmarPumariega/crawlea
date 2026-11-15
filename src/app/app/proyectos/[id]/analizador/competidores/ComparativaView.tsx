"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import PageHeader from "@/components/app/PageHeader";
import Pill, { type PillTone } from "@/components/app/Pill";
import Section from "@/components/ui/Section";
import StatTile from "@/components/ui/StatTile";
import { cn } from "@/lib/utils";
import { compare, overallOf, type ComparisonRow } from "@/lib/url-analyzer/compare";
import { CATEGORY_META, CATEGORY_ORDER, type CheckStatus } from "@/lib/audit/deep/types";

const STATUS_LABEL: Record<CheckStatus, { label: string; tone: PillTone }> = {
  fail: { label: "Fallo", tone: "danger" },
  improve: { label: "Mejorable", tone: "success" },
  ok: { label: "Correcto", tone: "brand" },
  na: { label: "No evaluable", tone: "neutral" },
};

const tone = (v: number | null): PillTone => (v == null ? "neutral" : v >= 80 ? "brand" : v >= 50 ? "neutral" : "danger");
const fmtDate = (iso: string) => new Date(iso).toLocaleDateString("es-ES", { day: "numeric", month: "short", year: "numeric" });

function Score({ v }: { v: number | null | undefined }) {
  return v == null ? <span className="text-ink-faint">—</span> : <Pill tone={tone(v)} className="px-2 text-[11px] tabular-nums">{Math.round(v)}</Pill>;
}

export default function ComparativaView({ projectId }: { projectId: string }) {
  const [rows, setRows] = useState<ComparisonRow[] | null>(null);
  const [projectDomain, setProjectDomain] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [runningAll, setRunningAll] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch(`/api/proyectos/${projectId}/analizador/competidores`)
      .then(async (res) => ({ ok: res.ok, body: await res.json().catch(() => null) }))
      .then(({ ok, body }) => {
        if (!alive) return;
        if (!ok || !body) return setError(body?.error ?? "No se pudo cargar la comparativa");
        setRows(body.rows);
        setProjectDomain(body.projectDomain ?? null);
      })
      .catch(() => alive && setError("No se pudo cargar la comparativa"));
    return () => {
      alive = false;
    };
  }, [projectId]);

  async function analyzeOne(key: string): Promise<boolean> {
    setBusyKey(key);
    try {
      const res = await fetch(`/api/proyectos/${projectId}/analizador/competidores`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target: key }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(body.error ?? "No se pudo analizar");
        return false;
      }
      setRows((prev) => (prev ?? []).map((r) => (r.key === key ? (body.row as ComparisonRow) : r)));
      return true;
    } finally {
      setBusyKey(null);
    }
  }

  // Uno detrás de otro (nunca en paralelo): cada análisis hace varias peticiones al sitio analizado.
  async function analyzeAll() {
    if (!rows) return;
    setError(null);
    setRunningAll(true);
    const pending = rows.filter((r) => !r.analysis);
    const targets = pending.length > 0 ? pending : rows;
    for (const r of targets) {
      const ok = await analyzeOne(r.key);
      if (!ok) setError((e) => e ?? "Algún dominio no se pudo analizar; el resto sí.");
    }
    setRunningAll(false);
  }

  const cmp = useMemo(() => (rows ? compare(rows) : null), [rows]);
  const self = rows?.find((r) => r.kind === "self") ?? null;
  const missing = rows?.filter((r) => !r.analysis).length ?? 0;
  const sorted = useMemo(() => {
    if (!rows || !cmp) return [];
    const order = new Map(cmp.ranking.map((r, i) => [r.key, i]));
    return [...rows].sort((a, b) => (order.get(a.key) ?? 999) - (order.get(b.key) ?? 999));
  }, [rows, cmp]);

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="On-Page · Analizador de URL"
        title="Competidores"
        description="La página de inicio de tu web y la de cada competidor, analizadas con las mismas comprobaciones, para ver técnicamente quién está mejor y en qué."
        actions={
          rows && rows.length > 0 ? (
            <button onClick={analyzeAll} disabled={runningAll || busyKey !== null} className="inline-flex items-center gap-2 rounded-full bg-brand px-4 py-2 text-sm font-semibold text-white hover:bg-brand-strong disabled:opacity-50">
              {runningAll && <Loader2 className="h-4 w-4 animate-spin" />}
              {missing > 0 ? `Analizar ${missing} pendiente${missing === 1 ? "" : "s"}` : "Actualizar todos"}
            </button>
          ) : undefined
        }
      />

      {error && <p className="rounded-lg bg-alert-tint px-3 py-2 text-sm text-alert-ink">{error}</p>}

      {!rows ? (
        <div className="flex h-40 items-center justify-center"><Loader2 className="h-5 w-5 animate-spin text-ink-faint" /></div>
      ) : rows.filter((r) => r.kind === "competitor").length === 0 ? (
        <Section>
          <p className="py-4 text-center text-sm text-ink-soft">
            Aún no hay competidores en este proyecto. Añádelos en{" "}
            <Link href={`/app/proyectos/${projectId}/competidores`} className="font-medium text-brand underline">Competidores</Link>:
            al añadir uno, su página se analiza sola y aparece aquí.
          </p>
        </Section>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatTile highlight label="Tu posición" value={cmp?.ownPosition ? `#${cmp.ownPosition} de ${cmp.total}` : "—"} hint={cmp?.ownPosition ? "por nota técnica global" : "analiza tu web para entrar en la clasificación"} />
            <StatTile label="Tu nota" value={self?.analysis ? Math.round(overallOf(self.analysis)) : "—"} hint="media del Analizador y la revisión profunda" />
            <StatTile label="Mejor competidor" value={cmp?.bestCompetitor ? Math.round(cmp.bestCompetitor.overall) : "—"} hint={cmp?.bestCompetitor?.name ?? "sin analizar"} />
            <StatTile label="Media de competidores" value={cmp?.competitorAvg != null ? Math.round(cmp.competitorAvg) : "—"} hint="nota técnica global" />
          </div>

          <Section title="Quién está mejor técnicamente" description="Nota de 0 a 100 de la página de inicio de cada web. La nota global es la media de la del Analizador y la de la revisión profunda." flush>
            <div className="overflow-x-auto">
              <table className="data-table data-table-compact w-full">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Web</th>
                    <th className="num">Global</th>
                    <th className="num">Analizador</th>
                    <th className="num">Profunda</th>
                    {CATEGORY_ORDER.map((c) => <th key={c} className="num whitespace-nowrap">{CATEGORY_META[c].short}</th>)}
                    <th className="num">Fallos</th>
                    <th className="num">Carga</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {sorted.map((r) => {
                    const a = r.analysis;
                    const pos = cmp?.ranking.findIndex((x) => x.key === r.key) ?? -1;
                    const isSelf = r.kind === "self";
                    return (
                      <tr key={r.key} className={cn(isSelf && "bg-brand-50/60")}>
                        <td className="tabular-nums text-ink-faint">{pos >= 0 ? pos + 1 : "—"}</td>
                        <td className="font-medium">
                          {r.name}
                          {isSelf && <span className="ml-1.5 text-[11px] font-semibold text-brand">tú</span>}
                          {a && <div className="text-xs font-normal text-ink-faint">analizada el {fmtDate(a.createdAt)}</div>}
                        </td>
                        {a ? (
                          <>
                            <td className="num"><Score v={overallOf(a)} /></td>
                            <td className="num"><Score v={a.score} /></td>
                            <td className="num"><Score v={a.deepScore} /></td>
                            {CATEGORY_ORDER.map((c) => <td key={c} className="num"><Score v={a.deepCategories[c]} /></td>)}
                            <td className="num tabular-nums text-ink-soft">{a.deepCounts ? a.deepCounts.fail : "—"}</td>
                            <td className="num tabular-nums text-ink-soft">{(a.facts.loadMs / 1000).toFixed(1)} s</td>
                          </>
                        ) : (
                          <td colSpan={CATEGORY_ORDER.length + 5} className="text-sm text-ink-faint">Sin analizar</td>
                        )}
                        <td className="whitespace-nowrap text-right">
                          {a && <Link href={`/app/proyectos/${projectId}/analizador?analisis=${a.id}`} className="mr-3 text-xs font-medium text-brand hover:underline">Ver análisis</Link>}
                          <button onClick={() => analyzeOne(r.key)} disabled={runningAll || busyKey !== null} className="text-xs font-medium text-ink-soft hover:text-ink disabled:opacity-50">
                            {busyKey === r.key ? <Loader2 className="inline h-3.5 w-3.5 animate-spin" /> : a ? "Re-analizar" : "Analizar"}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Section>

          {!self?.analysis && (
            <Section>
              <p className="text-sm text-ink-soft">
                Falta el análisis de tu propia web{projectDomain ? ` (${projectDomain})` : ""} para compararte. Pulsa «Analizar» en tu fila.
              </p>
            </Section>
          )}

          {cmp && self?.analysis && (
            <>
              <div className="grid gap-4 lg:grid-cols-2">
                <Section title="Dónde te sacan ventaja" description="Categorías en las que el mejor competidor te supera en 10 puntos o más.">
                  {cmp.categoryGaps.length === 0 ? (
                    <p className="text-sm text-ink-soft">Ningún competidor te saca 10 puntos o más en ninguna categoría.</p>
                  ) : (
                    <ul className="divide-y divide-line text-sm">
                      {cmp.categoryGaps.slice(0, 10).map((g) => (
                        <li key={g.label} className="flex items-center justify-between gap-3 py-2">
                          <span className="min-w-0 text-ink">{g.label}<span className="block truncate text-xs text-ink-faint">mejor: {g.bestName}</span></span>
                          <span className="shrink-0 tabular-nums text-xs text-ink-soft">tú <strong className="text-ink">{Math.round(g.own)}</strong> · ellos <strong className="text-ink">{Math.round(g.best)}</strong></span>
                        </li>
                      ))}
                    </ul>
                  )}
                </Section>

                <Section title="En qué vas por delante" description="Comprobaciones que tú cumples y la mayoría de competidores no.">
                  {cmp.ahead.length === 0 ? (
                    <p className="text-sm text-ink-soft">Ninguna comprobación en la que superes a la mayoría.</p>
                  ) : (
                    <ul className="divide-y divide-line text-sm">
                      {cmp.ahead.slice(0, 10).map((c) => (
                        <li key={c.id} className="flex items-center justify-between gap-3 py-2">
                          <span className="min-w-0 text-ink">{c.title}<span className="block text-xs text-ink-faint">{CATEGORY_META[c.category as keyof typeof CATEGORY_META]?.short}</span></span>
                          <span className="shrink-0 text-xs text-ink-soft">{c.notOkCount} de {c.of} no lo cumplen</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </Section>
              </div>

              <Section title="Lo que hacen mejor tus competidores" description="Comprobaciones que tú no cumples y que cumplen, al menos, la mitad de los competidores analizados. Es tu lista de mejoras con más sentido.">
                {cmp.behind.length === 0 ? (
                  <p className="text-sm text-ink-soft">No hay ninguna comprobación que fallen tú y cumpla la mayoría de la competencia.</p>
                ) : (
                  <ul className="divide-y divide-line text-sm">
                    {cmp.behind.slice(0, 20).map((c) => (
                      <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
                        <span className="min-w-0 text-ink">{c.title}<span className="block text-xs text-ink-faint">{CATEGORY_META[c.category as keyof typeof CATEGORY_META]?.short}</span></span>
                        <span className="flex shrink-0 items-center gap-3 text-xs text-ink-soft">
                          <Pill tone={STATUS_LABEL[c.ownStatus].tone} className="px-2 text-[11px]">{STATUS_LABEL[c.ownStatus].label}</Pill>
                          {c.okCount} de {c.of} competidores lo cumplen
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </Section>
            </>
          )}
          <p className="text-xs text-ink-faint">Se analiza la página de inicio de cada dominio (HTML inicial, sin ejecutar JavaScript). Gratis: no usa créditos. Los competidores se analizan solos al añadirlos o al pulsar «Analizar» en su ficha.</p>
        </>
      )}
    </div>
  );
}
