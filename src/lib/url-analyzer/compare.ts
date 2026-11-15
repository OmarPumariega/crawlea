// Comparativa técnica entre la web del proyecto y la de sus competidores a
// partir de los análisis de URL ya hechos. Puro y sin dependencias de
// servidor (lo usan la API y la vista). Todo sale de notas y checks medidos;
// nada se estima.
import type { AnalysisResult } from "./analyze";
import { CATEGORY_META, CATEGORY_ORDER, type CheckStatus } from "@/lib/audit/deep/types";

export type AnalysisSummary = {
  id: string;
  createdAt: string;
  url: string;
  score: number; // nota del Analizador (0-100)
  categories: { id: string; label: string; score: number | null }[];
  deepScore: number | null; // nota de la revisión profunda (0-100)
  deepCategories: Record<string, number | null>;
  deepCounts: { fail: number; improve: number; ok: number; na: number } | null;
  checks: { id: string; title: string; category: string; status: CheckStatus }[];
  facts: { loadMs: number; htmlKb: number; wordCount: number; schemaTypes: string[]; title: string | null };
};

export type ComparisonRow = {
  key: string; // "self" o id del competidor
  kind: "self" | "competitor";
  name: string; // dominio
  competitorId: string | null;
  analysis: AnalysisSummary | null;
};

export function summarizeAnalysis(id: string, createdAt: Date | string, url: string, score: number, result: AnalysisResult): AnalysisSummary {
  const deep = result.deep ?? null;
  return {
    id,
    createdAt: typeof createdAt === "string" ? createdAt : createdAt.toISOString(),
    url,
    score,
    categories: result.categories.map((c) => ({ id: c.id, label: c.label, score: c.score })),
    deepScore: deep?.score ?? null,
    deepCategories: deep ? Object.fromEntries(CATEGORY_ORDER.map((c) => [c, deep.categoryScores[c]?.score ?? null])) : {},
    deepCounts: deep
      ? {
          fail: deep.checks.filter((c) => c.status === "fail").length,
          improve: deep.checks.filter((c) => c.status === "improve").length,
          ok: deep.checks.filter((c) => c.status === "ok").length,
          na: deep.checks.filter((c) => c.status === "na").length,
        }
      : null,
    checks: (deep?.checks ?? []).map((c) => ({ id: c.id, title: c.title, category: c.category, status: c.status })),
    facts: { loadMs: result.loadMs, htmlKb: result.facts.htmlKb, wordCount: result.facts.wordCount, schemaTypes: result.facts.schemaTypes, title: result.facts.title },
  };
}

// Nota global para ordenar: media de la nota del Analizador y la de la revisión
// profunda cuando existen las dos.
export function overallOf(a: AnalysisSummary): number {
  const parts = [a.score, a.deepScore].filter((x): x is number => typeof x === "number");
  return Math.round((parts.reduce((s, x) => s + x, 0) / parts.length) * 10) / 10;
}

export type Comparison = {
  ranking: { key: string; name: string; overall: number; self: boolean }[];
  ownPosition: number | null; // 1 = la mejor
  total: number;
  bestCompetitor: { name: string; overall: number } | null;
  competitorAvg: number | null;
  // Categorías donde el mejor competidor te saca ≥ 10 puntos.
  categoryGaps: { label: string; own: number; best: number; bestName: string }[];
  // Checks que tú no cumples y la mayoría de competidores sí (con ≥1 analizado).
  behind: { id: string; title: string; category: string; ownStatus: CheckStatus; okCount: number; of: number }[];
  // Checks que tú cumples y la mayoría de competidores no.
  ahead: { id: string; title: string; category: string; notOkCount: number; of: number }[];
};

export function compare(rows: ComparisonRow[]): Comparison {
  const analysed = rows.filter((r) => r.analysis);
  const self = analysed.find((r) => r.kind === "self") ?? null;
  const comps = analysed.filter((r) => r.kind === "competitor");
  const ranking = analysed
    .map((r) => ({ key: r.key, name: r.name, overall: overallOf(r.analysis!), self: r.kind === "self" }))
    .sort((a, b) => b.overall - a.overall);
  const ownIdx = ranking.findIndex((r) => r.self);
  const bestComp = ranking.find((r) => !r.self) ?? null;

  const categoryGaps: Comparison["categoryGaps"] = [];
  const behind: Comparison["behind"] = [];
  const ahead: Comparison["ahead"] = [];
  if (self?.analysis && comps.length > 0) {
    const own = self.analysis;
    const catPairs: { label: string; own: number | null; of: (a: AnalysisSummary) => number | null }[] = [
      ...own.categories.map((c) => ({ label: c.label, own: c.score, of: (a: AnalysisSummary) => a.categories.find((x) => x.id === c.id)?.score ?? null })),
      ...CATEGORY_ORDER.map((c) => ({ label: CATEGORY_META[c].label, own: own.deepCategories[c] ?? null, of: (a: AnalysisSummary) => a.deepCategories[c] ?? null })),
    ];
    for (const p of catPairs) {
      if (p.own == null) continue;
      let best: { v: number; name: string } | null = null;
      for (const c of comps) {
        const v = p.of(c.analysis!);
        if (v != null && (!best || v > best.v)) best = { v, name: c.name };
      }
      if (best && best.v - p.own >= 10) categoryGaps.push({ label: p.label, own: p.own, best: best.v, bestName: best.name });
    }
    categoryGaps.sort((a, b) => b.best - b.own - (a.best - a.own));

    for (const ch of own.checks) {
      if (ch.status === "na") continue;
      const others = comps.map((c) => c.analysis!.checks.find((x) => x.id === ch.id)?.status).filter((s): s is CheckStatus => !!s && s !== "na");
      if (others.length === 0) continue;
      const okCount = others.filter((s) => s === "ok").length;
      if (ch.status !== "ok" && okCount * 2 >= others.length && okCount > 0) behind.push({ id: ch.id, title: ch.title, category: ch.category, ownStatus: ch.status, okCount, of: others.length });
      if (ch.status === "ok") {
        const notOk = others.length - okCount;
        if (notOk * 2 > others.length) ahead.push({ id: ch.id, title: ch.title, category: ch.category, notOkCount: notOk, of: others.length });
      }
    }
    behind.sort((a, b) => b.okCount / b.of - a.okCount / a.of || (a.ownStatus === "fail" ? -1 : 1));
    ahead.sort((a, b) => b.notOkCount / b.of - a.notOkCount / a.of);
  }

  return {
    ranking,
    ownPosition: ownIdx >= 0 ? ownIdx + 1 : null,
    total: ranking.length,
    bestCompetitor: bestComp ? { name: bestComp.name, overall: bestComp.overall } : null,
    competitorAvg: comps.length ? Math.round((comps.reduce((s, r) => s + overallOf(r.analysis!), 0) / comps.length) * 10) / 10 : null,
    categoryGaps,
    behind,
    ahead,
  };
}
