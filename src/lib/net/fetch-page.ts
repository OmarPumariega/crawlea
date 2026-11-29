// Descarga segura de una página con respaldo con/sin «www»: muchas webs solo
// funcionan en una de las dos variantes (la otra no resuelve o tiene un
// certificado roto). Solo se reintenta si la conexión FALLA (no por un 404 ni
// por un timeout), y si tampoco la otra funciona se devuelve el error original.
import { safeFetchHtml, SafeFetchError, type SafeFetchResult } from "@/lib/net/safe-fetch";

export async function fetchPageWithHostFallback(rawUrl: string): Promise<SafeFetchResult> {
  try {
    return await safeFetchHtml(rawUrl);
  } catch (e) {
    if (!(e instanceof SafeFetchError) || e.code !== "fetch_failed") throw e;
    let alt: URL;
    try {
      alt = new URL(rawUrl);
    } catch {
      throw e;
    }
    // Solo dominios con nombre (no IPs ni hosts sin punto).
    if (!alt.hostname.includes(".") || /^[\d.]+$/.test(alt.hostname) || alt.hostname.includes(":")) throw e;
    alt.hostname = alt.hostname.startsWith("www.") ? alt.hostname.slice(4) : `www.${alt.hostname}`;
    try {
      return await safeFetchHtml(alt.toString());
    } catch {
      throw e;
    }
  }
}
