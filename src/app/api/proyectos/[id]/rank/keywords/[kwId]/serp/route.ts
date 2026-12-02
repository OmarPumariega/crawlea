import { requireSession, projectForSession } from "@/lib/auth-guards";
import { prisma } from "@/lib/db/prisma";
import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { normalizeDomain } from "@/lib/rank/serp";

// SERP orgánico completo del último chequeo de una keyword (quién sale y en qué posición) y del anterior
// con SERP guardado, para ver quién entra, sale, sube o baja. Es lo que ya se pagó al medir la posición.
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string; kwId: string }> }
) {
  const session = await requireSession();
  if (!session) return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  const { id, kwId } = await params;
  const project = await projectForSession(session, id, { id: true, domain: true });
  if (!project) return NextResponse.json({ error: "Proyecto no encontrado" }, { status: 404 });
  const kw = await prisma.rankKeyword.findUnique({ where: { id: kwId }, select: { projectId: true, depth: true } });
  if (!kw || kw.projectId !== id) return NextResponse.json({ error: "Keyword no encontrada" }, { status: 404 });

  const checks = await prisma.rankPosition.findMany({
    where: { rankKeywordId: kwId, NOT: { results: { equals: Prisma.DbNull } } },
    orderBy: { checkedAt: "desc" },
    take: 2,
    select: { checkedAt: true, position: true, results: true },
  });
  const competitors = await prisma.competitor.findMany({ where: { projectId: id }, select: { domain: true } });

  return NextResponse.json({
    depth: kw.depth,
    projectDomain: project.domain ? normalizeDomain(project.domain) : null,
    competitorDomains: competitors.map((c) => c.domain),
    current: checks[0] ?? null,
    previous: checks[1] ?? null,
  });
}
