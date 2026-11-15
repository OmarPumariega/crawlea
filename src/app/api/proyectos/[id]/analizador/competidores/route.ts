import { requireSession, projectForSession, moduleGate, unauthorized, projectNotFound } from "@/lib/auth-guards";
import { prisma } from "@/lib/db/prisma";
import { NextRequest, NextResponse } from "next/server";
import { RateLimiterMemory } from "rate-limiter-flexible";
import { SafeFetchError } from "@/lib/net/safe-fetch";
import { analyzeAndSave } from "@/lib/url-analyzer/run";
import { summarizeAnalysis, type ComparisonRow } from "@/lib/url-analyzer/compare";
import { loadComparisonRows } from "@/lib/url-analyzer/compare-server";
import type { AnalysisResult } from "@/lib/url-analyzer/analyze";
import { normalizeDomain } from "@/lib/competitors/dataforseo";

// Comparativa técnica del proyecto frente a sus competidores a partir de los
// análisis de URL (gratis: no llama a ninguna API de pago).
const limiter = new RateLimiterMemory({ points: 60, duration: 600 });

type Ctx = { params: Promise<{ id: string }> };

// GET — una fila por dominio: el propio (su home) y cada competidor, con su
// último análisis resumido (o null si aún no tiene).
export async function GET(_req: NextRequest, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const gate = await moduleGate(session, "analizador");
  if (gate) return gate;
  const { id } = await params;
  const project = await projectForSession(session, id, { id: true, domain: true });
  if (!project) return projectNotFound();

  const projectDomain = project.domain ? normalizeDomain(project.domain) : null;
  const rows = await loadComparisonRows(id, project.domain);
  return NextResponse.json({ projectDomain, rows });
}

// POST { target: "self" | competitorId } — (re)analiza la página de inicio de
// ese dominio y devuelve su fila. La vista lo llama una vez por dominio.
export async function POST(req: NextRequest, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const gate = await moduleGate(session, "analizador");
  if (gate) return gate;
  const { id } = await params;
  const project = await projectForSession(session, id, { id: true, domain: true });
  if (!project) return projectNotFound();
  try {
    await limiter.consume(session.user.id);
  } catch {
    return NextResponse.json({ error: "Has analizado muchas páginas seguidas. Espera unos minutos." }, { status: 429 });
  }

  const body = (await req.json().catch(() => ({}))) as { target?: unknown };
  const target = typeof body.target === "string" ? body.target : "";
  let url: string;
  let competitorId: string | null = null;
  let name: string;
  if (target === "self") {
    if (!project.domain) return NextResponse.json({ error: "Este proyecto no tiene dominio. Añádelo en la ficha." }, { status: 400 });
    name = normalizeDomain(project.domain);
    url = `https://${name}`;
  } else {
    const c = await prisma.competitor.findFirst({ where: { id: target, projectId: id }, select: { id: true, domain: true } });
    if (!c) return NextResponse.json({ error: "Competidor no encontrado" }, { status: 404 });
    competitorId = c.id;
    name = c.domain;
    url = `https://${c.domain}`;
  }

  try {
    const out = await analyzeAndSave({ projectId: id, url, competitorId });
    const row: ComparisonRow = { key: target === "self" ? "self" : target, kind: target === "self" ? "self" : "competitor", name, competitorId, analysis: summarizeAnalysis(out.id, out.createdAt, out.result.finalUrl, out.result.score, out.result) };
    return NextResponse.json({ row });
  } catch (e) {
    if (e instanceof SafeFetchError) return NextResponse.json({ error: `${name}: ${e.message}` }, { status: e.code === "blocked" || e.code === "invalid_url" ? 400 : 502 });
    return NextResponse.json({ error: `No se ha podido analizar ${name}` }, { status: 502 });
  }
}
