import { notFound } from "next/navigation";
import { prisma } from "@/lib/db/prisma";
import type { ReportData, CategoryScores, TopKeyword } from "./InformeBuilder";
import { Prisma } from "@prisma/client";
import { computePageRank, type LinkNode } from "@/lib/links/pagerank";
import { normalizeReportConfig } from "@/lib/informe/sections";
import { loadGlobalReportConfig } from "@/lib/informe/global-config";
import { getGoogleClient, GoogleNotConnectedError } from "@/lib/google/client";
import { listCannibalizations } from "@/lib/google/search-console";
import { normalizeDomain } from "@/lib/competitors/dataforseo";
import type { PositionBuckets } from "@/components/app/PositionDistribution";
import type { DomainMovement as Movement } from "@/lib/competitors/types";
import { buildStructureTree, type StructureTreeNode } from "@/lib/keywords/structure-tree";
import { normalizeKeyword } from "@/lib/keywords/normalize";
import { CATEGORY_META, CATEGORY_ORDER, type DeepResult } from "@/lib/audit/deep/types";
import { compare as compareTech, overallOf } from "@/lib/url-analyzer/compare";
import { loadComparisonRows } from "@/lib/url-analyzer/compare-server";
import type { StructurePage } from "@/lib/keywords/structure";

function capitalizeFirst(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// Valida que el `linkGraph` (Json?) tenga la forma esperada por el crawler.
function parseLinkGraph(raw: unknown): LinkNode[] {
  if (!Array.isArray(raw)) return [];
  const nodes: LinkNode[] = [];
  for (const entry of raw) {
    if (
      entry &&
      typeof entry === "object" &&
      typeof (entry as { url?: unknown }).url === "string" &&
      Array.isArray((entry as { links?: unknown }).links)
    ) {
      const e = entry as { url: string; links: unknown[] };
      nodes.push({ url: e.url, links: e.links.filter((l): l is string => typeof l === "string") });
    }
  }
  return nodes;
}

// Carga todos los datos del informe de un proyecto y mes. Compartido por la
// vista del propietario (/app/.../informe) y la pública de solo lectura
// (/informe/[token]); `basePath` es la ruta sobre la que se montan los enlaces
// de cambio de mes. NO comprueba permisos: quien lo llame debe haberlos
// validado antes (sesión del propietario o token de compartir).
export async function loadInforme(
  id: string,
  sp: { year?: string; month?: string },
  basePath: string
) {

  const project = await prisma.project.findUnique({
    where: { id },
    select: {
      id: true,
      userId: true,
      name: true,
      domain: true,
      isLocalBusiness: true,
      businessName: true,
      address: true,
      gscSiteUrl: true,
      reportConfig: true,
      defaultKeywordStudyId: true,
      user: { select: { brandName: true, brandLogo: true, brandColor: true } },
    },
  });
  if (!project) notFound();

  const now = new Date();
  const rawYear = Number(sp.year);
  const rawMonth = Number(sp.month);
  const year =
    Number.isInteger(rawYear) && rawYear >= 2000 && rawYear <= 3000 ? rawYear : now.getFullYear();
  const month =
    Number.isInteger(rawMonth) && rawMonth >= 1 && rawMonth <= 12 ? rawMonth : now.getMonth() + 1;
  const startOfMonth = new Date(year, month - 1, 1);
  const startOfNextMonth = new Date(year, month, 1);
  const isCurrentMonth = year === now.getFullYear() && month === now.getMonth() + 1;

  function monthHref(y: number, m: number): string {
    return `${basePath}?year=${y}&month=${m}`;
  }
  const prevMonth = month === 1 ? { y: year - 1, m: 12 } : { y: year, m: month - 1 };
  const nextMonth = month === 12 ? { y: year + 1, m: 1 } : { y: year, m: month + 1 };
  const nextDisabled =
    nextMonth.y > now.getFullYear() ||
    (nextMonth.y === now.getFullYear() && nextMonth.m > now.getMonth() + 1);

  const [
    latestAudit,
    rankKeywords,
    studyCount,
    keywordTotal,
    monthCostAgg,
    latestGeogrid,
    completedTodos,
    linksRun,
    competitors,
    structureStudy,
    titulosMetaGens,
    contenidoGens,
    gscSnapshot,
    ga4Snapshot,
  ] = await Promise.all([
    prisma.auditRun.findFirst({
      where: { projectId: id, status: "completed", completedAt: { lt: startOfNextMonth } },
      orderBy: { completedAt: "desc" },
      select: { overallScore: true, categoryScores: true, pagesCrawled: true, completedAt: true, deepChecks: true, deepScore: true },
    }),
    prisma.rankKeyword.findMany({
      where: { projectId: id },
      select: {
        id: true, depth: true,
        keyword: true, device: true, lastPosition: true, bestPosition: true, lastCheckedAt: true,
        // Últimas 2 posiciones → indicador de tendencia (↑/↓/→) sin necesitar
        // el sparkline completo del módulo en vivo.
        positions: { orderBy: { checkedAt: "desc" }, take: 2, select: { position: true } },
      },
    }),
    prisma.keywordStudy.count({ where: { projectId: id } }),
    prisma.keyword.count({ where: { study: { projectId: id } } }),
    prisma.apiUsageLog.aggregate({
      where: { projectId: id, api: "dataforseo", createdAt: { gte: startOfMonth, lt: startOfNextMonth } },
      _sum: { costUsd: true },
    }),
    prisma.geogridRun.findFirst({
      where: { projectId: id, status: "completed", completedAt: { lt: startOfNextMonth } },
      orderBy: { completedAt: "desc" },
      select: {
        keyword: true, gridSize: true, radiusKm: true, centerLat: true, centerLng: true,
        foundCount: true, averagePosition: true, points: true, completedAt: true,
      },
    }),
    prisma.todoItem.findMany({
      where: { projectId: id, done: true, completedAt: { gte: startOfMonth, lt: startOfNextMonth } },
      orderBy: { completedAt: "desc" },
      select: { id: true, text: true, issueType: true, affectedUrls: true, completedAt: true },
    }),
    prisma.auditRun.findFirst({
      where: { projectId: id, status: "completed", linkGraph: { not: Prisma.DbNull } },
      orderBy: { triggeredAt: "desc" },
      select: { linkGraph: true, completedAt: true, triggeredAt: true },
    }),
    prisma.competitor.findMany({
      where: { projectId: id },
      orderBy: { createdAt: "asc" },
      select: { id: true, domain: true, contentGap: true, contentGapAt: true },
    }),
    // Arquitectura de URLs: último estudio con estructura generada. Se traen
    // también sus keywords (volumen real) para poder reconstruir la
    // jerarquía real con buildStructureTree — antes el informe solo pintaba
    // una lista plana de slug/h1, perdiendo la agrupación padre/hijo.
    prisma.keywordStudy.findFirst({
      where: { projectId: id, structure: { not: Prisma.DbNull } },
      orderBy: { updatedAt: "desc" },
      select: {
        structure: true,
        updatedAt: true,
        keywords: { select: { keyword: true, searchVolume: true } },
      },
    }),
    prisma.titleMetaGeneration.findMany({
      where: { projectId: id },
      orderBy: { createdAt: "desc" },
      select: { url: true, variants: true, createdAt: true },
    }),
    prisma.contentGeneration.findMany({
      where: { projectId: id },
      orderBy: { createdAt: "desc" },
      select: { topic: true, model: true, createdAt: true },
    }),
    prisma.gscSnapshot.findFirst({
      where: { projectId: id },
      orderBy: { createdAt: "desc" },
      select: { totals: true, topQueries: true, month: true, rangeDays: true },
    }),
    prisma.ga4Snapshot.findFirst({
      where: { projectId: id },
      orderBy: { createdAt: "desc" },
      select: { totals: true, byChannel: true, month: true, rangeDays: true },
    }),
  ]);

  const monthCost = monthCostAgg._sum.costUsd ? Number(monthCostAgg._sum.costUsd) : 0;
  const cats = (latestAudit?.categoryScores ?? null) as CategoryScores | null;

  const topRank = [...rankKeywords].sort((a, b) => {
    if (a.bestPosition == null && b.bestPosition == null) return 0;
    if (a.bestPosition == null) return 1;
    if (b.bestPosition == null) return -1;
    return a.bestPosition - b.bestPosition;
  });

  // Quién ocupa los 3 primeros puestos en las 10 mejores keywords (SERP real del último chequeo guardado).
  const top3ByKeyword = new Map<string, string[]>();
  for (const k of topRank.slice(0, 10)) {
    const check = await prisma.rankPosition.findFirst({
      where: { rankKeywordId: k.id, NOT: { results: { equals: Prisma.DbNull } } },
      orderBy: { checkedAt: "desc" },
      select: { results: true },
    });
    const res = (check?.results as unknown as Array<{ position: number; domain: string }> | null) ?? [];
    if (res.length > 0) top3ByKeyword.set(k.id, res.slice(0, 3).map((r) => `${r.position}. ${r.domain}`));
  }

  const rankedCount = rankKeywords.filter((k) => k.lastPosition != null).length;

  // Tendencia por keyword: compara las 2 últimas posiciones reales
  // (checkedAt desc) — posición más baja = mejor ranking. null si no hay
  // histórico suficiente todavía.
  function trendFor(positions: { position: number | null }[]): "up" | "down" | "same" | null {
    const [current, previous] = positions;
    if (!current || !previous || current.position == null || previous.position == null) return null;
    if (current.position < previous.position) return "up";
    if (current.position > previous.position) return "down";
    return "same";
  }
  const generationDate = now.toLocaleDateString("es-ES", { day: "numeric", month: "long", year: "numeric" });
  const monthLabel = capitalizeFirst(
    startOfMonth.toLocaleDateString("es-ES", { month: "long", year: "numeric" })
  );

  // --- Enlaces internos: réplica del cálculo de /api/.../enlaces ---
  let linksData: ReportData["links"] = null;
  if (linksRun?.linkGraph) {
    const graph = parseLinkGraph(linksRun.linkGraph as unknown);
    if (graph.length > 0) {
      const nodeSet = new Set(graph.map((g) => g.url));
      const outAdjacency = new Map<string, Set<string>>();
      for (const entry of graph) {
        const targets = new Set<string>();
        for (const link of entry.links) {
          if (link !== entry.url && nodeSet.has(link)) targets.add(link);
        }
        outAdjacency.set(entry.url, targets);
      }
      const incomingCount = new Map<string, number>();
      for (const targets of outAdjacency.values()) {
        for (const target of targets) {
          incomingCount.set(target, (incomingCount.get(target) ?? 0) + 1);
        }
      }
      const ranks = computePageRank(graph);
      const pages = graph
        .map((entry) => ({
          url: entry.url,
          pagerank: ranks.get(entry.url) ?? 0,
          incoming: incomingCount.get(entry.url) ?? 0,
          outgoing: outAdjacency.get(entry.url)?.size ?? 0,
        }))
        .sort((a, b) => b.pagerank - a.pagerank);
      const orphans = pages.filter((p) => p.incoming === 0).map((p) => p.url).sort();
      const topHubs = [...pages].sort((a, b) => b.outgoing - a.outgoing).map((p) => p.url);
      linksData = { pages, orphans, topHubs, auditDate: linksRun.completedAt ?? linksRun.triggeredAt };
    }
  }

  // --- Competidores: tu propia visibilidad + último snapshot por competidor ---
  // Mismos datos que el módulo Competidores (VisibilitySnapshot/Competitor) —
  // ver es gratis, no dispara ninguna llamada nueva a DataForSEO.
  const ownDomain = project.domain ? normalizeDomain(project.domain) : null;
  const ownSnapshot = ownDomain
    ? await prisma.visibilitySnapshot.findFirst({
        where: { projectId: id, domain: ownDomain },
        orderBy: { fetchedAt: "desc" },
        select: { organicTraffic: true, organicKeywords: true, positionBuckets: true, avgPosition: true, topKeywords: true, trafficValue: true, movement: true, fetchedAt: true },
      })
    : null;
  const ownVisibility: ReportData["competitors"]["own"] = ownSnapshot
    ? {
        organicTraffic: ownSnapshot.organicTraffic,
        organicKeywords: ownSnapshot.organicKeywords,
        positionBuckets: (ownSnapshot.positionBuckets ?? null) as PositionBuckets | null,
        avgPosition: ownSnapshot.avgPosition,
        topKeywords: ownSnapshot.topKeywords as TopKeyword[] | null,
        trafficValue: ownSnapshot.trafficValue,
        movement: (ownSnapshot.movement ?? null) as Movement | null,
        fetchedAt: ownSnapshot.fetchedAt,
      }
    : null;

  const competitorSnapshots = await Promise.all(
    competitors.map(async (c) => {
      const snap = await prisma.visibilitySnapshot.findFirst({
        where: { projectId: id, domain: c.domain },
        orderBy: { fetchedAt: "desc" },
        select: { organicTraffic: true, organicKeywords: true, positionBuckets: true, avgPosition: true, topKeywords: true, trafficValue: true, movement: true, fetchedAt: true },
      });
      return {
        domain: c.domain,
        organicTraffic: snap?.organicTraffic ?? null,
        organicKeywords: snap?.organicKeywords ?? null,
        positionBuckets: (snap?.positionBuckets ?? null) as PositionBuckets | null,
        avgPosition: snap?.avgPosition ?? null,
        trafficValue: snap?.trafficValue ?? null,
        movement: (snap?.movement ?? null) as Movement | null,
        topKeywords: (snap?.topKeywords ?? null) as ReportData["competitors"]["items"][number]["topKeywords"],
        contentGap: (c.contentGap ?? null) as ReportData["competitors"]["items"][number]["contentGap"],
        contentGapAt: c.contentGapAt,
        fetchedAt: snap?.fetchedAt ?? null,
      };
    })
  );

  // --- TF-IDF: todos los estudios guardados del proyecto, completos (terms,
  // topics/H2-H3, headingTerms, sources) — ver es gratis, ya están calculados
  // y persistidos (manual o vía el auto-TF-IDF disparado desde Rank Tracking).
  const tfidfRows = await prisma.tfidfResult.findMany({
    where: { projectId: id },
    orderBy: { updatedAt: "desc" },
    select: { keyword: true, result: true, updatedAt: true },
  });
  // --- Visibilidad en IA: última comprobación de cada (pregunta × asistente).
  const aiPrompts = await prisma.aiPrompt.findMany({
    where: { projectId: id },
    orderBy: { createdAt: "asc" },
    select: {
      prompt: true,
      checks: {
        orderBy: { checkedAt: "desc" },
        take: 8,
        select: { platform: true, cited: true, mentioned: true, sources: true },
      },
    },
  });
  const overviewKw = await prisma.rankKeyword.findMany({
    where: { projectId: id, aiOverviewChecks: { some: {} } },
    orderBy: { keyword: "asc" },
    select: {
      keyword: true,
      aiOverviewChecks: { orderBy: { checkedAt: "desc" }, take: 1, select: { hasOverview: true, cited: true, citedRank: true } },
    },
  });
  const overview: NonNullable<ReportData["ia"]>["overview"] = overviewKw.length
    ? {
        checked: overviewKw.length,
        withOverview: overviewKw.filter((k) => k.aiOverviewChecks[0].hasOverview).length,
        cited: overviewKw.filter((k) => k.aiOverviewChecks[0].cited).length,
        items: overviewKw.map((k) => ({ keyword: k.keyword, ...k.aiOverviewChecks[0] })),
      }
    : null;
  let iaData: ReportData["ia"] = overview ? { overview, total: 0, cited: 0, seen: 0, prompts: [], topDomains: [] } : null;
  if (aiPrompts.some((p) => p.checks.length > 0)) {
    const status = (c?: { cited: boolean; mentioned: boolean }) =>
      !c ? null : c.cited ? ("cited" as const) : c.mentioned ? ("mentioned" as const) : ("none" as const);
    const latestAll = aiPrompts.flatMap((p) =>
      (["chatgpt", "perplexity"] as const)
        .map((pl) => p.checks.find((c) => c.platform === pl))
        .filter((c): c is NonNullable<typeof c> => Boolean(c))
    );
    const counts = new Map<string, number>();
    for (const c of latestAll) {
      const doms = (Array.isArray(c.sources) ? (c.sources as { domain?: string }[]) : []).map((s) => s.domain).filter((d): d is string => Boolean(d));
      for (const d of new Set(doms)) counts.set(d, (counts.get(d) ?? 0) + 1);
    }
    iaData = {
      overview,
      total: latestAll.length,
      cited: latestAll.filter((c) => c.cited).length,
      seen: latestAll.filter((c) => c.cited || c.mentioned).length,
      prompts: aiPrompts.map((p) => ({
        prompt: p.prompt,
        chatgpt: status(p.checks.find((c) => c.platform === "chatgpt")),
        perplexity: status(p.checks.find((c) => c.platform === "perplexity")),
      })),
      topDomains: [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([domain, count]) => ({ domain, count })),
    };
  }

  const tfidfData: ReportData["tfidf"] = tfidfRows.map((row) => {
    const r = row.result as {
      terms?: TopKeyword[] | { term: string; tfidf: number; docs: number }[];
      topics?: { text: string; coverage: number; urls: string[] }[];
      headingTerms?: { term: string; count: number }[];
      sources?: string[];
      // top-10 orgánico tal cual lo muestra Google — llega gratis con el SERP
      // que ya pagó el TF-IDF/rank. Se volcaba en BD desde hace poco pero no
      // llegaba al informe; ahora sí (ver renderTfidf en InformeBuilder).
      competitors?: { url: string; title: string; position: number | null; description: string | null }[];
    };
    return {
      keyword: row.keyword,
      terms: Array.isArray(r.terms) ? (r.terms as { term: string; tfidf: number; docs: number }[]) : [],
      topics: Array.isArray(r.topics) ? r.topics : [],
      headingTerms: Array.isArray(r.headingTerms) ? r.headingTerms : [],
      sources: Array.isArray(r.sources) ? r.sources : [],
      competitors: Array.isArray(r.competitors) ? r.competitors : [],
      updatedAt: row.updatedAt,
    };
  });

  // --- Arquitectura de URLs: jerarquía real (padres/hijos), no lista plana ---
  // Reutiliza buildStructureTree, la MISMA función que pinta el árbol en el
  // módulo Arquitectura en vivo — el informe deja de perder la agrupación.
  let arquitectura: ReportData["arquitectura"] = null;
  if (structureStudy?.structure) {
    const s = structureStudy.structure as { pages?: unknown };
    if (Array.isArray(s.pages)) {
      const pages = (s.pages as Array<Record<string, unknown>>).filter(
        (p) => typeof p.slug === "string"
      ) as unknown as StructurePage[];
      const volumeByKeyword = new Map<string, number>();
      for (const k of structureStudy.keywords) {
        if (k.searchVolume != null) volumeByKeyword.set(normalizeKeyword(k.keyword), k.searchVolume);
      }
      const tree = buildStructureTree(pages, volumeByKeyword);
      arquitectura = { tree, pageCount: pages.length, updatedAt: structureStudy.updatedAt };
    }
  }

  // --- Canibalizaciones (best-effort en vivo desde GSC) ---
  let canibalizaciones: ReportData["canibalizaciones"] = null;
  if (project.gscSiteUrl) {
    try {
      const auth = await getGoogleClient(project.userId);
      const range = {
        startDate: new Date(now.getTime() - 90 * 24 * 3600 * 1000).toISOString().slice(0, 10),
        endDate: new Date(now.getTime() - 2 * 24 * 3600 * 1000).toISOString().slice(0, 10),
      };
      const items = await listCannibalizations(auth, project.gscSiteUrl, range);
      canibalizaciones = {
        count: items.length,
        top: items.map((it) => ({
          query: it.query,
          urls: it.pages.length,
          clicks: it.pages.reduce((s, p) => s + p.clicks, 0),
        })),
      };
    } catch (error) {
      // "Google no conectado" es un caso esperado (proyecto sin OAuth vigente) y
      // se ignora en silencio. Cualquier otro error es transitorio (rate limit,
      // GSC caído...) y no debe romper el informe, pero sí queda registrado para
      // poder depurarlo.
      if (!(error instanceof GoogleNotConnectedError)) {
        console.error("[informe] error al calcular canibalizaciones:", error);
      }
      canibalizaciones = null;
    }
  }

  // --- Google / Search Console + Analytics (snapshots) ---
  // Antes esta sección solo leía GscSnapshot — GA4 (sesiones, conversiones,
  // canal principal) no aparecía en el informe pese a estar ya persistido
  // por el panel de Analytics del módulo Google.
  let google: ReportData["google"] = null;
  if (gscSnapshot || ga4Snapshot) {
    const totals = gscSnapshot?.totals as { clicks: number; impressions: number; ctr: number; position: number } | null;
    const qs = (gscSnapshot?.topQueries ?? null) as Array<{ query: string; clicks: number; position: number }> | null;
    const ga4Totals = ga4Snapshot?.totals as { sessions: number; conversions: number } | null;
    const byChannel = (ga4Snapshot?.byChannel ?? null) as Array<{ channel: string; sessions: number }> | null;
    google = {
      month: gscSnapshot?.month ?? ga4Snapshot?.month ?? "",
      rangeDays: gscSnapshot?.rangeDays ?? ga4Snapshot?.rangeDays ?? 0,
      totals: totals ?? { clicks: 0, impressions: 0, ctr: 0, position: 0 },
      topQueries: qs ?? [],
      ga4: ga4Snapshot
        ? {
            sessions: ga4Totals?.sessions ?? 0,
            conversions: ga4Totals?.conversions ?? 0,
            topChannels: (byChannel ?? []).slice(0, 5),
          }
        : null,
    };
  }

  // --- Backlinks: tu último snapshot + el de cada competidor ya trackeado
  // (misma lista de Competidores) — ver es gratis, no dispara ninguna
  // llamada nueva a la API de Backlinks.
  const ownBacklinks = ownDomain
    ? await prisma.backlinkSnapshot.findFirst({
        where: { projectId: id, domain: ownDomain },
        orderBy: { fetchedAt: "desc" },
        select: { rank: true, backlinksTotal: true, referringDomains: true, brokenBacklinks: true, profile: true, fetchedAt: true },
      })
    : null;
  const competitorBacklinks = await Promise.all(
    competitors.map(async (c) => {
      const snap = await prisma.backlinkSnapshot.findFirst({
        where: { projectId: id, domain: c.domain },
        orderBy: { fetchedAt: "desc" },
        select: { rank: true, backlinksTotal: true, referringDomains: true, profile: true, fetchedAt: true },
      });
      const prof = (snap?.profile ?? null) as { spamScore?: number | null; referringIps?: number | null } | null;
      return { domain: c.domain, rank: snap?.rank ?? null, backlinksTotal: snap?.backlinksTotal ?? null, referringDomains: snap?.referringDomains ?? null, spamScore: prof?.spamScore ?? null, referringIps: prof?.referringIps ?? null };
    })
  );
  const backlinksData: ReportData["backlinks"] =
    ownBacklinks || competitorBacklinks.some((c) => c.rank !== null)
      ? {
          own: ownBacklinks
            ? {
                rank: ownBacklinks.rank,
                backlinksTotal: ownBacklinks.backlinksTotal,
                referringDomains: ownBacklinks.referringDomains,
                brokenBacklinks: ownBacklinks.brokenBacklinks,
                spamScore: ((ownBacklinks.profile ?? null) as { spamScore?: number | null } | null)?.spamScore ?? null,
                referringIps: ((ownBacklinks.profile ?? null) as { referringIps?: number | null } | null)?.referringIps ?? null,
                fetchedAt: ownBacklinks.fetchedAt,
              }
            : null,
          competitors: competitorBacklinks,
        }
      : null;

  // --- Velocidad: última medición (móvil) de cada página medida desde Auditoría →
  // Velocidad. Solo lectura de lo guardado; la API de PageSpeed es gratuita.
  const speedRows = await prisma.pageSpeedCheck.findMany({
    where: { projectId: id, strategy: "mobile" },
    orderBy: { fetchedAt: "desc" },
    take: 60,
  });
  const speedSeen = new Set<string>();
  const speedData: ReportData["velocidad"] = [];
  for (const r of speedRows) {
    if (speedSeen.has(r.url)) continue;
    speedSeen.add(r.url);
    speedData.push({
      url: r.url,
      performance: r.performance,
      lcpMs: r.lcpMs,
      cls: r.cls,
      inpMs: r.inpMs,
      fieldCategory: (r.fieldData as { overallCategory?: string | null } | null)?.overallCategory ?? null,
      fetchedAt: r.fetchedAt,
    });
    if (speedData.length >= 10) break;
  }

  // --- Keywords: top N del estudio "General" (Punto 4) por prioridad — antes
  // esta sección solo mostraba totales, ni una keyword listada.
  const keywordsTop = project.defaultKeywordStudyId
    ? await prisma.keyword.findMany({
        where: { studyId: project.defaultKeywordStudyId },
        orderBy: { priority: "desc" },
        take: 20,
        select: { keyword: true, searchVolume: true, difficulty: true, priority: true },
      })
    : [];

  // Cascada: Project.reportConfig (override) → GlobalSetting.INFORME_DEFAULT_CONFIG
  // (default para todos los proyectos) → DEFAULT_SECTIONS/DEFAULT_ORDER (hardcoded).
  const globalBase = await loadGlobalReportConfig();
  const { sections: initialConfig, order: initialOrder } = normalizeReportConfig(
    project.reportConfig,
    globalBase
  );

  const data: ReportData = {
    project: { name: project.name, domain: project.domain, isLocalBusiness: project.isLocalBusiness },
    monthLabel,
    generationDate,
    isCurrentMonth,
    prevHref: monthHref(prevMonth.y, prevMonth.m),
    nextHref: nextDisabled ? null : monthHref(nextMonth.y, nextMonth.m),
    tasks: completedTodos.map((t) => ({
      id: t.id, text: t.text, issueType: t.issueType, affectedUrls: t.affectedUrls, completedAt: t.completedAt,
    })),
    audit: latestAudit
      ? {
          overallScore: latestAudit.overallScore,
          categoryScores: cats,
          pagesCrawled: latestAudit.pagesCrawled,
          completedAt: latestAudit.completedAt,
          deep: (() => {
            const d = latestAudit.deepChecks as unknown as DeepResult | null;
            if (!d) return null;
            return {
              score: d.score,
              categories: CATEGORY_ORDER.map((c) => ({ label: CATEGORY_META[c].short, score: d.categoryScores[c]?.score ?? null })),
              counts: { fail: d.checks.filter((c) => c.status === "fail").length, improve: d.checks.filter((c) => c.status === "improve").length, ok: d.checks.filter((c) => c.status === "ok").length },
              top: d.checks.filter((c) => c.status === "fail" && c.fix).slice(0, 8).map((c) => ({ title: c.title, summary: c.summary, fix: c.fix as string })),
            };
          })(),
        }
      : null,
    authority: gscSnapshot
      ? (() => {
          const totals = gscSnapshot.totals as { impressions?: number; clicks?: number; position?: number } | null;
          return {
            impressions: totals?.impressions ?? 0,
            clicks: totals?.clicks ?? 0,
            queries: Array.isArray(gscSnapshot.topQueries) ? gscSnapshot.topQueries.length : 0,
            position: totals?.position ?? 0,
            month: gscSnapshot.month,
          };
        })()
      : null,
    rank: {
      keywords: rankKeywords.map((k) => ({
        keyword: k.keyword, device: k.device, lastPosition: k.lastPosition,
        bestPosition: k.bestPosition, lastCheckedAt: k.lastCheckedAt, trend: trendFor(k.positions),
      })),
      topRank: topRank.map((k) => ({
        depth: k.depth, top3: top3ByKeyword.get(k.id) ?? [],
        keyword: k.keyword, device: k.device, lastPosition: k.lastPosition,
        bestPosition: k.bestPosition, lastCheckedAt: k.lastCheckedAt, trend: trendFor(k.positions),
      })),
      rankedCount,
    },
    keywords: {
      studyCount,
      keywordTotal,
      top: keywordsTop.map((k) => ({
        keyword: k.keyword, searchVolume: k.searchVolume, difficulty: k.difficulty, priority: k.priority,
      })),
    },
    arquitectura,
    "titulos-meta": titulosMetaGens.map((g) => ({
      url: g.url, variants: g.variants as unknown as { title: string; description: string }[], createdAt: g.createdAt,
    })),
    contenido: contenidoGens.map((g) => ({ topic: g.topic, model: g.model, createdAt: g.createdAt })),
    google,
    canibalizaciones,
    geogrid: latestGeogrid
      ? {
          keyword: latestGeogrid.keyword, gridSize: latestGeogrid.gridSize, radiusKm: latestGeogrid.radiusKm,
          centerLat: latestGeogrid.centerLat, centerLng: latestGeogrid.centerLng,
          foundCount: latestGeogrid.foundCount, averagePosition: latestGeogrid.averagePosition,
          points: latestGeogrid.points as { row: number; col: number; lat: number; lng: number; position: number | null }[] | null,
          completedAt: latestGeogrid.completedAt,
        }
      : null,
    costs: { monthCost },
    links: linksData,
    competitors: { own: ownVisibility, items: competitorSnapshots },
    techComparison: await (async () => {
      const rows = await loadComparisonRows(id, project.domain);
      const analysed = rows.filter((r) => r.analysis);
      if (!analysed.some((r) => r.kind === "competitor") || !analysed.some((r) => r.kind === "self")) return null;
      const c = compareTech(rows);
      return {
        ownPosition: c.ownPosition,
        total: c.total,
        rows: c.ranking.map((r) => {
          const a = rows.find((x) => x.key === r.key)!.analysis!;
          return { name: r.name, self: r.self, overall: r.overall, score: a.score, deepScore: a.deepScore, fails: a.deepCounts?.fail ?? null };
        }),
        behind: c.behind.slice(0, 6).map((b) => ({ title: b.title, okCount: b.okCount, of: b.of })),
      };
    })(),
    backlinks: backlinksData,
    tfidf: tfidfData,
    ia: iaData,
    velocidad: speedData,
  };

  const branding =
    project.user.brandName || project.user.brandLogo
      ? { name: project.user.brandName, logo: project.user.brandLogo, color: project.user.brandColor }
      : null;

  return { projectId: id, data, initialConfig, initialOrder, branding };
}
