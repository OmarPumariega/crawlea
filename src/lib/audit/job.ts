import { prisma } from "@/lib/db/prisma";
import { Prisma } from "@prisma/client";
import { crawlSite, type CrawledPage } from "@/lib/audit/crawler";
import { getPsiMetrics } from "@/lib/audit/psi";
import { crossReferenceGsc } from "@/lib/audit/gsc-crossref";
import { computeScore } from "@/lib/audit/scoring";
import { notify } from "@/lib/notifications/notify";
import { alertAuditRegression } from "@/lib/notifications/alerts";
import { ISSUE_META } from "@/lib/audit/issue-meta";
import { runDeepAudit } from "@/lib/audit/deep";
import type { DeepResult } from "@/lib/audit/deep/types";
import { findDuplicates, MIN_WORDS_FOR_SIMILARITY, type SimilarityMatch } from "@/lib/audit/similarity";
import { buildLocalIssues, normalizePhone, postalCodeOf, type LocalContext } from "@/lib/audit/local-checks";

// Con MAX_PAGES=5000 (crawler.ts) un sitio grande puede tardar legítimamente
// 30-60+ min — 30 min mataría auditorías reales a mitad. 180 min sigue
// detectando el caso real que motivó el guard (proceso reiniciado a media
// auditoría).
const STALE_RUN_TIMEOUT_MIN = 180;
// Postgres tiene un límite duro de ~65535 parámetros bind por statement. Cada
// fila de AuditPage manda ~20 campos, así que se trocea el createMany para no
// acercarse a ese límite en sitios con miles de páginas.
const AUDIT_PAGE_BATCH_SIZE = 1000;
const MONTHLY_AUDIT_INTERVAL_MS = 30 * 24 * 60 * 60 * 1000;
const THIN_CONTENT_WORDS = 300; // bajo este nº de palabras → thin content

function buildIssues(page: CrawledPage, inSearchConsole: boolean | null): string[] {
  const issues: string[] = [];
  // Indexabilidad
  if (!page.canonicalUrl) issues.push("missing_canonical");
  if (page.metaRobots?.toLowerCase().includes("noindex")) issues.push("noindex");
  if (page.xRobotsTag?.toLowerCase().includes("noindex")) issues.push("x_robots_noindex");
  if (!page.isHttps) issues.push("no_https");
  if (page.isRedirect) issues.push("redirect");
  // Enlaces
  if (page.brokenLinksCount > 0) issues.push("broken_links");
  // Imágenes
  if (page.imagesMissingAlt > 0) issues.push("missing_alt");
  // Thin content
  if (page.wordCount !== null && page.wordCount < THIN_CONTENT_WORDS) issues.push("thin_content");
  // On-page: title
  if (!page.title) issues.push("missing_title");
  else {
    if (page.titleLength !== null && page.titleLength > 65) issues.push("title_long");
    if (page.titleLength !== null && page.titleLength < 30) issues.push("title_short");
  }
  // On-page: meta description
  if (!page.metaDescription) issues.push("missing_meta");
  else {
    if (page.metaLength !== null && page.metaLength > 160) issues.push("meta_long");
    if (page.metaLength !== null && page.metaLength < 120) issues.push("meta_short");
  }
  // On-page: H1
  if (page.h1Count === 0) issues.push("missing_h1");
  if (page.h1Count !== null && page.h1Count > 1) issues.push("multiple_h1");
  // GSC
  if (inSearchConsole === false) issues.push("no_gsc_impressions");
  return issues;
}

// Incidencias que se calculan comparando páginas entre sí (contenido duplicado)
// o con los datos del negocio (SEO local), no mirando cada página por separado.
// Se calculan una sola vez y las usan tanto las filas de AuditPage como las
// Tareas automáticas.
function computeCrossPageIssues(
  pages: CrawledPage[],
  linkGraph: { url: string; links: string[] }[],
  project: { isLocalBusiness: boolean; phone: string | null; businessName: string | null; gbpName: string | null; address: string | null }
): { issues: Map<string, string[]>; duplicates: Map<string, SimilarityMatch> } {
  const issues = new Map<string, string[]>();
  const push = (url: string, issue: string) => {
    const arr = issues.get(url) ?? [];
    if (!arr.includes(issue)) arr.push(issue);
    issues.set(url, arr);
  };

  // Contenido duplicado: solo páginas indexables, 200 y con texto suficiente
  // (en un texto corto casi todo se parece).
  const comparable = pages.filter((p) => {
    const robots = `${p.metaRobots ?? ""} ${p.xRobotsTag ?? ""}`.toLowerCase();
    return p.statusCode === 200 && !robots.includes("noindex") && p.mainWordCount >= MIN_WORDS_FOR_SIMILARITY && p.contentHash && p.contentSignature;
  });
  const duplicates = findDuplicates(
    comparable.map((p) => ({ url: p.url, hash: p.contentHash!, signature: p.contentSignature! }))
  );
  for (const [url, m] of duplicates) push(url, m.exact ? "duplicate_content" : "near_duplicate_content");

  if (project.isLocalBusiness) {
    const ctx: LocalContext = {
      phone: normalizePhone(project.phone),
      businessName: project.businessName ?? project.gbpName,
      postalCode: postalCodeOf(project.address),
    };
    const local = buildLocalIssues(
      pages.map((p) => ({ url: p.url, statusCode: p.statusCode, metaRobots: p.metaRobots, xRobotsTag: p.xRobotsTag, signals: p.localSignals })),
      linkGraph,
      ctx
    );
    for (const [url, list] of local) for (const issue of list) push(url, issue);
  }

  return { issues, duplicates };
}

// Una auditoría "running" cuyo startedAt lleva demasiado tiempo (despliegue
// a mitad de crawl, proceso reiniciado...) se marca failed en vez de
// quedarse colgada para siempre en la UI.
async function recoverStaleRuns() {
  const cutoff = new Date(Date.now() - STALE_RUN_TIMEOUT_MIN * 60 * 1000);
  await prisma.auditRun.updateMany({
    where: { status: "running", startedAt: { lt: cutoff } },
    data: {
      status: "failed",
      errorMessage: "Auditoría interrumpida (timeout)",
      completedAt: new Date(),
    },
  });
}

// Scheduling mensual: si un proyecto con auditFrequency="monthly" lleva 30+
// días sin auditarse (o nunca se ha auditado), el cron le crea una AuditRun
// pending que procesará la lógica de runAuditJob abajo. Como mucho 1 proyecto
// por tick del cron, para no disparar varios crawls a la vez. El filtro
// `auditRuns: { none }` excluye los que ya tienen una run pendiente o en curso
// (disparada a mano o por un tick anterior) y así no se duplica. Mismo patrón
// "findMany candidatos + orderBy lastRun asc" que runRankJob (Módulo 5).
async function scheduleMonthlyAudit() {
  const now = new Date();
  const cutoff = new Date(now.getTime() - MONTHLY_AUDIT_INTERVAL_MS);

  const candidate = await prisma.project.findFirst({
    where: {
      auditFrequency: "monthly",
      domain: { not: null },
      OR: [{ auditLastRunAt: null }, { auditLastRunAt: { lt: cutoff } }],
      auditRuns: { none: { status: { in: ["pending", "running"] } } },
    },
    orderBy: { auditLastRunAt: "asc" },
  });

  if (!candidate || !candidate.domain) return;

  // Marcar auditLastRunAt ya (no al procesar) para que el siguiente tick no
  // vuelva a seleccionar este proyecto si la run tarda en arrancar.
  await prisma.$transaction([
    prisma.auditRun.create({
      data: {
        projectId: candidate.id,
        startUrl: `https://${candidate.domain.replace(/^https?:\/\//, "").replace(/\/$/, "")}`,
      },
    }),
    prisma.project.update({
      where: { id: candidate.id },
      data: { auditLastRunAt: now },
    }),
  ]);
}

export async function runAuditJob(): Promise<{ processed: number }> {
  await recoverStaleRuns();
  await scheduleMonthlyAudit();

  const run = await prisma.auditRun.findFirst({
    where: { status: "pending" },
    orderBy: { triggeredAt: "asc" },
    include: { project: true },
  });

  if (!run) return { processed: 0 };

  await prisma.auditRun.update({
    where: { id: run.id },
    data: { status: "running", startedAt: new Date() },
  });

  try {
    // PSI y GSC son independientes del crawl — arrancan en paralelo para no
    // sumar su latencia (PSI solo: 5-15s) al final del job. Si robots bloquea
    // el rastreo, el resultado de PSI simplemente se descarta.
    const psiPromise = getPsiMetrics(run.startUrl).catch(() => null);
    const gscPromise = crossReferenceGsc(run.project.userId, run.project.gscSiteUrl).catch(() => null);

    const crawl = await crawlSite(run.startUrl, { extractLocal: run.project.isLocalBusiness });

    if (crawl.robotsBlocked) {
      await prisma.auditRun.update({
        where: { id: run.id },
        data: {
          status: "completed",
          completedAt: new Date(),
          robotsBlocked: true,
          pagesCrawled: 0,
          sitemapFound: crawl.sitemapFound,
        },
      });
      await notify({
      userId: run.project.userId,
        type: "audit_completed",
        key: run.id,
        subject: `Auditoría completada — ${run.project.name}`,
        body: `La auditoría de ${run.project.name} (${run.project.domain ?? "sin dominio"}) no pudo completarse: el robots.txt bloquea el rastreo. Revísalo en el panel.`,
      });
      return { processed: 1 };
    }

    const [psi, impressedUrls] = await Promise.all([psiPromise, gscPromise]);

    const gscChecked = impressedUrls !== null;

    // Auditoría profunda de la home (checks tipo Microaudit). Se aísla: si
    // falla no tumba la auditoría del sitio, simplemente queda sin ella.
    const deep = await runDeepAudit({
      url: run.startUrl,
      robotsTxt: crawl.robotsContent,
      sitemapFound: crawl.sitemapFound,
      sitemapUrls: crawl.sitemapFound ? crawl.sitemapFullUrls : null,
      psi,
    }).catch((e) => {
      console.error("[audit] deep:", e);
      return null;
    });

    const { overallScore, categoryScores } = computeScore(
      crawl.pages,
      { sitemapFound: crawl.sitemapFound },
      psi
    );

    // Detección de duplicados (cross-page): títulos y metas repetidos.
    const titleCounts = new Map<string, number>();
    const metaCounts = new Map<string, number>();
    for (const p of crawl.pages) {
      const t = p.title?.toLowerCase().trim();
      if (t) titleCounts.set(t, (titleCounts.get(t) ?? 0) + 1);
      const m = p.metaDescription?.toLowerCase().trim();
      if (m) metaCounts.set(m, (metaCounts.get(m) ?? 0) + 1);
    }

    const cross = computeCrossPageIssues(crawl.pages, crawl.linkGraph, run.project);

    const pageRows = crawl.pages.map((page) => {
      const inSearchConsole = gscChecked ? (impressedUrls as Set<string>).has(page.url) : null;
      const issues = buildIssues(page, inSearchConsole);
      // Marca duplicados (título/meta repetidos entre páginas).
      const tl = page.title?.toLowerCase().trim();
      if (tl && (titleCounts.get(tl) ?? 0) > 1) issues.push("duplicate_title");
      const ml = page.metaDescription?.toLowerCase().trim();
      if (ml && (metaCounts.get(ml) ?? 0) > 1) issues.push("duplicate_meta");
      issues.push(...(cross.issues.get(page.url) ?? []));
      const dup = cross.duplicates.get(page.url);
      return {
        auditRunId: run.id,
        url: page.url,
        statusCode: page.statusCode,
        isHttps: page.isHttps,
        isRedirect: page.isRedirect,
        canonicalUrl: page.canonicalUrl,
        metaRobots: page.metaRobots,
        title: page.title,
        titleLength: page.titleLength,
        metaDescription: page.metaDescription,
        metaLength: page.metaLength,
        h1Count: page.h1Count,
        h1Text: page.h1Text,
        imagesTotal: page.imagesTotal,
        imagesMissingAlt: page.imagesMissingAlt,
        brokenLinksCount: page.brokenLinksCount,
        brokenLinksSample: page.brokenLinksSample as Prisma.InputJsonValue,
        wordCount: page.wordCount,
        externalLinksCount: page.externalLinksCount,
        externalDomains: page.externalDomains as Prisma.InputJsonValue,
        inSearchConsole,
        issues: issues as Prisma.InputJsonValue,
        xRobotsTag: page.xRobotsTag,
        hreflangCount: page.hreflangCount,
        hasStructuredData: page.hasStructuredData,
        structuredDataTypes: page.structuredDataTypes as Prisma.InputJsonValue,
        hasOpenGraph: page.hasOpenGraph,
        contentHash: page.contentHash,
        nearDuplicateOf: dup?.of ?? null,
        nearDuplicateSimilarity: dup?.similarity ?? null,
        localSignals: page.localSignals ? (page.localSignals as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
      };
    });

    const createManyOps = [];
    for (let i = 0; i < pageRows.length; i += AUDIT_PAGE_BATCH_SIZE) {
      createManyOps.push(
        prisma.auditPage.createMany({ data: pageRows.slice(i, i + AUDIT_PAGE_BATCH_SIZE) })
      );
    }

    await prisma.$transaction([
      ...createManyOps,
      prisma.auditRun.update({
        where: { id: run.id },
        data: {
          status: "completed",
          completedAt: new Date(),
          pagesCrawled: crawl.pages.length,
          truncated: crawl.truncated,
          sitemapFound: crawl.sitemapFound,
          overallScore,
          categoryScores: categoryScores as unknown as Prisma.InputJsonValue,
          psiData: psi ? (psi as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
          gscChecked,
          linkGraph: crawl.linkGraph as unknown as Prisma.InputJsonValue,
          deepChecks: deep ? (deep as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
          deepScore: deep?.score ?? null,
          robotsContent: crawl.robotsContent,
          sitemapUrlCount: crawl.sitemapUrlCount,
          sitemapUrls: crawl.sitemapUrls as unknown as Prisma.InputJsonValue,
        },
      }),
    ]);

    // --- Generar tareas accionables a partir de los hallazgos ---
    // Cada tipo de incidencia se convierte en una tarea con las URLs afectadas
    // y un texto de cómo solucionarlo. Las tareas de la auditoría anterior se
    // marcan como hechas (ya superadas por esta nueva).
    await generateAuditTasks(run.projectId, crawl.pages, gscChecked, impressedUrls, titleCounts, metaCounts, deep, cross.issues);

    await notify({
      userId: run.project.userId,
      type: "audit_completed",
      key: run.id,
      subject: `Auditoría completada — ${run.project.name} (${overallScore}/100)`,
      body: `La auditoría de ${run.project.name} (${run.project.domain ?? "sin dominio"}) ha terminado con una puntuación de ${overallScore}/100 sobre ${crawl.pages.length} páginas rastreadas. Detalle en el panel: /app/proyectos/${run.projectId}/auditoria`,
    });

    await alertAuditRegression(run.id, run.projectId);

    return { processed: 1 };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Error desconocido";
    await prisma.auditRun.update({
      where: { id: run.id },
      data: { status: "failed", completedAt: new Date(), errorMessage: message },
    });
    await notify({
      userId: run.project.userId,
      type: "audit_failed",
      key: run.id,
      subject: `Auditoría fallida — ${run.project.name}`,
      body: `La auditoría de ${run.project.name} ha fallado: ${message}. Revísalo en el panel: /app/proyectos/${run.projectId}/auditoria`,
    });
    return { processed: 1 };
  }
}

// Severidad por tipo de incidencia → prioridad de la tarea auto-generada.
// Las que no aparecen aquí (noindex, no_gsc_impressions) no generan tarea
// porque su fix es null. Mismo orden de gravedad que el que un SEO aplicaría
// a mano: indexabilidad/rotos = urgente, on-page = medio, estéticos = bajo.
const ISSUE_PRIORITY: Record<string, "alta" | "media" | "baja"> = {
  broken_links: "alta",
  no_https: "alta",
  missing_title: "alta",
  missing_meta: "media",
  title_long: "media",
  duplicate_title: "media",
  thin_content: "media",
  missing_canonical: "media",
  missing_h1: "media",
  multiple_h1: "media",
  duplicate_meta: "media",
  redirect: "media",
  duplicate_content: "alta",
  near_duplicate_content: "media",
  local_phone_missing: "alta",
  local_phone_mismatch: "alta",
  local_schema_phone_mismatch: "alta",
  local_schema_name_mismatch: "media",
  local_schema_address_mismatch: "media",
  local_no_schema: "media",
  local_no_contact_page: "media",
  local_no_contact_link: "media",
  local_no_map: "media",
  local_phone_not_clickable: "media",
  local_phone_rare: "baja",
  missing_alt: "baja",
  title_short: "baja",
  meta_short: "baja",
  meta_long: "baja",
};

type TaskMeta = { label: string; fix: string | null; deep?: { summary: string; docs: string[]; priority: "alta" | "media" | "baja" } };

// Tareas de la auditoría profunda: un check que falla (o es mejorable y no es
// solo un aviso) se convierte en tarea con el hallazgo real, cómo arreglarlo y
// la documentación oficial — lo que luego una IA vía MCP puede ejecutar.
function deepTaskMeta(deep: DeepResult | null): Map<string, TaskMeta> {
  const out = new Map<string, TaskMeta>();
  for (const c of deep?.checks ?? []) {
    if (c.status === "na" || c.status === "ok" || c.advisory || !c.fix) continue;
    if (c.status === "improve" && c.weight < 1) continue;
    out.set(`deep:${c.id}`, {
      label: c.title,
      fix: c.fix,
      deep: {
        summary: c.summary,
        docs: c.sources.map((s) => `${s.label}: ${s.url}`),
        priority: c.status === "fail" ? (c.category === "crawl" ? "alta" : "media") : "baja",
      },
    });
  }
  return out;
}

function buildIssueTodoFields(
  issue: string,
  urls: string[],
  meta: TaskMeta,
  dateStr: string
): { title: string; detail: string; text: string; priority: string } {
  if (meta.deep) {
    return {
      title: `🔍 ${meta.label}`,
      detail: `${meta.deep.summary}\n\nCómo arreglarlo: ${meta.fix}${meta.deep.docs.length ? `\n\nDocumentación oficial:\n${meta.deep.docs.join("\n")}` : ""}\n\nPágina: ${urls[0]}`,
      text: `🔍 [Auditoría ${dateStr}] ${meta.label}`,
      priority: meta.deep.priority,
    };
  }
  const n = urls.length;
  const label = meta.label.toLowerCase();
  return {
    title: `🔍 ${n} ${n === 1 ? "página" : "páginas"} ${label}`,
    detail: `Páginas afectadas:\n${urls.join("\n")}\n\nCómo arreglarlo: ${meta.fix}`,
    text: `🔍 [Auditoría ${dateStr}] ${n} página(s) — ${meta.label}`,
    priority: ISSUE_PRIORITY[issue] ?? "media",
  };
}

// --- Generación de tareas desde hallazgos de auditoría ---

async function generateAuditTasks(
  projectId: string,
  pages: CrawledPage[],
  gscChecked: boolean,
  impressedUrls: Set<string> | null,
  titleCounts: Map<string, number>,
  metaCounts: Map<string, number>,
  deep: DeepResult | null,
  crossPageIssues: Map<string, string[]>
): Promise<void> {
  const deepMeta = deepTaskMeta(deep);
  const metaFor = (issue: string): TaskMeta | undefined => deepMeta.get(issue) ?? ISSUE_META[issue];
  // Agrega incidencias por tipo → lista de URLs completas afectadas (no solo
  // el path: TareasView las renderiza con UrlLink, clicables).
  const issueUrls = new Map<string, string[]>();
  for (const page of pages) {
    const inSearchConsole = gscChecked ? impressedUrls?.has(page.url) ?? false : null;
    const issues = buildIssues(page, inSearchConsole);
    // Duplicados (mismo cálculo que en createMany).
    const tl = page.title?.toLowerCase().trim();
    if (tl && (titleCounts.get(tl) ?? 0) > 1) issues.push("duplicate_title");
    const ml = page.metaDescription?.toLowerCase().trim();
    if (ml && (metaCounts.get(ml) ?? 0) > 1) issues.push("duplicate_meta");
    issues.push(...(crossPageIssues.get(page.url) ?? []));

    for (const issue of issues) {
      // Solo incidencias accionables (fix !== null) generan tarea — noindex y
      // "sin impresiones GSC" son señales informativas, pueden ser intencionales.
      if (!ISSUE_META[issue]?.fix) continue;
      const arr = issueUrls.get(issue) ?? [];
      arr.push(page.url);
      issueUrls.set(issue, arr);
    }
  }

  for (const key of deepMeta.keys()) issueUrls.set(key, [deep!.url]);

  // Tareas automáticas pendientes de auditorías anteriores, una por tipo de
  // incidencia (issueType es único entre las pendientes: cada tipo tiene como
  // mucho una tarea abierta a la vez, ver más abajo).
  const pendingAutoTodos = await prisma.todoItem.findMany({
    where: { projectId, done: false, issueType: { not: null } },
  });

  const stillPresent = new Set(issueUrls.keys());
  const dateStr = new Date().toLocaleDateString("es-ES");

  // 1) Ya NO aparecen en este rastreo → genuinamente resueltas: se marcan
  //    done con completedAt real, así "Trabajos Realizados" (Informe) solo
  //    cuenta arreglos de verdad, nunca una incidencia que sigue ahí solo
  //    porque se regeneró la tarea con datos frescos.
  const resolvedIds = pendingAutoTodos
    // Sin auditoría profunda en esta pasada (falló) no se puede afirmar que sus hallazgos se resolvieran.
    .filter((t) => t.issueType && !stillPresent.has(t.issueType) && !(deep === null && t.issueType.startsWith("deep:")))
    .map((t) => t.id);
  if (resolvedIds.length > 0) {
    await prisma.todoItem.updateMany({
      where: { id: { in: resolvedIds } },
      data: { done: true, completedAt: new Date() },
    });
  }

  // 2) Siguen apareciendo → la MISMA tarea se refresca in situ (título y
  //    affectedUrls al día) en vez de crear una duplicada y marcar la vieja
  //    como "hecha" sin estarlo — antes CUALQUIER incidencia recurrente se
  //    contaba como "completada" en cada auditoría, aunque el problema
  //    siguiera exactamente igual.
  for (const t of pendingAutoTodos) {
    if (!t.issueType || !stillPresent.has(t.issueType)) continue;
    const urls = issueUrls.get(t.issueType)!;
    const meta = metaFor(t.issueType);
    if (!meta) continue;
    const fields = buildIssueTodoFields(t.issueType, urls, meta, dateStr);
    await prisma.todoItem.update({
      where: { id: t.id },
      data: {
        title: fields.title,
        detail: fields.detail,
        priority: fields.priority,
        text: fields.text,
        affectedUrls: urls,
      },
    });
    issueUrls.delete(t.issueType); // ya gestionada, no crear una nueva abajo
  }

  // 3) Lo que queda en issueUrls son tipos de incidencia genuinamente nuevos
  //    (no había tarea pendiente de ese tipo) → se crean.
  for (const [issue, urls] of issueUrls) {
    const meta = metaFor(issue);
    if (!meta?.fix) continue;
    const fields = buildIssueTodoFields(issue, urls, meta, dateStr);
    await prisma.todoItem.create({
      data: {
        projectId,
        title: fields.title,
        detail: fields.detail,
        priority: fields.priority,
        text: fields.text,
        issueType: issue,
        affectedUrls: urls,
      },
    });
  }
}
