import { prisma } from "@/lib/db/prisma";
import { Prisma } from "@prisma/client";
import { authHeader } from "@/lib/dataforseo/client";
import { assertWithinSpendLimit } from "@/lib/dataforseo/spend";
import { resolveUrlsCostUsd } from "@/lib/dataforseo/pricing";
import { applyResolvedUrls, extractOrganicResults, findResolved, type OrganicResult } from "@/lib/serp/organic-results";
import type { CachedSerpItem } from "@/lib/dataforseo/serp-cache";

// Google oculta la dirección de cada resultado tras google.com/goto. El chequeo rápido (live) da la posición y el
// dominio real al instante; esta cola estándar de DataForSEO (que resuelve las URLs por su cuenta y es mucho más
// barata) devuelve las URLs reales unos minutos después y se completan en el chequeo guardado, en la caché del
// SERP y, si procede, se relanza el TF-IDF con las páginas exactas.

const API_BASE = "https://api.dataforseo.com";
const PENDING_TIMEOUT_MS = 30 * 60 * 1000; // pasado este tiempo sin respuesta se da por perdida
const MAX_POLL_PER_TICK = 25;

type TaskParams = {
  projectId: string;
  rankKeywordId?: string | null;
  keyword: string;
  locationCode: number;
  languageCode: string;
  device: string;
  depth: number;
};

// Encola la tarea de resolución. Nunca lanza: si falla, el chequeo ya hecho sigue valiendo (con URLs aproximadas).
export async function queueUrlResolution(p: TaskParams): Promise<boolean> {
  try {
    // No duplicar: ya hay una pendiente para esta misma búsqueda (menos de 30 min).
    const existing = await prisma.serpResolveTask.findFirst({
      where: {
        status: "pending",
        keyword: p.keyword,
        locationCode: p.locationCode,
        languageCode: p.languageCode,
        device: p.device,
        createdAt: { gt: new Date(Date.now() - PENDING_TIMEOUT_MS) },
      },
      select: { id: true },
    });
    if (existing) return true;
    await assertWithinSpendLimit(p.projectId, resolveUrlsCostUsd(p.depth));
    const res = await fetch(`${API_BASE}/v3/serp/google/organic/task_post`, {
      method: "POST",
      headers: { Authorization: await authHeader(), "Content-Type": "application/json" },
      body: JSON.stringify([
        {
          keyword: p.keyword,
          location_code: p.locationCode,
          language_code: p.languageCode,
          device: p.device,
          depth: p.depth,
          priority: 1, // cola normal: DataForSEO resuelve todas las URLs goto por defecto
          tag: p.rankKeywordId ?? "tfidf",
        },
      ]),
    });
    const json = (await res.json()) as { tasks?: Array<{ id?: string; status_code?: number; status_message?: string; cost?: number }> };
    const task = json.tasks?.[0];
    if (!res.ok || !task?.id || task.status_code !== 20100) {
      console.error(`[rank-resolve] task_post "${p.keyword}": ${task?.status_code} ${task?.status_message}`);
      return false;
    }
    await prisma.serpResolveTask.create({
      data: {
        projectId: p.projectId,
        rankKeywordId: p.rankKeywordId ?? null,
        keyword: p.keyword,
        locationCode: p.locationCode,
        languageCode: p.languageCode,
        device: p.device,
        depth: p.depth,
        taskId: task.id,
        costUsd: typeof task.cost === "number" ? task.cost : null,
      },
    });
    return true;
  } catch (e) {
    console.error(`[rank-resolve] no se pudo encolar "${p.keyword}":`, e instanceof Error ? e.message : e);
    return false;
  }
}

async function applyToStorage(task: { id: string; projectId: string; rankKeywordId: string | null; keyword: string; locationCode: number; languageCode: string; device: string; createdAt: Date }, resolved: OrganicResult[]): Promise<number> {
  let fixed = 0;

  // 1) El chequeo de posición más reciente de esa keyword (el que originó la tarea).
  if (task.rankKeywordId) {
    const check = await prisma.rankPosition.findFirst({
      where: { rankKeywordId: task.rankKeywordId, checkedAt: { gte: new Date(task.createdAt.getTime() - 5 * 60 * 1000) } },
      orderBy: { checkedAt: "desc" },
      select: { id: true, results: true, url: true, title: true },
    });
    if (check?.results && Array.isArray(check.results)) {
      const { results, fixed: n } = applyResolvedUrls(check.results as unknown as OrganicResult[], resolved);
      if (n > 0) {
        fixed += n;
        // Si la URL propia estaba aproximada, también se corrige en el chequeo.
        const ownUrl = check.url;
        let newOwn: string | null = null;
        if (ownUrl) {
          const mine = (check.results as unknown as OrganicResult[]).find((r) => !r.urlExact && r.url === ownUrl);
          if (mine) newOwn = results.find((r) => r.position === mine.position)?.url ?? null;
        }
        await prisma.rankPosition.update({
          where: { id: check.id },
          data: { results: results as unknown as Prisma.InputJsonValue, ...(newOwn ? { url: newOwn } : {}) },
        });
      }
    }
  }

  // 2) La caché del SERP (la lee el TF-IDF): sustituye las URLs aproximadas por las reales.
  const cache = await prisma.serpCache.findFirst({
    where: { keyword: task.keyword, locationCode: task.locationCode, languageCode: task.languageCode, device: task.device },
    orderBy: { fetchedAt: "desc" },
  });
  if (cache && Array.isArray(cache.results)) {
    let changed = 0;
    const items = (cache.results as unknown as CachedSerpItem[]).map((c) => {
      if (c.urlExact !== false) return c;
      const hit = findResolved(c.domain.replace(/^www\./, ""), c.title, resolved);
      if (!hit || !hit.url) return c;
      changed++;
      return { ...c, url: hit.url, urlExact: true };
    });
    if (changed > 0) await prisma.serpCache.update({ where: { id: cache.id }, data: { results: items as unknown as Prisma.InputJsonValue } });
  }
  return fixed;
}

// Consulta las tareas pendientes (las llama el cron cada minuto): las listas se completan; las caducadas se descartan.
export async function pollUrlResolutions(): Promise<{ done: number; pending: number }> {
  const tasks = await prisma.serpResolveTask.findMany({ where: { status: "pending" }, orderBy: { createdAt: "asc" }, take: MAX_POLL_PER_TICK });
  if (tasks.length === 0) return { done: 0, pending: 0 };
  let auth: string;
  try {
    auth = await authHeader();
  } catch {
    return { done: 0, pending: tasks.length };
  }
  let done = 0;
  for (const t of tasks) {
    try {
      const res = await fetch(`${API_BASE}/v3/serp/google/organic/task_get/advanced/${t.taskId}`, { headers: { Authorization: auth } });
      const json = (await res.json()) as { tasks?: Array<{ status_code?: number; status_message?: string; cost?: number; result?: Array<{ items?: Array<Record<string, unknown>> }> | null }> };
      const task = json.tasks?.[0];
      const code = task?.status_code;
      if (code === 20000) {
        const items = task?.result?.[0]?.items ?? [];
        const resolved = extractOrganicResults(items, t.depth);
        const fixed = await applyToStorage(t, resolved);
        const cost = typeof task?.cost === "number" ? task.cost : t.costUsd;
        await prisma.serpResolveTask.update({ where: { id: t.id }, data: { status: "done", completedAt: new Date(), costUsd: cost, message: `${fixed} URLs completadas de ${resolved.length}` } });
        if (cost) await prisma.apiUsageLog.create({ data: { projectId: t.projectId, api: "dataforseo", endpoint: "modulo5.resolveurls", model: null, costUsd: cost } });
        done++;
        // Con las URLs reales ya guardadas, el TF-IDF puede analizar las páginas exactas.
        import("@/lib/tfidf/auto")
          .then(({ autoRunTfidf }) => autoRunTfidf({ projectId: t.projectId, keyword: t.keyword, locationCode: t.locationCode, languageCode: t.languageCode, device: t.device }))
          .catch((e) => console.error(`[rank-resolve→tfidf] "${t.keyword}":`, e));
      } else if (Date.now() - t.createdAt.getTime() > PENDING_TIMEOUT_MS || (typeof code === "number" && code >= 40000 && code !== 40602 && code !== 40601)) {
        // 40601/40602 = en cola / en proceso; cualquier otro error o el tiempo agotado cierra la tarea.
        await prisma.serpResolveTask.update({ where: { id: t.id }, data: { status: "failed", completedAt: new Date(), message: `${code ?? "sin respuesta"} ${task?.status_message ?? ""}`.trim() } });
      }
    } catch (e) {
      console.error(`[rank-resolve] poll ${t.taskId}:`, e instanceof Error ? e.message : e);
    }
  }
  return { done, pending: tasks.length - done };
}
