// Lista completa de resultados orgánicos de un SERP (quién sale y en qué posición), lista para guardar en
// RankPosition.results y mostrar en Rank Tracking. Archivo puro (solo imports relativos).
import { isGoogleRedirect, resolveRealResult } from "./real-domain";

type Obj = Record<string, unknown>;

export type OrganicResult = {
  position: number; // rank_absolute: posición real en la página de Google
  domain: string; // dominio real (sin www)
  url: string | null; // URL del resultado; si urlExact=false es solo el origen/ruta aproximada
  urlExact: boolean; // true = URL real y completa; false = Google solo dejó pasar el dominio
  title: string | null;
  description: string | null;
  breadcrumb: string | null;
  sitelinks: number; // nº de enlaces de sitio bajo el resultado
  rating: number | null;
  isVideo: boolean;
  isFeatured: boolean;
};

const s = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);
const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function extractOrganicResults(items: Obj[], limit = 100): OrganicResult[] {
  const out: OrganicResult[] = [];
  for (const it of items) {
    if (it.type !== "organic") continue;
    const position = n(it.rank_absolute);
    if (position === null) continue;
    let domain = (s(it.domain) ?? "").toLowerCase().replace(/^www\./, "");
    let url = s(it.url);
    let urlExact = true;
    if (isGoogleRedirect(it)) {
      const real = resolveRealResult(it);
      if (real) {
        domain = real.domain.replace(/^www\./, "");
        url = real.url;
      }
      urlExact = false;
    }
    const rating = it.rating && typeof it.rating === "object" ? n((it.rating as Obj).value) : null;
    out.push({
      position,
      domain,
      url,
      urlExact,
      title: s(it.title),
      description: s(it.description),
      breadcrumb: s(it.breadcrumb),
      sitelinks: Array.isArray(it.links) ? it.links.length : 0,
      rating,
      isVideo: it.is_video === true,
      isFeatured: it.is_featured_snippet === true,
    });
    if (out.length >= limit) break;
  }
  return out.sort((a, b) => a.position - b.position);
}

// Busca, entre los resultados ya resueltos (URL real), el que corresponde a uno aproximado: mismo dominio y mismo
// título; si el título no coincide, el único resultado de ese dominio. null si es ambiguo (nunca se adivina).
export function findResolved(domain: string, title: string | null, resolved: OrganicResult[]): OrganicResult | null {
  const norm = (t: string | null) => (t ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  const sameDomain = resolved.filter((r) => r.urlExact && r.domain === domain);
  if (sameDomain.length === 0) return null;
  const byTitle = sameDomain.filter((r) => norm(r.title) === norm(title) && norm(title) !== "");
  if (byTitle.length >= 1) return byTitle[0];
  return sameDomain.length === 1 ? sameDomain[0] : null;
}

// Completa las URLs de una lista guardada con los resultados resueltos. Devuelve la lista nueva y cuántas completó.
export function applyResolvedUrls(existing: OrganicResult[], resolved: OrganicResult[]): { results: OrganicResult[]; fixed: number } {
  let fixed = 0;
  const results = existing.map((r) => {
    if (r.urlExact) return r;
    const hit = findResolved(r.domain, r.title, resolved);
    if (!hit || !hit.url) return r;
    fixed++;
    return { ...r, url: hit.url, urlExact: true };
  });
  return { results, fixed };
}
