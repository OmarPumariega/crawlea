import { prisma } from "@/lib/db/prisma";

// Repetir los mapas de calor ya hechos: toma la última configuración COMPLETADA de cada keyword (rejilla, radio,
// centro) y encola un run nuevo igual. Lo usan el botón «Repetir todos» del módulo y la medición programada.
export async function queueGeogridRepeats(
  projectId: string,
  max = 3,
): Promise<{ keyword: string; gridSize: number; radiusKm: number }[]> {
  const recent = await prisma.geogridRun.findMany({
    where: { projectId, status: "completed" },
    orderBy: { triggeredAt: "desc" },
    take: 60,
    select: { keyword: true, gridSize: true, radiusKm: true, centerLat: true, centerLng: true, zoom: true },
  });
  const seen = new Set<string>();
  const configs = recent.filter((r) => (seen.has(r.keyword) ? false : (seen.add(r.keyword), true))).slice(0, max);
  if (configs.length === 0) return [];
  await prisma.geogridRun.createMany({ data: configs.map((c) => ({ projectId, ...c })) });
  return configs.map((c) => ({ keyword: c.keyword, gridSize: c.gridSize, radiusKm: c.radiusKm }));
}
