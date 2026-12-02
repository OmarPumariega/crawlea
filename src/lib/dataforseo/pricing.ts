// Estimaciones de coste de DataForSEO para mostrar ANTES de confirmar una
// acción que gasta (estilo WebCEO: "este seguimiento mensual costará X"). Las
// estimaciones se basan en los precios reales verificados contra la API:
//
//   • Rank SERP: depth=10 → 0,002$, depth=100 → 0,020$ → ~0,0002$ por unidad
//     de depth (DataForSEO factura por bloque de 10 resultados).
//   • Maps SERP: ~0,002$ por punto de la rejilla.
//
// El coste REAL es el que devuelve la API en tasks[0].cost (se registra en
// ApiUsageLog); estas funciones son solo una proyección orientativa para la
// confirmación previa del usuario.

const RANK_COST_PER_DEPTH_UNIT = 0.0002;
export const MAPS_COST_PER_POINT = 0.002;
// Chequeos/mes según frecuencia programada (manual no suma: solo al dispararlo).
export const FREQUENCY_PER_MONTH: Record<string, number> = {
  manual: 0,
  daily: 30,
  weekly: 4.33,
  monthly: 1,
  quarterly: 0.33,
};

// Coste de UN chequeo de rank tracking según el depth pedido.
export function rankCheckCostUsd(depth: number): number {
  return Math.round(depth * RANK_COST_PER_DEPTH_UNIT * 1000) / 1000;
}

// Resolución de URLs reales de un SERP (cola estándar de DataForSEO): ~0,0006 $ por cada 10 resultados.
export function resolveUrlsCostUsd(depth: number): number {
  return Math.round(depth * 0.00006 * 10000) / 10000;
}

// Coste mensual estimado de seguir N keywords con un depth y frecuencia dados.
// Las de frecuencia "manual" no contribuyen (no se chequean solas).
export function rankMonthlyCostUsd(count: number, depth: number, frequency: string): number {
  const perMonth = FREQUENCY_PER_MONTH[frequency] ?? 0;
  return Math.round(count * rankCheckCostUsd(depth) * perMonth * 100) / 100;
}

// Coste estimado de una rejilla de geogrid (N×N puntos × Maps SERP por punto).
export function geogridCostUsd(gridSize: number): number {
  return Math.round(gridSize * gridSize * MAPS_COST_PER_POINT * 1000) / 1000;
}

// DataForSEO Labs (competidores). Precio real publicado por DataForSEO para
// estos endpoints: 0,012$ por tarea (fijo, cada llamada) + 0,00012$ por ítem
// devuelto (dataforseo.com/pricing/dataforseo-labs/dataforseo-google-api).
// Verificado contra los 3 costes reales ya registrados en ApiUsageLog: coinciden
// exactamente con esta fórmula (antes se asumía 0,01$/resultado, ~83x el precio
// real, lo que inflaba la estimación mostrada al usuario muy por encima del
// coste real). El coste REAL sigue siendo el que devuelve la API
// (registrado en ApiUsageLog); esto es solo orientativo, para que el usuario
// sepa cuánto cuesta ANTES de lanzar el análisis o el content gap.
const LABS_TASK_COST_USD = 0.012;
const LABS_ITEM_COST_USD = 0.00012;
// DataForSEO cobra por ítem REALMENTE devuelto, no por el `limit` pedido — así
// que pedir el máximo (1000, el techo real de ranked_keywords/domain_intersection)
// no encarece el caso normal (un dominio con 15 keywords sigue costando lo de 15),
// solo evita que un dominio grande se quede corto en la lista.
// Keywords (Módulo 1) — también DataForSEO Labs, misma tarifa que Competidores:
// 0,012$ por tarea + 0,00012$ por keyword devuelta (verificado contra los costes
// reales en producción: 40 keywords → 0,0168$; las que Labs no devuelve no se
// cobran). Antes se estimaba 0,01$ POR RESULTADO en sugerencias (20-40 veces el
// coste real, y bloqueaba al plan Gratis) y una tarifa plana de 0,10$ al pegar lista.
// Coste de una búsqueda de sugerencias (nº de resultados pedidos).
export function suggestionsCostUsd(limit: number): number {
  return Math.round((LABS_TASK_COST_USD + limit * LABS_ITEM_COST_USD) * 1000) / 1000;
}
// Ubicaciones locales (comunidad, provincia, ciudad): Labs no las admite, así que el volumen sale
// de Google Ads. Tarifa por petición, no por resultado: keywords_for_keywords ≈0,075 $ (precio
// de la documentación de DataForSEO) y search_volume 0,09 $ (medido).
export const LOCAL_SUGGESTIONS_COST_USD = 0.075;
export const LOCAL_VOLUME_COST_USD = 0.09;
export function suggestionsCostForLocation(isCountry: boolean, limit: number): number {
  return isCountry ? suggestionsCostUsd(limit) : LOCAL_SUGGESTIONS_COST_USD;
}
// Coste de resolver N keywords (volumen, intención, dificultad y estacionalidad
// en una sola llamada de Keyword Overview).
export function keywordOverviewCostUsd(count: number): number {
  return Math.round((LABS_TASK_COST_USD + count * LABS_ITEM_COST_USD) * 1000) / 1000;
}

// Medidos en producción: competitors_domain ≈ 0,013 $ (8 resultados), historical_rank_overview ≈ 0,127 $,
// backlinks/anchors y bulk_new_lost ≈ 0,024 $ cada uno.
export const DISCOVER_COMPETITORS_LIMIT = 20;
export function discoverCompetitorsCostUsd(): number {
  return Math.round((LABS_TASK_COST_USD + DISCOVER_COMPETITORS_LIMIT * LABS_ITEM_COST_USD) * 1000) / 1000;
}
export const TRAFFIC_HISTORY_COST_USD = 0.13;
export const BACKLINK_ANCHORS_COST_USD = 0.05;

export const COMPETITORS_ANALYZE_DEFAULT_LIMIT = 1000;
export const COMPETITORS_GAP_DEFAULT_LIMIT = 1000;

// "Analizar" = domain_rank_overview (1 tarea + 1 ítem) + ranked_keywords (1 tarea + limit ítems).
export function competitorAnalysisCostUsd(limit = COMPETITORS_ANALYZE_DEFAULT_LIMIT): number {
  const overview = LABS_TASK_COST_USD + LABS_ITEM_COST_USD;
  const ranked = LABS_TASK_COST_USD + limit * LABS_ITEM_COST_USD;
  return Math.round((overview + ranked) * 1000) / 1000;
}
// "Content gap" = domain_intersection (1 tarea + limit ítems).
export function contentGapCostUsd(limit = COMPETITORS_GAP_DEFAULT_LIMIT): number {
  return Math.round((LABS_TASK_COST_USD + limit * LABS_ITEM_COST_USD) * 1000) / 1000;
}

// Backlinks (Tier 3) — API de Backlinks de DataForSEO, producto SEPARADO del
// resto (Labs/SERP/Keywords Data/Maps): a diferencia de todo lo anterior en
// este archivo, esto es gasto genuinamente nuevo, no reutiliza ninguna
// llamada ya pagada. TODO: precio no verificado contra
// dataforseo.com/pricing/backlinks-api — placeholder razonable a corregir
// antes de confiar en la insignia de coste mostrada al usuario. El guard de
// tope de gasto real (assertWithinSpendLimit) no depende de esto — usa el
// coste REAL devuelto por la API en cada respuesta (tasks[0].cost).
const BACKLINKS_SUMMARY_TASK_COST_USD = 0.02;
const BACKLINKS_LIST_TASK_COST_USD = 0.02;
const BACKLINKS_LIST_ITEM_COST_USD = 0.0002;
export const BACKLINKS_LIST_DEFAULT_LIMIT = 20;

export function backlinkAnalysisCostUsd(limit = BACKLINKS_LIST_DEFAULT_LIMIT): number {
  const summary = BACKLINKS_SUMMARY_TASK_COST_USD;
  const list = BACKLINKS_LIST_TASK_COST_USD + limit * BACKLINKS_LIST_ITEM_COST_USD;
  return Math.round((summary + list) * 1000) / 1000;
}

// On-Page API (instant_pages), análisis on-page de una página suelta
// (Competidores → "Analizar página"). Precio verificado contra una llamada
// real a la API con enable_javascript:true (necesario para ver páginas de
// competidores que dependen de JS): $0.0015/página — el coste real sigue
// siendo el que devuelve la API (registrado en ApiUsageLog).
export const ONPAGE_ANALYSIS_COST_USD = 0.0015;
export function onPageAnalysisCostUsd(): number {
  return ONPAGE_ANALYSIS_COST_USD;
}
