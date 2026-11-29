// Descarga una URL, la analiza (comprobaciones del Analizador + revisión
// profunda) y guarda el resultado. Lo usan la ruta del Analizador (análisis a
// mano) y el análisis automático de la página de cada competidor, así que el
// resultado es idéntico en los dos casos. Gratis: solo descarga y analiza.
import { prisma } from "@/lib/db/prisma";
import { fetchPageWithHostFallback } from "@/lib/net/fetch-page";
import { analyzeHtml, type AnalysisResult } from "@/lib/url-analyzer/analyze";
import { normalizeUrl } from "@/lib/seo/normalize-url";
import { runDeepAudit } from "@/lib/audit/deep";
import { getPsiMetrics } from "@/lib/audit/psi";

export async function analyzeAndSave(opts: {
  projectId: string;
  url: string;
  keyword?: string | null;
  competitorId?: string | null;
  // Para el análisis a mano: sugerir la keyword de Rank Tracking si no se escribe.
  resolveKeyword?: (finalUrl: string) => Promise<string | null>;
}): Promise<{
  id: string;
  createdAt: Date;
  result: AnalysisResult;
  keywordAuto: boolean;
  previous: { score: number; createdAt: Date } | null;
}> {
  // Los errores de descarga (SafeFetchError) los gestiona quien llama.
  const page = await fetchPageWithHostFallback(opts.url);

  let keyword = (opts.keyword ?? "").trim();
  let keywordAuto = false;
  if (!keyword && opts.resolveKeyword) {
    const k = await opts.resolveKeyword(page.finalUrl).catch(() => null);
    if (k) {
      keyword = k;
      keywordAuto = true;
    }
  }

  // PageSpeed arranca ya (tarda varios segundos); solo si hay clave configurada.
  const psiPromise = getPsiMetrics(page.finalUrl).catch(() => null);

  const result: AnalysisResult = analyzeHtml({
    url: opts.url,
    finalUrl: page.finalUrl,
    status: page.status,
    loadMs: page.loadMs,
    redirects: page.redirects,
    html: page.body,
    headers: page.headers,
    keyword: keyword || null,
  });

  // Revisión profunda de ESTA página: reutiliza el HTML ya descargado.
  const headersRec: Record<string, string> = {};
  page.headers.forEach((v, k) => (headersRec[k.toLowerCase()] = v));
  result.deep = await runDeepAudit({
    url: page.finalUrl,
    psi: psiPromise,
    prefetched: {
      finalUrl: page.finalUrl,
      status: page.status,
      redirected: page.redirects.length > 0,
      headers: headersRec,
      html: page.body,
      htmlBytes: Buffer.byteLength(page.body, "utf8"),
    },
  }).catch((e) => {
    console.error("[analizador] deep:", e);
    return null;
  });

  const storedUrl = normalizeUrl(page.finalUrl) ?? page.finalUrl;
  const competitorId = opts.competitorId ?? null;
  const previous = await prisma.urlAnalysis.findFirst({
    where: { projectId: opts.projectId, url: storedUrl, competitorId },
    orderBy: { createdAt: "desc" },
    select: { score: true, createdAt: true },
  });
  const saved = await prisma.urlAnalysis.create({
    data: { projectId: opts.projectId, url: storedUrl, keyword: keyword || null, score: result.score, result: JSON.parse(JSON.stringify(result)), competitorId },
    select: { id: true, createdAt: true },
  });
  return { id: saved.id, createdAt: saved.createdAt, result, keywordAuto, previous };
}

// Análisis automático de la página de un competidor. Segundo plano: nunca debe
// romper ni retrasar lo que lo dispara (añadir/analizar competidor).
export function analyzeCompetitorPageInBackground(projectId: string, competitorId: string, domain: string): void {
  void analyzeAndSave({ projectId, url: `https://${domain}`, competitorId }).catch((e) => {
    console.error(`[competidores] análisis de URL de ${domain}:`, e instanceof Error ? e.message : e);
  });
}
