import { alertAiOverviewChange } from "@/lib/notifications/alerts";
import { prisma } from "@/lib/db/prisma";
import { assertWithinSpendLimit } from "@/lib/dataforseo/spend";
import { rankCheckCostUsd } from "@/lib/dataforseo/pricing";
import { checkSerpRank, normalizeDomain } from "@/lib/rank/serp";
import { madridDayBounds } from "@/lib/rank/day-guard";
import { planAllowsModule } from "@/lib/plans";
import { queueUrlResolution } from "@/lib/rank/resolve";
import { AI_OVERVIEW_EXTRA_COST_USD } from "@/lib/ai-visibility/overview";

// Comprueba la posición orgánica de una RankKeyword contra DataForSEO SERP y
// persiste el resultado: una nueva fila en RankPosition (histórico) + la
// actualización de lastPosition/bestPosition/lastCheckedAt + una fila de
// ApiUsageLog con el coste real. Una sola implementación del chequeo,
// compartida por el botón "comprobar ahora" (síncrono, UI), el cron
// (programado, job.ts) y la creación de keywords — sin duplicar lógica.
//
// >>> REGLA DE NEGOCIO: máximo un chequeo real por keyword y por día natural
// (Europe/Madrid). <<< El primer chequeo del día fija la posición y la
// deja inamovible hasta mañana: cualquier llamada posterior (manual o del
// cron) devuelve esa posición SIN llamar a la API ni crear fila nueva
// (gratis). Sin esto, pulsar "comprobar" varias veces en un día generaba
// varias RankPosition y la posición fluctuaba con cada SERP (Google
// personaliza/varía entre consultas) — no había estabilidad. Bloqueo
// estricto, sin override. Los fallos reales de API (excepción) sí permiten
// reintentar, porque en ese caso no llega a crearse RankPosition.
export async function checkRankKeyword(rankKeywordId: string): Promise<{
  position: number | null;
  projectId: string;
  keyword: string;
  locationCode: number;
  languageCode: string;
  device: string;
  // true = el chequeo NO se hizo contra la API: ya existía uno para hoy y se
  // ha devuelto la posición fijada. La UI lo usa para avisar en vez de
  // mostrar un cambio engañoso.
  fromCache: boolean;
  checkedAt?: string;
}> {
  const rk = await prisma.rankKeyword.findUnique({
    where: { id: rankKeywordId },
    include: { project: true },
  });
  if (!rk) throw new Error("Keyword de seguimiento no encontrada");
  if (!rk.project.domain) {
    throw new Error("El proyecto no tiene dominio configurado");
  }

  // Guard "un chequeo por día natural" (Europe/Madrid). Si hoy ya hay una
  // RankPosition (da igual su valor, incluido null = no posiciona), se
  // devuelve esa posición fijada sin gastar ni tocar el histórico. La query
  // aprovecha el índice @@index([rankKeywordId, checkedAt]).
  const { start, end } = madridDayBounds();
  const todays = await prisma.rankPosition.findFirst({
    where: { rankKeywordId: rk.id, checkedAt: { gte: start, lt: end } },
    orderBy: { checkedAt: "desc" },
  });
  // Un «sin posición» de hoy guardado SIN el SERP completo es de antes de corregir la lectura de los dominios
  // (Google devolvía los resultados como google.com/goto): no es una medición fiable y se permite repetirla.
  const todaysIsReliable = todays && !(todays.position === null && todays.results === null);
  if (todays && todaysIsReliable) {
    return {
      position: todays.position,
      projectId: rk.projectId,
      keyword: rk.keyword,
      locationCode: rk.locationCode,
      languageCode: rk.languageCode,
      device: rk.device,
      fromCache: true,
      checkedAt: todays.checkedAt.toISOString(),
    };
  }

  // Tope de gasto: bloquea ANTES de la llamada (no gastar si ya estamos en el
  // límite mensual). Solo se evalúa para chequeos reales (los cacheados no
  // gastan).
  // Si la cuenta tiene Visibilidad IA, el mismo SERP pide también el AI Overview
  // de Google (sin llamada extra) y se anota en el módulo; las cuentas sin ese
  // módulo no pagan el posible extra. El admin de la plataforma siempre lo tiene.
  const owner = await prisma.user.findUnique({
    where: { id: rk.project.userId },
    select: { plan: true, role: true },
  });
  const withAiOverview = !!owner && (owner.role === "admin" || planAllowsModule(owner.plan, "ia"));

  await assertWithinSpendLimit(rk.projectId, rankCheckCostUsd(rk.depth) + (withAiOverview ? AI_OVERVIEW_EXTRA_COST_USD : 0));

  const projectDomain = normalizeDomain(rk.project.domain);

  // Competidores trackeados del proyecto (módulo Competidores) — se
  // localizan en el MISMO SERP que ya se paga para la keyword propia, coste
  // marginal cero. No es una llamada nueva, solo se deja de descartar dato
  // que ya venía en la respuesta.
  const competitors = await prisma.competitor.findMany({
    where: { projectId: rk.projectId },
    select: { domain: true },
  });

  const { rank, costUsd, competitors: competitorRanks, aiOverview, panorama, results } = await checkSerpRank({
    keyword: rk.keyword,
    locationCode: rk.locationCode,
    languageCode: rk.languageCode,
    device: rk.device,
    projectDomain,
    depth: rk.depth,
    competitorDomains: competitors.map((c) => c.domain),
    withAiOverview,
  });

  const prevOverview = aiOverview
    ? await prisma.aiOverviewCheck.findFirst({
        where: { rankKeywordId: rk.id },
        orderBy: { checkedAt: "desc" },
        select: { hasOverview: true, cited: true },
      })
    : null;

  const now = new Date();
  await prisma.$transaction([
    prisma.rankPosition.create({
      data: {
        rankKeywordId: rk.id,
        checkedAt: now,
        position: rank.position,
        url: rank.url,
        // Copy con el que Google mostraba la URL del proyecto en este chequeo
        // (llega gratis en el mismo SERP que ya pagamos). El histórico conserva
        // la evolución del título/meta descripción a lo largo del tiempo.
        title: rank.title,
        description: rank.description,
        // Panorama del SERP de ese día (bloques, pack local, snippet…): permite ver
        // cuándo aparece un AI Overview o un mapa en una búsqueda que sigues.
        serp: panorama ? (JSON.parse(JSON.stringify(panorama)) as object) : undefined,
        // SERP orgánico completo: quién sale y en qué posición (hasta el depth de la keyword).
        results: results && results.length > 0 ? (JSON.parse(JSON.stringify(results)) as object) : undefined,
      },
    }),
    prisma.rankKeyword.update({
      where: { id: rk.id },
      data: {
        lastPosition: rank.position,
        lastCheckedAt: now,
        // bestPosition solo mejora (baja) cuando hay posición real; un
        // "fuera del top-100" no empeora el histórico de mejor.
        bestPosition:
          rank.position !== null
            ? rk.bestPosition === null
              ? rank.position
              : Math.min(rk.bestPosition, rank.position)
            : rk.bestPosition,
      },
    }),
    ...(aiOverview
      ? [
          prisma.aiOverviewCheck.create({
            data: {
              rankKeywordId: rk.id,
              checkedAt: now,
              hasOverview: aiOverview.hasOverview,
              cited: aiOverview.cited,
              citedRank: aiOverview.citedRank,
              references: aiOverview.references,
              excerpt: aiOverview.excerpt,
              // El coste va dentro del chequeo de posición (una sola llamada).
              costUsd: null,
            },
          }),
        ]
      : []),
    ...(competitors.length > 0
      ? [
          prisma.rankCompetitorPosition.createMany({
            data: competitors.map((c) => ({
              rankKeywordId: rk.id,
              competitorDomain: c.domain,
              checkedAt: now,
              position: competitorRanks[c.domain]?.position ?? null,
              url: competitorRanks[c.domain]?.url ?? null,
              title: competitorRanks[c.domain]?.title ?? null,
              description: competitorRanks[c.domain]?.description ?? null,
            })),
          }),
        ]
      : []),
  ]);

  if (aiOverview) {
    await alertAiOverviewChange(rk.projectId, rk.id, rk.keyword, prevOverview, { hasOverview: aiOverview.hasOverview, cited: aiOverview.cited });
  }

  if (costUsd !== null) {
    await prisma.apiUsageLog.create({
      data: {
        projectId: rk.projectId,
        api: "dataforseo",
        endpoint: "modulo5.rankcheck",
        model: null,
        costUsd,
      },
    });
  }

  // Aprovecha el SERP recién pagado (y ya en SerpCache) para alimentar el
  // TF-IDF automáticamente: scraping del top-10 + cálculo + persistencia en
  // TfidfResult. Vive AQUÍ (no en cada route handler) para que TODO flujo que
  // chequea posición lo dispare de una sola vez: "comprobar ahora", "comprobar
  // todas", añadir keyword nueva, el cron diario y el "Lanzar análisis".
  // Fire-and-forget: no bloquea la respuesta al usuario (el scraping son 10
  // páginas y puede tardar varios segundos). El SERP ya está cacheado así que
  // es gratis — nunca se paga un segundo SERP para el TF-IDF.
  // Si Google ocultó las direcciones de algunos resultados (google.com/goto), se encola su resolución en la cola
  // estándar de DataForSEO (barata, unos minutos): al terminar completa las URLs y lanza el TF-IDF con las páginas
  // exactas. Si todas las URLs ya eran reales, el TF-IDF se lanza ya.
  const needsResolution = !!results && results.some((r) => !r.urlExact);
  if (needsResolution) {
    await queueUrlResolution({
      projectId: rk.projectId,
      rankKeywordId: rk.id,
      keyword: rk.keyword,
      locationCode: rk.locationCode,
      languageCode: rk.languageCode,
      device: rk.device,
      depth: rk.depth,
    });
  } else {
    import("@/lib/tfidf/auto")
      .then(({ autoRunTfidf }) =>
        autoRunTfidf({
          projectId: rk.projectId,
          keyword: rk.keyword,
          locationCode: rk.locationCode,
          languageCode: rk.languageCode,
          device: rk.device,
        })
      )
      .catch((e) => console.error(`[rank→tfidf] keyword "${rk.keyword}":`, e));
  }

  return {
    position: rank.position,
    projectId: rk.projectId,
    keyword: rk.keyword,
    locationCode: rk.locationCode,
    languageCode: rk.languageCode,
    device: rk.device,
    fromCache: false,
    checkedAt: now.toISOString(),
  };
}
