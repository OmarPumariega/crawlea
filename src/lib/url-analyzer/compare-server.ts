// Carga las filas de la comparativa técnica (la home del proyecto + la página de
// cada competidor, con su último análisis de URL). Solo servidor.
import { prisma } from "@/lib/db/prisma";
import { summarizeAnalysis, type ComparisonRow } from "./compare";
import type { AnalysisResult } from "./analyze";
import { normalizeDomain } from "@/lib/competitors/dataforseo";

const host = (u: string) => {
  try {
    return new URL(u).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
};
const isHome = (u: string) => {
  try {
    const p = new URL(u).pathname;
    return p === "" || p === "/";
  } catch {
    return false;
  }
};

export async function loadComparisonRows(projectId: string, projectDomainRaw: string | null): Promise<ComparisonRow[]> {
  const projectDomain = projectDomainRaw ? normalizeDomain(projectDomainRaw) : null;
  const competitors = await prisma.competitor.findMany({ where: { projectId }, orderBy: { createdAt: "asc" }, select: { id: true, domain: true } });
  const rows: ComparisonRow[] = [];
  if (projectDomain) {
    // El análisis propio es el más reciente de la home del proyecto (el hecho a
    // mano en el Analizador o desde esta comparativa).
    const recent = await prisma.urlAnalysis.findMany({ where: { projectId, competitorId: null }, orderBy: { createdAt: "desc" }, take: 100 });
    const own = recent.find((a) => host(a.url) === projectDomain.replace(/^www\./, "") && isHome(a.url)) ?? null;
    rows.push({ key: "self", kind: "self", name: projectDomain, competitorId: null, analysis: own ? summarizeAnalysis(own.id, own.createdAt, own.url, own.score, own.result as unknown as AnalysisResult) : null });
  }
  for (const c of competitors) {
    const a = await prisma.urlAnalysis.findFirst({ where: { projectId, competitorId: c.id }, orderBy: { createdAt: "desc" } });
    rows.push({ key: c.id, kind: "competitor", name: c.domain, competitorId: c.id, analysis: a ? summarizeAnalysis(a.id, a.createdAt, a.url, a.score, a.result as unknown as AnalysisResult) : null });
  }
  return rows;
}
