import { postTask } from "@/lib/dataforseo/client";
import { getCachedSerpEntry, saveSerpCache, parseSerpExtras, type CachedSerpItem } from "@/lib/dataforseo/serp-cache";
import { parseOwnResult, type SerpPanorama } from "@/lib/serp/panorama";
import { madridDayBounds } from "@/lib/rank/day-guard";
import { normalizeOrganicItems } from "@/lib/serp/real-domain";
import { extractOrganicResults, type OrganicResult } from "@/lib/serp/organic-results";
import { parseAiOverview, type AiOverviewResult, type Item as AioItem } from "@/lib/ai-visibility/overview";

// Cliente de SERP de DataForSEO (Módulo 5 — Rank Tracking). Llama al
// endpoint Live Advanced de orgánicos de Google y localiza en qué posición
// aparece el dominio del proyecto. Principio del proyecto: nada se inventa,
// la posición proviene del rank_absolute real del item orgánico coincidente.

// Profundidad por defecto del SERP = top-10. La mayoría del valor accionable
// del rank tracking está en página 1; depth mayor (30/50/100) solo para
// keywords donde interesa ver posiciones profundas. DataForSEO factura por
// bloque de 10 resultados, así que depth=10 es ~10x más barato que depth=100.
export const DEFAULT_DEPTH = 10;
export const ALLOWED_DEPTHS = [10, 30, 50, 100] as const;

export type SerpRank = {
  position: number | null; // null = el dominio no apareció en el depth pedido
  url: string | null; // URL del proyecto que posiciona
  // title y snippet (description) del resultado tal como lo muestra Google.
  // Llegan gratis en el mismo item orgánico que ya pagamos; antes se tiraban.
  // Se devuelven aquí para que el histórico de Rank Position conserve el copy
  // que Google mostraba en cada fecha (auditoría de evolución de título/meta).
  title: string | null;
  description: string | null;
};

export type SerpResult = {
  rank: SerpRank;
  costUsd: number | null;
  // Posición de cada dominio competidor DENTRO DEL MISMO SERP ya pagado —
  // coste marginal cero, antes se descartaba. Clave = dominio competidor tal
  // cual se pidió (normalizado por el caller).
  competitors: Record<string, SerpRank>;
  // AI Overview del mismo SERP (solo si se pidió `withAiOverview` y la llamada
  // fue fresca; undefined = no medido, p.ej. SERP servido desde caché).
  aiOverview?: Omit<AiOverviewResult, "costUsd">;
  // Panorama del SERP (bloques, pack local, snippet destacado, cómo se ve tu
  // resultado). Del SERP fresco, o de SerpCache si se sirvió de caché.
  panorama?: SerpPanorama | null;
  // SERP orgánico completo de esta consulta (hasta el depth): quién sale y en qué posición. Solo si la
  // consulta fue fresca; un SERP servido desde caché guarda únicamente el top-10 (ver cachedResults).
  results?: OrganicResult[];
};

// Normaliza el dominio de un proyecto a su forma registrable: quita esquema,
// "www." inicial y path. "https://www.demo-seo.com/" → "demo-seo.com".
export function normalizeDomain(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/.*$/, "")
    .trim();
}

// ¿El dominio del item (DataForSEO siempre lo da con subdominio, ej.
// "blog.demo-seo.com") pertenece al dominio del proyecto? Match exacto o por
// sufijo (cualquier subdominio cuenta como del proyecto).
export function domainMatches(itemDomain: string, projectDomain: string): boolean {
  const item = itemDomain.toLowerCase().replace(/^www\./, "");
  const proj = projectDomain.toLowerCase();
  return item === proj || item.endsWith("." + proj);
}

type OrganicItem = {
  type?: string;
  rank_absolute?: number;
  domain?: string;
  url?: string;
  title?: string;
  description?: string;
};

// Forma común de un item posicionable, sea que venga fresco de la API (ya
// filtrado a type:"organic") o de una fila de SerpCache — permite compartir
// la lógica de "mejor posición de un dominio" entre ambos caminos.
type MatchableItem = {
  domain: string;
  position: number | null;
  url: string | null;
  title: string | null;
  description: string | null;
};

// El dominio puede aparecer varias veces (varias URLs del mismo dominio). Nos
// quedamos con la mejor posición (más baja = más arriba).
function bestMatchFrom(items: MatchableItem[], domain: string): SerpRank {
  let bestPosition: number | null = null;
  let bestUrl: string | null = null;
  let bestTitle: string | null = null;
  let bestDescription: string | null = null;
  for (const item of items) {
    if (!domainMatches(item.domain, domain)) continue;
    if (item.position === null) continue;
    if (bestPosition === null || item.position < bestPosition) {
      bestPosition = item.position;
      bestUrl = item.url;
      bestTitle = item.title;
      bestDescription = item.description;
    }
  }
  return { position: bestPosition, url: bestUrl, title: bestTitle, description: bestDescription };
}

function buildResultFromMatchable(
  items: MatchableItem[],
  projectDomain: string,
  competitorDomains: string[]
): SerpResult {
  const competitors: Record<string, SerpRank> = {};
  for (const domain of competitorDomains) {
    competitors[domain] = bestMatchFrom(items, domain);
  }
  return {
    rank: bestMatchFrom(items, projectDomain),
    costUsd: null, // servido desde caché — gratis
    competitors,
  };
}

export async function checkSerpRank(params: {
  keyword: string;
  locationCode: number;
  languageCode: string;
  device: string;
  projectDomain: string; // ya normalizado (sin esquema/www)
  depth?: number; // 10/30/50/100, default DEFAULT_DEPTH
  // Dominios de competidores (Módulo Competidores) a localizar en el mismo
  // SERP — opcional, no cambia el coste de la llamada.
  competitorDomains?: string[];
  // Pide también el AI Overview de Google (load_async_ai_overview): mismo SERP,
  // sin una llamada extra; la API puede facturar hasta +0,002$ cuando Google lo
  // carga de forma asíncrona (y lo reembolsa si no hay AI Overview).
  withAiOverview?: boolean;
}): Promise<SerpResult> {
  const { keyword, locationCode, languageCode, device, projectDomain } = params;
  const depth = params.depth ?? DEFAULT_DEPTH;
  const competitorDomains = params.competitorDomains ?? [];

  // Reutiliza el SERP de HOY si otro módulo (TF-IDF, "Optimizar URL
  // existente") ya lo pagó para esta misma keyword+ubicación+idioma+
  // dispositivo — mismo dato, mismo día, coste cero. Solo aplica a depth<=10:
  // el caché nunca guarda más de top-10, así que para depth mayor SIEMPRE se
  // paga fresco (si no, un dominio que solo aparece más abajo del top-10
  // parecería "no encontrado" cuando en realidad la llamada real sí lo vería).
  if (depth <= 10) {
    const { start: todayStart } = madridDayBounds();
    const cachedEntry = await getCachedSerpEntry({
      keyword,
      locationCode,
      languageCode,
      device,
      freshAfter: todayStart,
    });
    // Una entrada guardada con la redirección de Google (domain "google.com") no sirve para localizar nada: se vuelve a pedir.
    if (cachedEntry && cachedEntry.results.length > 0 && !cachedEntry.results.every((c) => /(^|\.)google\./.test(c.domain))) {
      const cachedItems: MatchableItem[] = cachedEntry.results.map((c) => ({
        domain: c.domain,
        position: c.position ?? null,
        url: c.url || null,
        title: c.title || null,
        description: c.description ?? null,
      }));
      return { ...buildResultFromMatchable(cachedItems, projectDomain, competitorDomains), panorama: cachedEntry.panorama };
    }
  }

  const task = await postTask(
    "/v3/serp/google/organic/live/advanced",
    {
      keyword,
      location_code: locationCode,
      language_code: languageCode,
      device,
      depth,
      ...(params.withAiOverview ? { load_async_ai_overview: true } : {}),
    },
    "rank"
  );

  // Cadena a los orgánicos: tasks[0].result[0].items.
  const resultArr = Array.isArray(task.result) ? (task.result as Array<Record<string, unknown>>) : [];
  const resultObj = resultArr[0] ?? {};
  // Google devuelve los orgánicos como redirecciones (domain "google.com"): se recupera el dominio real.
  const rawItems = Array.isArray(resultObj.items) ? (resultObj.items as Array<Record<string, unknown>>) : [];
  const allItems = normalizeOrganicItems(rawItems);
  const organicResults = extractOrganicResults(rawItems, depth);
  const exactByPosition = new Map(organicResults.map((r) => [r.position, r.urlExact]));
  const organicItems: MatchableItem[] = [];
  for (const raw of allItems) {
    const item = raw as OrganicItem;
    if (item.type !== "organic") continue;
    organicItems.push({
      domain: typeof item.domain === "string" ? item.domain : "",
      position: typeof item.rank_absolute === "number" ? item.rank_absolute : null,
      url: typeof item.url === "string" ? item.url : null,
      title: typeof item.title === "string" ? item.title : null,
      description: typeof item.description === "string" ? item.description : null,
    });
  }

  // Funcionalidades del SERP más allá de los orgánicos — misma respuesta ya
  // pagada, nunca se inspeccionaban (solo se miraba type:"organic"). Se
  // guardan en el mismo SerpCache que ya escribe este chequeo, coste cero.
  const serpExtras = parseSerpExtras(allItems, typeof resultObj.se_results_count === "number" ? resultObj.se_results_count : null);
  const { peopleAlsoAsk, relatedSearches, featuredSnippet } = serpExtras;

  // Guarda el top-10 orgánico en la caché de SERP para que el TF-IDF (u otros
  // módulos) lo reutilice sin pagar otro SERP. CON await: el caller (check.ts)
  // dispara autoRunTfidf justo después, que lee getCachedSerp — si esto no se
  // hubiera resuelto aún, el TF-IDF no encontraría el cache y pediría OTRO
  // SERP pagando dos veces por el mismo dato. Una upsert es rápida; no merece
  // la pena el riesgo de carrera por ahorrar unos ms.
  // Además de url/title/domain, guardamos position (rank_absolute) y
  // description (snippet): llegan gratis en el mismo item que ya pagamos y
  // son justo lo que el TF-IDF necesita para mostrar "cómo posiciona Google
  // al competidor" como ejemplo de copy. Antes se tiraban.
  const topForCache: CachedSerpItem[] = organicItems.slice(0, 10).map((item) => ({
    url: item.url ?? "",
    title: item.title ?? "",
    domain: item.domain,
    position: item.position ?? undefined,
    description: item.description ?? undefined,
    urlExact: item.position !== null ? exactByPosition.get(item.position) : undefined,
  }));
  if (topForCache.length > 0) {
    await saveSerpCache({
      keyword,
      locationCode,
      languageCode,
      device,
      results: topForCache,
      peopleAlsoAsk,
      relatedSearches,
      featuredSnippet,
      panorama: serpExtras.panorama,
    });
  }

  const result = buildResultFromMatchable(organicItems, projectDomain, competitorDomains);
  return {
    ...result,
    costUsd: typeof task.cost === "number" ? task.cost : null,
    results: organicResults,
    ...(params.withAiOverview ? { aiOverview: parseAiOverview(allItems as AioItem[], projectDomain) } : {}),
    panorama: serpExtras.panorama ? { ...serpExtras.panorama, own: parseOwnResult(allItems, (d) => domainMatches(d, projectDomain)) } : null,
  };
}
