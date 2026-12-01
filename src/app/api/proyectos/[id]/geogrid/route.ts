import { requireSession, projectForSession, moduleGate } from "@/lib/auth-guards";
import { prisma } from "@/lib/db/prisma";
import { queueGeogridRepeats } from "@/lib/geogrid/repeat";
import { NextRequest, NextResponse } from "next/server";

const GRID_SIZES = [3, 5, 7];

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await requireSession();
  if (!session) return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  const gate = await moduleGate(session, "geogrid");
  if (gate) return gate;

  const { id } = await params;
  if (!(await projectForSession(session, id, { id: true })))
    return NextResponse.json({ error: "Proyecto no encontrado" }, { status: 404 });
  const runs = await prisma.geogridRun.findMany({
    where: { projectId: id },
    orderBy: { triggeredAt: "desc" },
    take: 20,
  });

  return NextResponse.json(runs);
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await requireSession();
  if (!session) return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  const gate = await moduleGate(session, "geogrid");
  if (gate) return gate;

  const { id } = await params;
  const project = await projectForSession(session, id);
  if (!project) return NextResponse.json({ error: "Proyecto no encontrado" }, { status: 404 });

  // El geogrid solo aplica a negocios locales con coordenadas.
  if (!project.isLocalBusiness) {
    return NextResponse.json(
      { error: "Este proyecto no está marcado como negocio local. Activa 'Es un negocio local' en la ficha." },
      { status: 422 }
    );
  }
  if (project.lat === null || project.lng === null) {
    return NextResponse.json(
      { error: "Faltan las coordenadas (lat/lng) del negocio. Defínelas en la ficha del proyecto." },
      { status: 422 }
    );
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Cuerpo de la petición inválido" }, { status: 400 });
  }

  // «Repetir todos»: vuelve a lanzar la última configuración de cada keyword ya medida.
  if (body.repeatAll === true) {
    const active = await prisma.geogridRun.count({ where: { projectId: id, status: { in: ["pending", "running"] } } });
    if (active > 0) return NextResponse.json({ error: "Ya hay un mapa en curso." }, { status: 409 });
    const queued = await queueGeogridRepeats(id, 10);
    if (queued.length === 0) {
      return NextResponse.json({ error: "Aún no hay ningún mapa que repetir." }, { status: 422 });
    }
    import("@/lib/geogrid/job")
      .then(({ runGeogridJob }) => runGeogridJob())
      .catch((e) => console.error("[geogrid] fire-and-forget:", e));
    return NextResponse.json({ queued }, { status: 201 });
  }

  const keyword = typeof body.keyword === "string" ? body.keyword.trim() : "";
  if (!keyword) {
    return NextResponse.json({ error: "Debes indicar una keyword" }, { status: 400 });
  }

  const rawGrid = Number(body.gridSize);
  const gridSize = GRID_SIZES.includes(rawGrid) ? rawGrid : 5;
  const rawRadius = Number(body.radiusKm);
  const radiusKm = Number.isFinite(rawRadius) && rawRadius > 0 && rawRadius <= 50 ? rawRadius : 3;

  const run = await prisma.geogridRun.create({
    data: {
      projectId: id,
      keyword,
      gridSize,
      radiusKm,
      centerLat: project.lat,
      centerLng: project.lng,
    },
  });

  // Fire-and-forget con import dinámico: procesa el geogrid en background.
  import("@/lib/geogrid/job")
    .then(({ runGeogridJob }) => runGeogridJob())
    .catch((e) => console.error("[geogrid] fire-and-forget:", e));

  return NextResponse.json(run, { status: 201 });
}
