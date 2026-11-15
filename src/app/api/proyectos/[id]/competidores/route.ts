import { requireSession, projectForSession, moduleGate, canUseModule } from "@/lib/auth-guards";
import { prisma } from "@/lib/db/prisma";
import { Prisma } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import { normalizeDomain } from "@/lib/competitors/dataforseo";
import { analyzeCompetitorPageInBackground } from "@/lib/url-analyzer/run";

// GET: visibilidad del propio dominio + lista de competidores con su último
// snapshot (ver es gratis; solo se paga al "analizar"). Un snapshot por dominio
// acumula tendencia con el tiempo.
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await requireSession();
  if (!session) return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  const gate = await moduleGate(session, "competidores");
  if (gate) return gate;

  const { id } = await params;
  const project = await projectForSession(session, id, { domain: true });
  if (!project) return NextResponse.json({ error: "Proyecto no encontrado" }, { status: 404 });

  const projectDomain = project.domain ? normalizeDomain(project.domain) : null;
  const projectSnapshot = projectDomain
    ? await prisma.visibilitySnapshot.findFirst({
        where: { projectId: id, domain: projectDomain },
        orderBy: { fetchedAt: "desc" },
      })
    : null;

  const competitors = await prisma.competitor.findMany({
    where: { projectId: id },
    orderBy: { createdAt: "asc" },
  });

  // Último snapshot de cada competidor (una query por simplicidad; nº bajo).
  const competitorsWithSnapshot = await Promise.all(
    competitors.map(async (c) => ({
      ...c,
      snapshot: await prisma.visibilitySnapshot.findFirst({
        where: { projectId: id, domain: c.domain },
        orderBy: { fetchedAt: "desc" },
      }),
    }))
  );

  return NextResponse.json({ projectDomain, projectSnapshot, competitors: competitorsWithSnapshot });
}

// POST: añadir un competidor (solo el dominio; la visibilidad se analiza después bajo demanda,
// pero el análisis técnico de su página se lanza solo, gratis y en segundo plano).
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await requireSession();
  if (!session) return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  const gate = await moduleGate(session, "competidores");
  if (gate) return gate;

  const { id } = await params;
  const project = await projectForSession(session, id);
  if (!project) return NextResponse.json({ error: "Proyecto no encontrado" }, { status: 404 });

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Cuerpo de la petición inválido" }, { status: 400 });
  }

  const domain = normalizeDomain(typeof body.domain === "string" ? body.domain : "");
  if (!domain) {
    return NextResponse.json({ error: "Dominio inválido" }, { status: 400 });
  }

  try {
    const competitor = await prisma.competitor.create({ data: { projectId: id, domain } });
    // Además del análisis de visibilidad/backlinks (que se pide aparte, con su
    // coste), se analiza su página como un análisis de URL (gratis) para poder
    // compararla con la tuya en Analizador de URL → Competidores.
    if (await canUseModule(session, "analizador")) analyzeCompetitorPageInBackground(id, competitor.id, domain);
    return NextResponse.json(competitor, { status: 201 });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return NextResponse.json({ error: "Ese competidor ya está añadido." }, { status: 409 });
    }
    throw error;
  }
}
