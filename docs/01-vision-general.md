# 01 — Visión general

Crawlea sustituye herramientas SEO de terceros (Ahrefs, Semrush, LocalFalcon...) por
un sistema propio conectado a APIs reales. Cada cliente/dominio es un **proyecto** con
su propio perfil, datos e historial. Ver [`spec-original.md`](./spec-original.md)
para la especificación funcional completa de los 9 módulos.

**Desde 2026-10 el proyecto es un SaaS público multi-usuario en construcción**
(registro con Google, suscripciones con Stripe, web pública): la Fase 1
(multi-usuario + aislamiento por cuenta) ya está hecha. El estado de esa transición
vive en [`06-roadmap-saas.md`](./06-roadmap-saas.md) — este documento describe el
estado de los MÓDULOS de la herramienta.

## Estado actual

Los 9 módulos del spec original están completos, más una capa amplia de
funcionalidad añadida después (ver más abajo). No es un esqueleto: es la
herramienta que se usa a diario — ahora por múltiples cuentas.

- ✅ Auth multi-usuario (Google OAuth público + credentials para el admin, aislamiento
  por cuenta en todas las rutas — ver [`05-autenticacion.md`](./05-autenticacion.md))
- ✅ Módulo 2 (Gestión de Proyecto) — CRUD: perfil, NAP, tono de marca,
  coordenadas + **lista de To-do por proyecto** (tareas manuales + auto-generadas
  desde auditoría) + **Notas** (apuntes internos del negocio del cliente, texto
  enriquecido y fotos adjuntas — no aparece en el Informe, es info interna)
- 🟡 Módulo 1 — Keyword Research: volumen/intención/prioridad reales vía DataForSEO
  (Keywords Data + Labs Search Intent) + generación de estructura de URLs. Solo
  DataForSEO como fuente por ahora; Google Ads queda pendiente (requiere developer
  token aprobado).
- ✅ Módulo 3 — Título y Meta Descripción (vía OpenRouter, reglas en `docs/seo-rules.md`)
- ✅ Módulo 4 — Schema (catálogo data-driven de ~20 tipos de schema.org; 4 deterministas + resto vía un prompt LLM genérico parametrizado por las props del tipo)
- ✅ Módulo 5 — Rank Tracking: seguimiento de posiciones orgánicas (top-100)
  vía DataForSEO SERP API. "Comprobar ahora" síncrono + frecuencias
  programadas (diaria/semanal/mensual, default mensual) vía el cron interno. Solo
  orgánico (Geogrid → Módulo 9).
- 🟡 Módulo 6 — Integraciones Google: Search Console + GA4 vía OAuth2 (una conexión
  por usuario); Business Profile pendiente de aprobación de acceso de Google
- ✅ Módulo 7 — Generador de Contenido (Blog/Página/Producto/Novedad GBP vía OpenRouter,
  reutiliza el tono de marca del proyecto) + "Optimizar URL existente"
- ✅ Auditoría profunda (pestaña Checks): ~85 comprobaciones medidas sobre la home con cómo arreglarlas y documentación oficial, expuestas por MCP (`get_audit_checks`); el Analizador de URL la ejecuta también sobre cualquier URL (`analyze_url` → `deep`). Falta la capa de IA.
- ✅ Auditoría: contenido duplicado/casi duplicado entre páginas (≥85 %, MinHash) y pestaña **SEO local** (proyectos de negocio local: teléfono visible/clicable/coherente con la ficha, mapa, WhatsApp, página de contacto enlazada, schema de negocio con teléfono/nombre/código postal coherentes). Pendiente de esta línea: comprobar ciudad en title/H1/URL (necesita un campo de zonas en la Ficha).
- ✅ Módulo 8 — Auditoría Técnica: crawler propio que rastrea el sitio ENTERO (techo
  de seguridad 5000 páginas/profundidad 20, siembra desde sitemap.xml, URLs
  normalizadas, identidad por URL final tras redirect) + PageSpeed Insights (solo
  home) + cruce de impresiones con Search Console + **programación automática
  mensual** desacoplada del ciclo del cron (un crawl largo no bloquea otros módulos)
- ✅ Módulo 9 — Geogrid Local SEO: mapa de calor del posicionamiento en Google
  Maps (rejilla 3×3/5×5/7×7 + radio) vía DataForSEO Maps SERP con coordenadas
  exactas por punto. Asíncrono vía cron (rejilla 5×5 = 25 llamadas ~75s).
  Solo para proyectos marcados como negocio local con coordenadas definidas.
- ✅ Cola de tareas — **no** BullMQ/Redis: cron interno vía `src/instrumentation.ts` +
  `instrumentation-node.ts`, sondea `AuditRun` cada 60s.
  El Módulo 9 debe reutilizar este mismo poller, no montar Redis
- ✅ Control de costes de API — log por llamada (`ApiUsageLog`) + **tope de gasto
  mensual global** y **por proyecto** (bloquean nuevas llamadas al superarlo, la
  UI avisa) + avisos por email + página `/app/costes` con desglose y estimación
  pre-confirmación en todas las herramientas que gastan
- ✅ Caché de resultados — `KeywordDataCache` (Módulo 1), 30 días de frescura por
  (keyword, idioma, ubicación), compartida entre proyectos
- ✅ Informe imprimible/compartible por proyecto (vista con CSS de impresión →
  "Guardar como PDF") que agrega auditoría, rank tracking, keywords, geogrid y costes
- ✅ Avisos por email (SMTP vía nodemailer, opcionales) — auditoría completada/fallida,
  caída de posición ≥10, tope de DataForSEO cercano/superado. Dedupe por evento (sin
  spam) en `NotificationLog`; degradación elegante si no hay SMTP configurado
- ✅ Versionado de contenido (Módulo 7) — agrupación por tema, comparar versiones con
  diff línea a línea (LCS), restaurar y regenerar
- ✅ TF-IDF / prominencia semántica — top-10 de Google para una keyword, scraping y
  términos recomendados para el contenido (sin coste de API, solo scraping)
- ✅ PageRank interno + enlazado interno — calculado sobre el grafo de enlaces del crawl
  del Módulo 8 (persistido en `AuditRun.linkGraph`)
- ✅ Thin content — conteo de palabras por página en el crawl del Módulo 8
- ✅ Canibalizaciones — mismas keywords posicionando varias URLs (vía Search Console)
- ✅ Copilot SEO — chat con IA que entiende los datos del proyecto (`CopilotThread`)

- ✅ Competidores (Tier 2) — espionaje vía DataForSEO Labs: visibilidad de
  cualquier dominio (tráfico orgánico estimado + nº keywords + **distribución de
  fuerza del dominio** top3/10/100 + top keywords con CPC/dificultad/estacionalidad),
  histórico de snapshots para **tendencia por competidor**, y content gap (keywords
  que ranquea un competidor y el proyecto no, vía domain_intersection) como **tabla
  rica** con snippet + URL del competidor por keyword. Botones para importar el
  gap/top a un estudio (Módulo 1) o a Rank Tracking.
- ✅ Backlinks (Tier 3, ya no bloqueado) — enlazado externo del proyecto y de cada
  competidor ya trackeado en Competidores (misma lista, sin duplicarla): autoridad de
  dominio (0-1000), backlinks totales, dominios de referencia, dofollow/nofollow,
  rotos, y top de backlinks individuales (origen + su autoridad + anchor). Único
  módulo que usa un producto de DataForSEO aparte (API de Backlinks) — gasto real
  nuevo, no reutiliza llamadas ya pagadas por el resto de la app.

- ✅ Mejoras tras comparar con Semrush/Ahrefs/DinoRank (desplegadas 2026-10-17):
  **Oportunidades** (Search Console: mejoras rápidas y páginas que bajan, con el CTR real del
  sitio), **Clusters** de keywords por SERP compartido, **Brief** y **Editor** de contenido,
  auditoría con pestañas **Velocidad** (PageSpeed por página) y **Cambios** (arregladas/nuevas),
  **cuota de visibilidad** en Rank Tracking, **alertas** por email (auditoría que empeora, salida
  del top 10, AI Overview, competidor que crece, backlinks perdidos), **Descubrir competidores**,
  **Evolución de tráfico**, **anchors y enlaces nuevos/perdidos** en Backlinks.
- ✅ Google dentro de la **Ficha** del proyecto (conectar, elegir propiedades y ver paneles), ya no
  es un módulo del menú.
- ✅ Regla permanente: toda la respuesta de DataForSEO se guarda y se muestra (ver CLAUDE.md).

## Roadmap pendiente (futuro, no olvidar)

**Transición a SaaS:** el roadmap activo con sus 5 fases (multi-usuario ya hecha;
panel de admin de cuentas, Stripe, web pública y lanzamiento pendientes) vive en
[`06-roadmap-saas.md`](./06-roadmap-saas.md).

Funcionalidades de la competencia aún NO construidas:

- Reseñas de Google (Business Data) y Google Trends: endpoints sin probar.
- Portal de cliente con login propio (hoy el cliente ve el Informe compartible por enlace).
- Anchors de backlinks en las tarjetas de competidor (hoy solo el dominio propio).

- **Tier 3 — bloqueadas por coste/terceros**:
  - SEO para LLMs (menciones en ChatGPT/Gemini/Claude) — DataForSEO LLM Mentions,
    compromiso mínimo 100$/mes.
  - Google Ads como fuente alternativa de volumen (Módulo 1) — developer token aprobado.
  - Business Profile API (Módulo 6) — pendiente de aprobación de Google.

  (Link Building / backlinks ya no está bloqueado — ver "Backlinks" arriba, en
  construido. Tarifa de la API de Backlinks de DataForSEO pendiente de verificar
  contra la publicada antes de confiar en la estimación de coste mostrada al
  usuario; el gasto real registrado en `ApiUsageLog` no depende de eso.)

Cada uno de estos módulos se planifica y construye en una sesión dedicada, siguiendo
el orden recomendado en la sección 8 de `spec-original.md`.
