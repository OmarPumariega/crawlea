// Google (visto desde octubre de 2026) devuelve los resultados orgánicos como enlaces de redirección:
// `domain: "google.com"` y `url: "https://google.com/goto?url=…"`. El dominio real del resultado solo viaja en
// `breadcrumb` ("https://www.servipyme.com › empresas › abogado › ovi…") y en `website_name`. Sin esto, comparar
// el dominio del proyecto con `item.domain` no encuentra nunca nada ("no posiciona" en todas las keywords).
// Archivo puro (sin imports) para probarlo contra respuestas reales con node --experimental-strip-types.

type Obj = Record<string, unknown>;

export function isGoogleRedirect(item: Obj): boolean {
  const domain = typeof item.domain === "string" ? item.domain.toLowerCase() : "";
  const url = typeof item.url === "string" ? item.url : "";
  return /(^|\.)google\.[a-z.]+$/.test(domain) || /^https?:\/\/(www\.)?google\.[a-z.]+\/(goto|url)\b/i.test(url);
}

// Dominio y URL reales de un item orgánico. `urlExact` es true solo si la ruta venía completa (sin «…»);
// si no, `url` es el origen del dominio y NO la página concreta (la real no se puede recuperar de la redirección).
export function resolveRealResult(item: Obj): { domain: string; url: string | null; urlExact: boolean } | null {
  const breadcrumb = typeof item.breadcrumb === "string" ? item.breadcrumb.trim() : "";
  const parts = breadcrumb.split("›").map((p) => p.trim()).filter(Boolean);
  const first = parts[0] ?? "";
  const m = first.match(/^(https?:\/\/)?([a-z0-9][a-z0-9.-]*\.[a-z]{2,})(:\d+)?$/i);
  let host = m ? m[2].toLowerCase() : null;
  const scheme = m && m[1] ? m[1] : "https://";
  if (!host) {
    const wn = typeof item.website_name === "string" ? item.website_name.trim().toLowerCase() : "";
    if (/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/.test(wn)) host = wn;
  }
  if (!host) return null;
  const rest = parts.slice(1);
  const truncated = rest.some((p) => p === "..." || p === "…" || /(\.\.\.|…)$/.test(p));
  if (rest.length > 0 && !truncated) {
    return { domain: host, url: `${scheme}${host}/${rest.map((p) => encodeURI(p.replace(/\s+/g, "-"))).join("/")}`, urlExact: false };
  }
  return { domain: host, url: `${scheme}${host}/`, urlExact: false };
}

// Reescribe los orgánicos con redirección de Google para que `domain`/`url` sean los reales. El resto
// de items (y los orgánicos que ya traen su dominio) quedan intactos. No muta el original.
export function normalizeOrganicItems<T extends Obj>(items: T[]): T[] {
  return items.map((it) => {
    if (it.type !== "organic" || !isGoogleRedirect(it)) return it;
    const real = resolveRealResult(it);
    if (!real) return it;
    return { ...it, domain: real.domain, url: real.url, original_url: it.url, url_is_approximate: true };
  });
}
