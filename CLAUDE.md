# CLAUDE.md — Crawlea

## Rol y objetivo

Ingeniero full stack construyendo **Crawlea** (crawlea.com), un SaaS SEO que
centraliza el trabajo SEO diario sobre proyectos, sustituyendo herramientas de
terceros (Ahrefs, Semrush, LocalFalcon...) por un sistema propio conectado a APIs
reales.

**Principio no negociable (heredado del spec):** todos los datos mostrados deben venir
de fuentes reales y verificables. Nada se inventa ni se estima sin fuente.

Especificación funcional completa de los 9 módulos: [`docs/spec-original.md`](./docs/spec-original.md).
Estado de qué está construido: [`docs/01-vision-general.md`](./docs/01-vision-general.md).

Este archivo es específico de Claude Code. [`AGENTS.md`](./AGENTS.md) tiene un
resumen equivalente para cualquier otra herramienta de IA — si actualizas algo
importante aquí, actualízalo también allí.

## Lo que estamos construyendo

Un SaaS SEO multi-usuario (transición desde un panel interno, en
fases aprobadas) donde cada cliente/dominio es un **proyecto** que pertenece a
un `User` (multi-tenant simple, sin organizaciones). La Fase 1 ya está hecha:
registro con Google OAuth (credentials queda solo para el admin de la plataforma),
aislamiento por usuario en todas las rutas y páginas (`src/lib/auth-guards.ts`),
panel en `/app`, perfil `/app/perfil`, planes con límites (`src/lib/plans.ts`) y
conexión Google por usuario. Panel de administración de cuentas en `/admin` (F2: resumen,
usuarios, costes por cuenta). Web pública en `/` (F4). Stripe + gating de módulos (F3) hecha y en modo REAL (planes Gratis/Basic 9 €/Pro 25 €, con bolsa mensual de créditos que oculta al cliente el coste en USD — `src/lib/credits.ts`); pendiente OAuth verificado (F5).
Alrededor de cada proyecto cuelgan, módulo a módulo: keyword research,
títulos/metas, rank tracking, integraciones Google, generación de
contenido, auditoría técnica y geogrid local SEO — los 9 módulos del spec están
completos.

Sobre esa base, y siguiendo el mismo principio de "solo datos reales" pero fuera del
alcance original de 9 módulos, se añadió un conjunto de funcionalidad orientada a
igualar herramientas de la competencia (Dinorank y similares): TF-IDF, PageRank
interno, detección de contenido fino y de canibalizaciones, un Copilot de IA de solo
lectura, un módulo de Competidores (visibilidad + content gap), control de gasto con
tope por proyecto, avisos por email y generación automática de tareas desde hallazgos
de auditoría. Ver [`docs/01-vision-general.md`](./docs/01-vision-general.md) para el
estado exacto de cada pieza.

Cada módulo se planifica y construye en su propia sesión — no se adelanta
infraestructura (colas, caché, tablas de coste) para módulos que todavía no existen.

## Stack tecnológico

- **Next.js 16** (App Router) + TypeScript + Tailwind 4 (tokens CSS-first de la
  guía de estilo en `src/app/crawlea.css`) + **Manrope** + **modo oscuro** vía
  `next-themes` (`data-theme`, toggle en la cabecera) — reutiliza patrones ya
  validados en producción por el autor en otros proyectos (auth, cifrado,
  Docker/Traefik/Coolify)
- **PostgreSQL + Prisma** (adapter `PrismaPg`) — sin pgvector, esta app no usa embeddings
- **NextAuth (JWT)** — dos vías: Google OAuth (registro público del SaaS, env
  `GOOGLE_AUTH_CLIENT_ID/SECRET`; sin ellas el botón de Google no aparece) y
  credentials + bcrypt solo para el admin de la plataforma. El aislamiento
  multi-tenant vive en `src/lib/auth-guards.ts`: `requireSession()` verifica en
  BD que la cuenta siga activa (suspensión efectiva al instante) y
  `projectForSession()` filtra por propietario (el admin ve todo)
- **Cifrado AES-256-CBC** (`src/lib/crypto.ts`) — usado por el Módulo 6 para el refresh
  token de Google
- **OpenRouter** (`src/lib/seo/llm.ts`) — SDK `openai` apuntando a `https://openrouter.ai/api/v1`,
  usado por los Módulos 3, 4 y 1 (estructura de URLs), además del 7 y el **Copilot**
  (`src/lib/copilot/`, chat de solo lectura con contexto del proyecto inyectado como
  texto plano). Modelo configurable por `OPENROUTER_MODEL`
  (default `openai/gpt-4o-mini`), no hardcodeado — permite cambiar de proveedor
  (Claude, GPT, Gemini...) sin tocar código. Cliente con `timeout: 90_000` y
  `maxRetries: 0` explícitos (antes no tenía timeout propio y heredaba los 10 min
  por defecto del SDK, con reintentos automáticos sobre timeouts — causaba cuelgues
  silenciosos en Título/Meta y Contenido que un usuario percibía como "se
  cuelga siempre" sin relación real con el scraping)
- **cheerio** (`src/lib/seo/scrape.ts`) — scraping de URLs reales para Módulo 3 y 4
- **DataForSEO** (`src/lib/keywords/dataforseo.ts`) — Módulo 1: auth HTTP Basic
  (`DATAFORSEO_LOGIN`/`DATAFORSEO_PASSWORD`), dos endpoints — Keywords Data API para
  volumen/competición/CPC y DataForSEO Labs Search Intent para intención de búsqueda.
  Resultados cacheados en `KeywordDataCache` 30 días (compartidos entre proyectos: el
  volumen es un dato objetivo de SERP); cada llamada real se registra en `ApiUsageLog`.
- **DataForSEO SERP** (`src/lib/rank/serp.ts`) — Módulo 5: SERP orgánico de Google
  (`serp/google/organic/live/advanced`, depth configurable 10/30/50/100, default 10) para
  localizar la posición del dominio del proyecto. El cliente HTTP Basic compartido vive en
  `src/lib/dataforseo/`.
- **DataForSEO Maps SERP** (`src/lib/geogrid/maps.ts`) — Módulo 9: Maps SERP
  (`serp/google/maps/live/advanced`) con coordenadas exactas por punto (`location_coordinate`
  "lat,lng,zoom"), para el mapa de calor de posicionamiento local. Reutiliza el cliente y el
  matching de dominio del Módulo 5.
- **googleapis** (`src/lib/google/`) — OAuth2 + Search Console + GA4 (Admin y Data API)
  para el Módulo 6, un único paquete cubre las tres. Business Profile queda fuera hasta
  que Google apruebe el acceso a su API.
- **Cron interno sin Redis** (`src/instrumentation.ts` + `instrumentation-node.ts`,
  Módulos 8, 5 y 9) — cada 60s ejecuta en secuencia `runAuditJob` (una `AuditRun`
  pending), `runRankJob` (el proyecto con keywords de rank tracking más vencidas,
  hasta 50 por tick) y `runGeogridJob` (un `GeogridRun` pending). **Solo corre con
  `NODE_ENV=production`** — en `npm run dev` nunca se dispara, hace falta
  `npm run build && npm run start`. Para no depender de esperar al siguiente tick en
  dev, las rutas POST de auditoría y geogrid además disparan el procesamiento
  inmediatamente vía import dinámico fire-and-forget al crear el run.
- **robots-parser** + fetch/cheerio propios (`src/lib/audit/`) — crawler del Módulo 8,
  identificado como `CrawleaBot/1.0`, no como un navegador (a diferencia del scraper de
  Módulo 3/4). `PAGESPEED_API_KEY` (Google Cloud, sin OAuth) solo se consulta sobre la
  home del proyecto, nunca por página rastreada. El crawl también persiste el grafo de
  enlaces (`AuditRun.linkGraph`), que reutiliza el módulo de PageRank interno.
- **nodemailer** (`src/lib/notifications/`) — avisos por email opcionales (SMTP), sin
  proveedor gestionado. Dedupe por evento en `NotificationLog`; si no hay
  `SMTP_HOST`/`ALERT_TO` configurados, se omite el envío sin error visible.
- **Infraestructura:** VPS Contabo existente, Docker, Coolify, Traefik

Fuera del alcance actual, previstos para cuando el módulo correspondiente lo necesite:
Google Ads API (fuente alternativa de volumen para el Módulo 1), Business Profile API y
SEO para LLMs (menciones en ChatGPT/Gemini) — bloqueados por coste mínimo de terceros o
aprobación pendiente, ver `docs/01-vision-general.md`. Link Building (backlinks) ya no
está bloqueado — ver **Backlinks** en la ficha de proyecto, más abajo; usa la API de
Backlinks de DataForSEO, un producto separado del resto de la app (gasto nuevo, no
reutiliza llamadas ya pagadas).

## Esquema de base de datos (Prisma)

Ver [`docs/04-modelo-de-datos.md`](./docs/04-modelo-de-datos.md) para el detalle
completo (45 modelos). Resumen: `User` (cuenta: rol, plan, estado), `Project` (cliente/dominio, con
NAP, propiedad de Google seleccionada y tope de gasto opcional),
`TitleMetaGeneration` (historial del Módulo 3; `SchemaGeneration` quedó sin uso al retirar Schema),
`ApiUsageLog` (coste por llamada a OpenRouter/DataForSEO, base del control de gasto),
`GoogleConnection` (OAuth2 por usuario, Módulo 6), `ContentGeneration` (Módulo 7,
con versionado por tema) + `UrlOptimization` (Módulo 7, "Optimizar URL existente"),
`AuditRun` + `AuditPage` (Módulo 8, ampliado con checks
on-page/robots/sitemap), `KeywordStudy` + `Keyword` + `KeywordDataCache` (Módulo 1),
`RankKeyword` + `RankPosition` (Módulo 5), `GeogridRun` (Módulo 9), `TodoItem` (manual
+ auto-generado desde auditoría), `ProjectNote` + `ProjectNoteImage` (apuntes internos
del negocio del cliente, con fotos adjuntas guardadas como bytes),
`NotificationLog` (dedupe de avisos por email),
`CopilotThread`, `SerpCache` (compartida entre Rank Tracking y TF-IDF), `Competitor` +
`VisibilitySnapshot` (módulo Competidores), `BacklinkSnapshot` (módulo Backlinks,
mismo criterio que `VisibilitySnapshot`), `GscSnapshot` y `Ga4Snapshot` (paneles de
Search Console/Analytics, Módulo 6), `AppSetting` (secrets cifrados,
cascada BD→.env) y `GlobalSetting` (config JSON no sensible — p.ej. el default del
informe para todos los proyectos).

## Estructura de carpetas

Ver [`docs/02-arquitectura.md`](./docs/02-arquitectura.md).

## Panel de administración — secciones

> **`/admin` es el panel de la PLATAFORMA (solo role admin, Fase 2):** Resumen,
> Usuarios (suspender/reactivar, plan manual, tope de gasto manual, borrar) y Costes
> por cuenta. Lo que sigue describe la herramienta de proyectos, que vive en `/app`.

La navegación **ya no usa pestañas horizontales dentro de la ficha de proyecto**
(el antiguo `ProjectSubNav.tsx` no existe). Todo el nav vive en el sidebar global
(`src/components/admin/AdminSidebar.tsx`): Panel general / Proyectos / Costes /
Configuración siempre visibles, y —cuando la ruta es de un proyecto— un
`ProjectSwitcher.tsx` (buscador + últimos 5 recientes) seguido de la lista vertical
fija de módulos del proyecto. Ver `docs/02-arquitectura.md` → "Navegación" para el
detalle completo.

### Panel general (`/admin`)
Dashboard real (no placeholder): KPIs agregados, avisos cruzados (auditorías con
problemas, caídas de posición, gasto cerca del tope) y una tabla de salud por
proyecto.

### Proyectos (`/admin/proyectos`) — Módulo 2
Listar, crear y editar proyectos: nombre, dominio, NAP (si es negocio local, con
lat/lng para geogrid) y tope de gasto mensual opcional. La lista de To-do vive en la
pestaña **Tareas** de cada proyecto, no aquí.

### Costes (`/admin/costes`)
Panel de consumo de API del mes en curso (sección 5 del spec): gasto de DataForSEO
vs tope mensual configurado, total de todas las APIs (DataForSEO + OpenRouter) y
desglose por tipo de llamada y por proyecto. Además, **toda acción que gasta
muestra una estimación de coste antes de confirmar** (estilo WebCEO): el rank
tracking calcula el coste mensual según nº de keywords × depth × frecuencia (vive
al mover los selectores); el geogrid estima por rejilla; los estudios de keywords
muestran la tarifa plana. La estimación es orientativa — el coste real es el que
devuelve la API y se registra en `ApiUsageLog`.

### Configuración (`/admin/configuracion`)
Único ítem realmente global (no de proyecto) del sidebar aparte de Panel general y
Proyectos. Tres bloques:

- **Claves de API** (`src/lib/settings.ts`, modelo `AppSetting`): las claves de
  DataForSEO, OpenRouter, PageSpeed Insights, **Google OAuth (Client ID/Secret/
  Redirect URI)** y SMTP/avisos por email se pueden guardar aquí en vez de (o
  además de) el `.env` — cifradas en reposo con el mismo AES-256-CBC de
  `src/lib/crypto.ts`. `getSetting(key)` resuelve en cascada: fila en `AppSetting`
  (si se guardó desde la UI) → variable de entorno del mismo nombre → sin
  configurar. El valor real nunca vuelve al cliente una vez guardado — la UI solo
  sabe si está "configurado" y desde dónde (BD o `.env`); cambiarlo no requiere
  tocar el servidor ni reiniciar nada (caché en memoria de 30s, invalidada al
  guardar). `DATABASE_URL`, `NEXTAUTH_SECRET` y `ENCRYPTION_KEY` quedan fuera a
  propósito — son necesarias para arrancar la app o abrir la propia base de
  datos, no pueden vivir dentro de ella.
- **Informe — configuración por defecto** (`src/components/admin/InformeGlobalConfigCard.tsx`,
  modelo `GlobalSetting`): define qué secciones del informe (tasks, audit, rank,
  keywords, …) están activadas y en qué orden para TODOS los proyectos por defecto.
  Persiste en `GlobalSetting["INFORME_DEFAULT_CONFIG"]` como JSON sin cifrar (no es
  sensible). La cascada de resolución al abrir el informe de un proyecto es:
  `Project.reportConfig` (override explícito del proyecto) → `GlobalSetting.INFORME_DEFAULT_CONFIG`
  (global) → `DEFAULT_SECTIONS`/`DEFAULT_ORDER` hardcoded en `src/lib/informe/sections.ts`.
  Cada proyecto puede tener su propio override desde su InformeBuilder; el botón
  "Restablecer al default global" borra ese override (`DELETE /api/proyectos/[id]/informe/config`).
  **Regla permanente:** cualquier módulo o mejora nueva que añada datos reales
  (una tabla, un snapshot, un campo con valor de negocio) debe evaluar en la misma
  sesión de trabajo si corresponde una sección nueva o una ampliación en el Informe
  (`src/lib/informe/sections.ts` + `InformeBuilder.tsx`) — no como tarea aparte para
  más adelante. Registrar una sección nueva es barato (solo hay que añadirla a
  `SECTION_KEYS`/`SECTION_LABELS`, traer sus datos en `page.tsx` y añadir un
  `renderX` al `dispatch` de `InformeBuilder.tsx`; el checklist/reorder de
  Configuración y del InformeBuilder del proyecto la reconocen solos, sin UI
  dedicada) — el coste de olvidarlo es que el informe se queda desincronizado del
  resto de la herramienta sin que nadie se dé cuenta hasta que un cliente pregunta
  por un dato que sí existe pero no aparece.
- **Conexión con Google** (Módulo 6): OAuth2 (una conexión por usuario; la misma
  tarjeta vive también en `/app/perfil`). Conectar/desconectar, ver
  email y scopes concedidos. La *selección de propiedad* por proyecto vive en la
  ficha de cada proyecto, no aquí — la conexión es una, las propiedades son por
  proyecto.

### Ficha de proyecto (`/admin/proyectos/[id]/...`)
Módulos anidados por ruta, con el nav en el sidebar global (no pestañas locales), en
este orden: Ficha (pestañas Datos, Notas y Google), Tareas, Keywords (con las pestañas Arquitectura y Clusters), Analizador de URL, Título y Meta,
Contenido (con las pestañas TF-IDF y Editor), Auditoría (con las pestañas Enlaces y
Canibalizaciones, Velocidad y Cambios), Oportunidades (con Mejoras rápidas y Páginas que bajan), Rank Tracking, Competidores (con la pestaña Backlinks), Geogrid (solo si el
proyecto es negocio local con coordenadas), Informe. Las sub-herramientas fusionadas son
pestañas por ruta (`ModuleTabs.tsx` en el `layout.tsx` de cada módulo contenedor); las
rutas antiguas (`/arquitectura`, `/tfidf`, `/enlaces`, `/canibalizaciones`) redirigen
desde `next.config.ts`. El Copilot **no** es una
ruta/módulo del nav — es un widget flotante global (`CopilotWidget.tsx`, montado en
`AdminShell.tsx`), disponible en cualquier página de un proyecto sin navegar a ningún
sitio; ver el apartado "Copilot" más abajo.

- **Tareas** (Módulo 2, ampliado): CRUD manual de to-dos (texto + fecha límite
  opcional) **más** generación automática — al completarse una auditoría,
  `generateAuditTasks()` crea una tarea por tipo de hallazgo accionable (títulos/metas
  problemáticos, H1 ausente/duplicado, enlaces rotos, contenido fino, sin HTTPS...),
  identificadas por el prefijo `🔍 [Auditoría <fecha>]`. La siguiente auditoría marca
  `done` las automáticas anteriores antes de crear las nuevas — no se acumulan tareas
  obsoletas. Las tareas manuales nunca se tocan.
- **Ficha** (antes Perfil + Notas; grupo de rutas `(ficha)`, las URLs no cambian): pestaña
  **Datos** (un único formulario con nombre/dominio y el bloque **Negocio local**, siempre
  visible y sin interruptor: elegir la ficha de Google lo activa —`isLocalBusiness`, aparece
  "SEO local" en el menú— y rellena solo nombre, dirección, teléfono y horario desde la propia
  ficha, nunca a mano; Google Maps no da email. Con ficha elegida se ve su tarjeta con
  «Cambiar ficha» y «Quitar» (DELETE de `/geogrid/ficha`, que borra los datos derivados), sin
  buscador duplicado; resumen de estado del proyecto; panel **Poner en marcha el
  proyecto** —importa las keywords del estudio "General" a Rank Tracking con chequeo de
  posición y TF-IDF gratis, y analiza a todos los competidores—, que solo aparece cuando hay
  algo pendiente) y pestaña **Notas**.
- **Notas** (pestaña de la Ficha): cuaderno de apuntes internos del negocio del cliente (acuerdos,
  contactos, cosas a recordar) — modelo `ProjectNote`, cada apunte con
  **título opcional**, contenido en HTML enriquecido (negrita/cursiva/
  subrayado/color vía `RichTextEditor.tsx`, componente genérico basado en
  Tiptap — `useEditor`/`EditorContent` + `StarterKit`/`TextStyle`/`Color`/
  `Placeholder`, `immediatelyRender: false` para evitar mismatch de
  hidratación con SSR) y hasta 8 fotos adjuntas (`ProjectNoteImage`, límites
  en `src/lib/notes/constants.ts`). Fotos guardadas como `Bytes` **en
  Postgres, no en disco**: el runner de producción no tiene volumen
  persistente para uploads (se reconstruye en cada deploy), así que un
  archivo en disco se perdería en el siguiente build — bytea evita depender
  de un volumen nuevo o un proveedor externo (S3/Cloudinary) para un puñado
  de fotos de referencia por nota. Se sirven de una en una vía
  `GET .../notas/[noteId]/imagenes/[imageId]` (detrás de sesión, como
  cualquier fetch same-origin) con caché inmutable — una edición nunca
  sobreescribe una foto ya subida, crea una fila nueva. El HTML del editor es
  seguro de pintar con `dangerouslySetInnerHTML` porque el schema cerrado de
  Tiptap nunca emite `<script>`/`<iframe>`/atributos `on*`. Sin estado ni
  prioridad (a diferencia de `TodoItem`, no son tareas) y sin generación
  automática. No aparece en el Informe: es información interna del proyecto, no
  un resultado de trabajo SEO para enseñar al cliente.
- **Keywords** (Módulo 1): espacio de trabajo tipo Planificador por estudio.
  Siembras una keyword → DataForSEO Labs (`keyword_suggestions`) devuelve relacionadas
  con volumen/competición/CPC/intención/estacionalidad ya resueltos (se cachean al
  traerlas, así añadir después es gratis) → añades/quitas las que interesan → ese
  conjunto ES el estudio; las prioridades se recalculan en cada cambio. La
  **estacionalidad** (`monthly_searches`, 12 meses) llega gratis en la misma
  respuesta y se muestra como mini-sparkline "Tend." por keyword. Alternativa de
  "pegar lista" sigue disponible y resuelve vía caché + **una sola llamada de Keyword
  Overview** de Labs (volumen, intención, dificultad y estacionalidad; antes volumen
  `google_ads` a tarifa plana de 0,09 $ + intención): 0,012 $ + 0,00012 $ por keyword
  devuelta, unas 5 veces más barato con 50 keywords y con dificultad. Las keywords sin
  dato en Labs (long-tail muy pequeña) no se devuelven ni se cobran y quedan "sin dato".
  **Precios Labs verificados:** 0,012 $ por tarea + 0,00012 $ por ítem devuelto (sugerencias,
  overview, competidores...); las sugerencias admiten hasta 500 resultados (~0,07 $).
  `KeywordDataCache` es compartida entre cuentas, así que SOLO la escriben respuestas reales
  de DataForSEO en el servidor, nunca datos mandados por el navegador; guarda también la
  dificultad. `flattenMonthlySearches` entiende los dos formatos (Keywords Data y Labs) y se
  queda con los últimos 12 meses. Sobre
  el estudio: "Generar estructura de URLs" (vía OpenRouter). Solo DataForSEO como
  fuente por ahora (Google Ads, fuente alternativa, pendiente). Además del alta
  manual (siembra o pegar lista, que sigue creando estudios nuevos para
  investigar un tema aparte), **todas las importaciones automáticas**
  (Competidores, TF-IDF, Geogrid) caen siempre en un único estudio **"General"**
  por proyecto (`Project.defaultKeywordStudyId`, creado de forma perezosa en la
  primera importación vía `POST /keywords/estudios/default`) — un solo sitio
  para revisar y limpiar lo importado, en vez de un estudio nuevo por cada
  competidor/keyword de TF-IDF. Cada `Keyword` guarda su procedencia
  (`source`, p.ej. "Competidor x.com", "TF-IDF: keyword") para poder
  distinguirlas dentro del estudio. Tras importar, un aviso con enlaces
  directos a "Ver en Keywords"/"Ver en Arquitectura" (`?estudio=<id>`) evita
  tener que buscar el estudio a mano.
- **Arquitectura** (pestaña dentro de Keywords, ruta `/keywords/arquitectura`):
  visualiza `KeywordStudy.structure` (la misma "Generar estructura de
  URLs" del Módulo 1) como árbol vertical colapsable (`StructureTreeView.tsx`) — clic en
  una rama la expande con la URL completa propuesta. La AGRUPACIÓN es determinista, no
  la decide el LLM: `src/lib/keywords/keyword-hierarchy.ts` construye la jerarquía real a
  partir de longitud de keyword + volumen (la keyword más corta y con más volumen es el
  padre; cada keyword más larga cuelga de la más corta "contenida" en ella, sin límite de
  niveles — aplica igual a variantes geográficas que a cualquier otro atributo long-tail).
  `src/lib/keywords/structure.ts` decide con esa misma jerarquía qué nodos merecen página
  propia (cabeceras siempre; hojas con volumen real, con un tope de hermanas de bajo
  volumen por padre que se pliegan como keywords secundarias) — el LLM ya solo escribe
  h1/headings/navLabel de las páginas ya decididas, con fallback determinista si falla.
  `src/lib/keywords/structure-tree.ts` agrupa las `slug` resultantes por segmento de ruta
  y calcula el volumen de cada rama sumando el `searchVolume` real de las keywords que
  reclama (cruzado contra `Keyword`, nunca estimado), ordenando cada nivel por ese
  volumen. Sin estructura generada todavía, permite generarla desde aquí (mismo
  endpoint del Módulo 1).
- **Analizador de URL** (grupo On-Page, módulo `analizador`, **gratis y sin coste de API**):
  pegas cualquier URL (propia o de la competencia) y, opcionalmente, una keyword objetivo
  (si no la escribes y la URL ya posiciona en Rank Tracking, se usa esa) y descarga el HTML
  real y lo analiza con comprobaciones deterministas (`src/lib/url-analyzer/analyze.ts`, sin
  LLM): URL e indexación (código, redirecciones, HTTPS, noindex, canonical, slug), título y
  meta, encabezados (un H1, jerarquía sin saltos), keyword (en título, H1, URL, primeras 100
  palabras, densidad), contenido (mínimo de palabras, legibilidad, dependencia de JS),
  imágenes (alt, dimensiones, lazy), datos estructurados (JSON-LD válido y tipo adecuado),
  enlaces (internos, anchors genéricos) y móvil/redes (viewport, lang, Open Graph). Cada
  comprobación dice qué se ha encontrado, si está bien y **cómo arreglarlo**; hay puntuación
  0-100 por categoría y total, lista "qué arreglar primero", vista previa de Google y esquema
  de encabezados. Analiza el HTML INICIAL (lo que pinte JavaScript después no se ve) y no
  comprueba enlaces rotos (eso es la Auditoría). Historial por proyecto (`UrlAnalysis`) con
  comparación de puntuación contra el análisis anterior de la misma URL. La descarga pasa
  por `src/lib/net/safe-fetch.ts` (protección SSRF: solo http/https y puertos web, rechaza
  hosts privados/loopback/metadatos de nube, revalida cada redirección, tope de tamaño y de
  tiempo) y se limita a 30 análisis por usuario cada 10 min. `scrapePage` (Título y Meta,
  Contenido) usa ahora la misma descarga segura. **Pestaña Competidores** (`/analizador/competidores`,
  `ComparativaView.tsx`): la página de inicio de tu web y la de cada competidor, analizadas con el mismo
  motor (`src/lib/url-analyzer/run.ts#analyzeAndSave`, compartido con el análisis a mano). Al **añadir** un
  competidor y al pulsar **Analizar** en él (si no hay análisis de hace <7 días) su página se analiza sola,
  en segundo plano y gratis (`UrlAnalysis.competitorId`, borrado en cascada con el competidor; esos
  análisis no salen en el historial del Analizador). La comparativa (`compare.ts`, pura) da ranking por
  nota global (media de la del Analizador y la de la revisión profunda), tu posición, categorías donde el
  mejor competidor te saca ≥10 puntos, y los checks que tú no cumples y cumple la mitad o más de la
  competencia (y al revés) — todo sobre notas y checks medidos. Si la conexión con un dominio falla (p. ej. certificado roto solo en la versión sin www), se prueba
  la otra variante con/sin www (`src/lib/net/fetch-page.ts`). Botón «Analizar pendientes/Actualizar
  todos» (secuencial) y «Ver análisis» (`/analizador?analisis=<id>`). Sección en el Informe
  (Competidores → «Comparativa técnica») y MCP `get_tech_comparison`/`analyze_competitor_page`.
- **Título y Meta** (Módulo 3): URL → scraping real → 3 variantes de título/meta
  descripción vía OpenRouter, siguiendo [`docs/seo-rules.md`](./docs/seo-rules.md).
  Keyword objetivo manual opcional (puede venir del Módulo 1 cuando exista estudio).
- **Schema** (Módulo 4) — **RETIRADO**: se quitó el módulo (menú, rutas, API, sección del
  informe y `schema` de `MODULE_IDS`); `/schema` redirige al Analizador de URL, que sigue
  detectando y validando los datos estructurados de una página. La tabla `SchemaGeneration`
  se conserva (no se borran datos) pero ya no la usa nadie.
- **Rank Tracking** (Módulo 5): keywords seguidas por proyecto (desacopladas de los
  estudios) → "comprobar ahora" síncrono vía DataForSEO SERP o frecuencias
  programadas (diaria/semanal/mensual) que procesa el cron. `depth` configurable
  (10/30/50/100, default 10) por keyword — a mayor depth, mayor coste. Ubicación real
  opcional por keyword (comunidad/provincia/ciudad/municipio, `LocationPicker` — datos
  reales de `GET /v3/serp/google/locations/ES`, sin coste): sin elegir nada, España
  nacional (`locationCode` 2724). Posición actual con flecha de tendencia, mejor
  histórica y sparkline de evolución. Importa keywords desde un estudio del Módulo 1.
  **Google oculta los resultados tras `google.com/goto` (desde ago-oct 2026):** DataForSEO devuelve cada
  orgánico con `domain: "google.com"` y una URL de redirección; el dominio real solo viaja en `breadcrumb`/
  `website_name`. `src/lib/serp/real-domain.ts` (puro) lo recupera en origen y `organic-results.ts` guarda el SERP
  completo de cada chequeo en `RankPosition.results` (posición, dominio, URL, `urlExact`, título, snippet, miga,
  sitelinks...), que muestra la tarjeta **«Quién sale en Google»** (`SerpResultsCard`, `/rank/keywords/[kwId]/serp`),
  el Copilot, el Informe y el MCP `get_rank_serp`. La URL exacta no llega en la consulta rápida: tras cada chequeo
  fresco se encola una tarea en la cola estándar de DataForSEO (`src/lib/rank/resolve.ts`, modelo `SerpResolveTask`,
  ≈0,0006 $/10 resultados; `resolve_goto_urls` en live tarda 2-3 min y con depth 100 da timeout) y el cron
  (`pollUrlResolutions`, al inicio de `runRankJob`) completa las URLs en el chequeo y en `SerpCache`, y entonces lanza el
  TF-IDF con las páginas exactas. Un resultado con `urlExact=false` nunca se scrapea. Un «sin posición» de hoy sin
  `results` (anterior al arreglo) puede repetirse pese al guard diario.
  Solo orgánico (Geogrid → Módulo 9). Cada chequeo alimenta `SerpCache` (reutilizada por
  TF-IDF, ahora con snippet de cada resultado) y dispara un aviso por email si la
  posición cae ≥10. **Guard "un chequeo por día natural"** (Europe/Madrid): el primer
  chequeo del día fija la posición; los siguientes la devuelven gratis sin llamar a la
  API ni tocar el histórico (estabilidad frente a la fluctuación del SERP).
- **Google** (Módulo 6; vive en la pestaña *Google* de la **Ficha**, no en el menú): sin conexión de Google, la Ficha muestra el botón de conectar (también un banner en Datos); si la
  hay, selectores de propiedad de Search Console y GA4 (Business Profile deshabilitado,
  pendiente de aprobación de Google) + dashboard de últimos 28 días (clics/impresiones
  de GSC, sesiones/conversiones de GA4). Cada fuente se degrada de forma independiente
  si falla — un token revocado o una propiedad borrada no tumba la otra fuente. Además,
  cuando hay GSC seleccionado, un **panel de Search Console** (`src/components/admin/GscPanel.tsx`,
  ruta `/api/proyectos/[id]/google/search-console`) explota a fondo `searchanalytics.query`:
  KPIs (clics/impresiones/CTR/posición), top queries reales y top páginas (con tendencia
  vs. periodo anterior; hasta 250 cada una con "ver más"), desglose por dispositivo y país,
  evolución mensual (12 meses) y botón para importar las queries reales como semilla de un
  estudio del Módulo 1. Periodo configurable (28 días / 3 / 6 / 12 meses). Sin nueva
  conexión ni coste: misma API. Cada apertura persiste un **`GscSnapshot`** (dedupe por
  proyecto+mes) con totales, top queries/páginas y desgloses — lo lee el Copilot
  (`src/lib/copilot/context.ts`) y queda disponible para cruzar con otros módulos sin
  volver a llamar a la API. Análogo para GA4: un **panel de Analytics**
  (`src/components/admin/Ga4Panel.tsx`, ruta `/api/proyectos/[id]/google/analytics`)
  explota `runReport` con dimensiones reales (antes el dashboard general solo pedía
  sesiones/conversiones totales, sin ninguna) — canal de tráfico por defecto, páginas de
  aterrizaje, dispositivo y evolución mensual (12 meses), mismo periodo configurable.
  Cada apertura persiste un **`Ga4Snapshot`** (dedupe por proyecto+mes), también leído
  por el Copilot — cruza comportamiento on-site real (GA4) con lo que ya sabe de SERP
  (GSC). Cuota gratuita de Google, sin coste nuevo.
- **Contenido** (Módulo 7): tema + tipo (Blog/Página/Producto/Novedad GBP) + longitud
  objetivo → texto vía OpenRouter con encabezados en Markdown, con un tono profesional y
  cercano por defecto. Keyword objetivo y enlaces internos a incluir
  son manuales — si no se aportan, nunca se inventan. El botón **"Usar en Contenido"**
  del módulo TF-IDF inyecta vía `sessionStorage` los temas/términos del top-10, que el
  generador recibe (`tfidfTerms`) y pasa al prompt como guía de cobertura (cero coste:
  son datos del SERP que ya pagó el TF-IDF). Generaciones agrupadas por tema
  (versionado): comparar versiones con diff línea a línea (LCS), restaurar una
  anterior o regenerar. Segundo modo, **"Optimizar URL existente"**
  (`OptimizeUrlPanel.tsx`): dada una URL ya publicada, la scrapea (título/meta/H1/
  encabezados/texto), resuelve su keyword objetivo (manual o autosugerida desde
  Rank Tracking por coincidencia de URL, `src/lib/rank/find-tracked-keyword.ts`),
  cruza contra el TF-IDF de esa keyword (reusa lo ya calculado o lo lanza si falta,
  `getOrComputeTfidfResult()` — misma lógica que el módulo TF-IDF, extraída a
  `src/lib/tfidf/get-or-compute.ts`), el content gap de los competidores trackeados
  y el estudio "General" de keywords, y en vez de reescribir la página entera
  devuelve una **lista de cambios concretos** (JSON estricto del LLM: qué título/
  meta/H1/encabezado/contenido tocar y por qué), persistidos en `UrlOptimization`
  con historial por URL.
- **TF-IDF** (pestaña dentro de Contenido, ruta `/contenido/tfidf`): siembra una keyword + ubicación opcional (mismo `LocationPicker` que Rank
  Tracking) → top-10 orgánico real (vía `SerpCache` si ya existe, si no una llamada SERP
  nueva) → scraping de cada resultado → términos más relevantes por TF-IDF para orientar
  el contenido. Sin coste si el rank tracking ya consultó esa keyword/ubicación
  recientemente. El SERP cacheado guarda además la **posición y el snippet
  (description)** de cada resultado, así que el TF-IDF muestra *"cómo lo muestran tus
  competidores en Google"* (título + snippet del top-10) como ejemplo de copy
  accionable. El botón **"Usar en Contenido"** lleva los temas/términos al Módulo 7.
- **Auditoría** (Módulo 8): botón "Ejecutar auditoría ahora" → crea `AuditRun` pending
  → se procesa de inmediato (fire-and-forget) y también vía el cron interno como
  respaldo → rastreo del sitio ENTERO, no una muestra (`src/lib/audit/crawler.ts`:
  techo de seguridad 5000 páginas / profundidad 20, la cola se siembra desde
  sitemap.xml —siguiendo índices de sitemap— además de seguir enlaces; URLs
  normalizadas para no duplicar nodos por trailing slash/query params, identidad de
  cada página = su URL final tras redirect). Si el crawl se trunca por el techo de
  seguridad, la UI lo avisa (`AuditRun.truncated`). Revisa enlaces rotos, HTTPS,
  canonicals, meta robots, robots.txt, alts de imagen, títulos/metas/H1 tipo
  Screaming Frog, redirecciones, duplicados, enlaces externos, PageSpeed Insights de
  la home, y cruce de impresiones con Search Console si el proyecto tiene GSC
  conectado. Puntuación 0-100 en 5 categorías explicables (indexabilidad, enlaces,
  on-page, rendimiento, accesibilidad de imágenes — nunca caja negra), con gráfico
  de tendencia si hay 2+ auditorías. Completar una auditoría también genera las
  Tareas automáticas descritas arriba y dispara avisos por email. El procesamiento
  de auditorías (incluidas las mensuales programadas) va fire-and-forget desde
  `instrumentation-node.ts`, fuera de la cadena secuencial del cron — un crawl largo
  no bloquea rank tracking ni geogrid de otros proyectos. **Una página lenta nunca tumba la auditoría:**
  el límite de tiempo por página cubre también la lectura del cuerpo, que se reintenta una vez con más
  margen (25 s) y, si sigue sin cargar, la página queda marcada con la incidencia `load_failed` («Página que
  no carga», prioridad alta, genera Tarea) y no penaliza en la nota por lo que no se pudo leer. **Progreso en vivo:**
  `crawlSite` avisa de su avance (`onProgress`) y el job lo guarda cada ≤3 s en
  `AuditRun.progressPhase/progressDone/progressTotal` (fases páginas → enlaces → revisión profunda →
  guardado; se vacía al terminar; escrituras en cadena y esperadas antes del estado final); la vista, que
  ya consulta cada 3 s, muestra la barra («Rastreando páginas: 340 de ~560»; el total es una estimación
  que crece al descubrir páginas).
- **Auditoría profunda** (pestaña *Checks* de Auditoría, `src/lib/audit/deep/`, gratis): además del
  rastreo, cada auditoría analiza la página de inicio con ~85 comprobaciones deterministas en 10
  categorías (rastreo, URL, on-page, contenido, schema, rendimiento, accesibilidad, E-E-A-T,
  internacional, AI SEO). `page-checks.ts` es puro (HTML + cabeceras + robots.txt); `site-checks.ts`
  hace las pruebas de red (TLS/HTTP2, http→https, www, soft 404 real, llms.txt, bots de IA en
  robots.txt y contra el servidor, hreflang recíproco). Cada check devuelve estado
  (fail/improve/ok/na), el dato medido, **cómo arreglarlo** y la documentación oficial; lo que no
  aplica o no se pudo medir es `na` con el motivo, nunca una suposición. Se guarda en
  `AuditRun.deepChecks/deepScore` (aparte de `overallScore`, para no romper el histórico
  comparable), genera Tareas automáticas (`issueType` = `deep:<id>`; los avisos `advisory` no) y se
  lee por MCP (`get_audit_checks`), Copilot e Informe. El **Analizador de URL** ejecuta el mismo motor
  sobre cualquier URL (`runDeepAudit` con `prefetched`, reutiliza el HTML ya descargado; guarda `deep`
  dentro de `UrlAnalysis.result`, sin migración) y lo muestra con `AuditDeepChecks`; las pruebas de red
  usan `safeGet` (protección SSRF en cada salto). Pendiente: capa de IA (originalidad,
  intención, E-E-A-T, ortografía) — no incluida por coste y fiabilidad.
- **Enlaces** (pestaña dentro de Auditoría, ruta `/auditoria/enlaces`): PageRank interno
  calculado sobre el grafo de enlaces de la última
  auditoría completada (`AuditRun.linkGraph`), sin coste de API — páginas huérfanas,
  hubs principales, puntuación por página. Arriba del todo, **sugerencias de enlaces
  internos** (`src/lib/links/suggestions.ts`, deterministas y sin coste): páginas huérfanas,
  con un solo enlace entrante o que posicionan entre el 4 y el 30 (Rank Tracking), y
  desde qué páginas relacionadas enlazarlas con qué anchor. La relación se mide por
  términos compartidos en título/H1/meta; si no hay ninguna lo dice
  (`related=false`), nunca la inventa. Excluye ficheros (PDF...) y páginas no indexables.
- **Canibalizaciones** (pestaña dentro de Auditoría, ruta `/auditoria/canibalizaciones`):
  consulta directa a Search Console (mismo query posicionando
  varias URLs en 90 días) — requiere GSC conectado para el proyecto, sin coste de
  DataForSEO/OpenRouter.
- **Competidores + Backlinks** (una sola herramienta, ruta `/competidores`, con la pestaña
  `/competidores/backlinks`; la ruta antigua `/backlinks` redirige desde `next.config.ts`).
  El competidor es la unidad: la comparativa de arriba reúne, por dominio (el propio y cada
  competidor), tráfico estimado, keywords, posición media, fuerza del dominio **y autoridad,
  backlinks y dominios de referencia** (último `BacklinkSnapshot`). El botón **Analizar** de
  cada competidor hace las dos mitades seguidas —visibilidad (Labs) y perfil de backlinks (50
  por defecto)— con el coste combinado a la vista; "Analizar todos" solo paga lo que falta de
  cada uno; el modal de añadir competidor trae marcado "Analizarlo ahora". Nada se analiza
  sin que el coste se haya mostrado antes. El content gap sigue siendo una acción aparte.
- **Competidores — detalle** (Tier 2): tabla comparativa de un vistazo arriba del todo
  (proyecto + todos los competidores trackeados, ordenados por tráfico orgánico,
  con "Sin analizar" para los pendientes) — mismo patrón que la comparativa de
  Backlinks, 100% frontend, sin llamada nueva a la API. Trackear dominios
  competidores → ubicación de análisis
  opcional (mismo `LocationPicker`, aplica a "Analizar" y "Gap" de toda la sesión) →
  "Analizar" pide visibilidad real vía DataForSEO Labs (tráfico estimado, nº keywords,
  **distribución de fuerza del dominio** top3/10/100 + posición media, top keywords
  con CPC/dificultad/estacionalidad, e histórico de snapshots con **tendencia por
  competidor**) y content gap (`domain_intersection`: keywords que ranquea el
  competidor y el proyecto no). El content gap es una **tabla rica** — por keyword:
  volumen, CPC, dificultad, posición, mini-sparkline de estacionalidad y, al
  expandir, el **snippet + título + URL** con la que el competidor posiciona
  (ejemplo de copy). Todo ese detalle llega gratis en el mismo ítem que ya se pagaba
  (antes se tiraba). Cada competidor tiene botones **"Importar a estudio"** (lleva su
  gap + top al estudio **"General"** único del Módulo 1 — ver más abajo, no crea un
  estudio nuevo por competidor) y **"Añadir a seguimiento"** (Rank Tracking, manual),
  reutilizando los endpoints bulk existentes. Ver histórico ya calculado es gratis,
  solo "Analizar"/recalcular gap paga.
- **Backlinks** (Tier 3, antes bloqueado): enlazado externo — qué dominios enlazan al
  proyecto (y a cada competidor ya trackeado en Competidores, misma lista reutilizada,
  sin duplicarla) y cuánta autoridad tienen. A diferencia de Competidores, usa un
  producto de DataForSEO aparte (`src/lib/backlinks/dataforseo.ts`, API de Backlinks —
  gasto real nuevo, no reutiliza ninguna llamada ya pagada). "Analizar" por dominio
  (propio o competidor) trae autoridad (`rank` 0-1000), backlinks totales, dominios de
  referencia, dofollow/nofollow, rotos, y el listado de backlinks individuales — **todos**
  los campos que devuelve `backlinks/backlinks/live` (autoridad de dominio y de página,
  anchor, contexto textual, primera/última vez visto, roto/redirección con código HTTP,
  spam score, idioma/título/tamaño de la página de origen...), nada se descarta.
  Selector de cantidad por análisis (20/50/100/200/500/**Todos**, siempre priorizado por
  autoridad desc); "Todos" pagina contra la API hasta el total real del dominio, con el
  coste estimado mostrado y confirmación antes de lanzarlo. Persistido en
  `BacklinkSnapshot` (histórico, mismo criterio que `VisibilitySnapshot`). Filtros en la
  tabla por autoridad mínima, última vez visto y dofollow/nofollow, fila expandible con
  el resto de campos, y dos agregaciones: páginas propias con más enlaces entrantes y
  páginas de origen con más autoridad (a nivel de página, no de dominio). Tabla
  comparativa de autoridad entre el proyecto y sus competidores arriba de todo. **Gap de
  dominios de referencia** (por competidor, junto a su ficha): qué dominios enlazan al
  competidor y no al proyecto — igual que el content gap de keywords de Competidores,
  pero calculado 100% a partir de los backlinks ya analizados de ambos (`domainFrom` de
  `topBacklinks`), sin ninguna llamada nueva a DataForSEO. Solo aparece cuando ambos
  (proyecto y ese competidor) ya tienen análisis; su alcance depende de cuántos
  backlinks se pidieran al analizar cada uno. Ver histórico ya calculado es gratis,
  solo "Analizar" paga (guard de tope de gasto, re-comprobado antes de cada página en
  el modo "Todos").
- **Geogrid** (Módulo 9, solo negocios locales): keyword + rejilla (3×3/5×5/7×7) + radio
  → crea `GeogridRun` pending → se procesa de inmediato y también vía el cron →
  Maps SERP en cada punto con coordenada exacta, localiza la posición del negocio
  (match por place_id/nombre/dominio) → mapa de calor verde/amarillo/rojo, con
  histórico y comparación lado a lado entre dos runs de la misma keyword. Tope de
  gasto aplicado al inicio de cada run. Cada run del histórico se puede borrar
  (icono papelera); el borrado se bloquea si está pending/running para no
  machacar el job en curso (`DELETE /api/proyectos/[id]/geogrid/[runId]`).
- **Informe**: vista HTML de solo lectura con auditoría, rank tracking (con
  indicador de tendencia ↑/↓/→ por keyword), keywords (top del estudio "General"
  por prioridad, no solo totales), arquitectura de URLs (jerarquía real
  padres/hijos, no lista plana), Google (Search Console **y** GA4 — antes GA4
  no aparecía), backlinks (autoridad propia y de competidores) y gasto del mes,
  con hoja de estilos de impresión — "Guardar como PDF" es el propio diálogo de
  impresión del navegador, no hay generación de PDF en servidor ni versionado
  del informe. Además es **compartible y con marca blanca**: el propietario crea un
  enlace público de solo lectura (`/informe/[token]`, `Project.reportShareToken`, 192 bits,
  noindex, revocable; nunca muestra el gasto en APIs) y puede activar el **envío mensual**
  del enlace por email al cliente (`Project.reportEmailTo`, `runReportEmailJob` en el cron:
  el día 1 sale el informe del mes anterior, dedupe en `reportEmailLastMonth`; el primer
  envío es el mes siguiente a activarlo). La **marca** (`User.brandName/brandLogo/brandColor`,
  logo como data URL ≤150 KB) sustituye a Crawlea en encabezado, pie y emails. La carga de
  datos vive en `load-report.ts` (compartida por la vista del propietario y la pública, que
  NO comprueba permisos: lo hace quien la llama). Panel en `SharePanel.tsx`.
- **Visibilidad IA** (módulo propio y suelto en el menú, como Informe; módulo `ia`, **de pago**). Lo principal es el
  **AI Overview de Google por keyword**: sobre las keywords de Rank Tracking, una consulta
  al SERP orgánico (`load_async_ai_overview`, ~0,002 $ medidos, estimado a 0,004 $) dice si
  Google muestra respuesta con IA para esa búsqueda, qué fuentes cita y si te cita
  (`src/lib/ai-visibility/overview.ts`, modelo `AiOverviewCheck` con histórico). Es una
  medición estable y funciona en España; en búsquedas locales Google suele mostrar el
  mapa en vez del AI Overview, y "No lo muestra" es un dato real, no un fallo. **Rank Tracking
  lo alimenta solo**: si la cuenta tiene el módulo `ia`, cada chequeo de posición pide el AI
  Overview en el MISMO SERP (`withAiOverview` → `load_async_ai_overview`, sin llamada extra;
  la API puede facturar hasta +0,002 $ si Google lo carga asíncrono) y lo guarda como
  `AiOverviewCheck`; las cuentas sin el módulo no pagan ese posible extra, y un SERP servido
  desde caché no lo trae. El botón "Comprobar" del módulo cubre lo que Rank Tracking aún no
  ha medido. Como apoyo,
  **preguntas de cliente** (`AiPrompt`, máx. 30) lanzadas a ChatGPT (`gpt-4o-mini` con
  búsqueda web) y Perplexity (`sonar`) vía DataForSEO LLM Responses (`llm.ts`; ~0,027 $
  medidos en ChatGPT). Esto es una **muestra puntual, no una medición**: una respuesta de IA
  cambia de una vez a otra, y NO se hace muestreo repetido (carísimo), así que la UI no
  calcula porcentajes con ellas. `detect.ts` (pura) decide citado/mencionado y trata las
  fichas de Google Maps (que ChatGPT cita en consultas locales) por el nombre del negocio, no
  por "google.com". LLM Mentions de DataForSEO queda descartado: ChatGPT solo cubre EE. UU./inglés.
  Guard de créditos antes de cada consulta (`ApiUsageLog` `ia.*`). Sección propia en el Informe.
- **Copilot**: widget flotante persistente (`CopilotWidget.tsx`, montado en
  `AdminShell.tsx` — no remonta al navegar entre módulos, así que conserva estado con
  `useState` normal, sin Context ni librería nueva), no una página del nav. Tres
  estados: cerrado (burbuja), abierto (panel compacto) y minimizado (barra con el
  título del hilo activo, sin perder la conversación). Solo se renderiza dentro de un
  proyecto (`useProjectIdFromPath`, compartido con `AdminSidebar.tsx`) — el backend
  sigue siendo estrictamente por proyecto, sin endpoint global. Estado
  visual + último hilo activo por proyecto persisten en `localStorage`
  (`crawlea:copilotWidget`, mismo patrón que los "recientes" de `ProjectSwitcher.tsx`),
  así que sobreviven a recargas de página. Backend sin cambios: chat de solo lectura vía
  OpenRouter con el contexto del proyecto (auditoría, rankings, gasto) inyectado en el
  system prompt, varios hilos por proyecto con historial (`CopilotThread`), lógica
  extraída a `src/lib/copilot/useCopilotThreads.ts`. No tiene tool-calling — no puede
  modificar datos del proyecto.

## Regla: toda la respuesta de DataForSEO se guarda y se muestra

Cada petición a DataForSEO ya está pagada: **no se descarta ningún campo**. Si llega un dato,
se guarda (columna o `Json`) y tiene sitio en alguna vista, el Copilot o el Informe. Los
parsers viven en archivos puros (solo imports relativos) para probarlos contra respuestas
reales con `node --experimental-strip-types`:

- **Labs / Competidores** (`src/lib/competitors/parse.ts`, `types.ts`): valor del tráfico,
  movimiento (nuevas/suben/bajan/perdidas), anuncios de pago y, por keyword, tráfico (etv),
  intención, tendencia, puja, enlaces necesarios, bloques del SERP. `VisibilitySnapshot.dataVersion`
  (2 = completo): un snapshot v1 no cuenta como fresco y "Analizar" lo vuelve a pagar.
  `src/lib/keywords/parse-labs.ts` es la lectura común de Labs (estacionalidad `search_volume`,
  competición numérica) y `parseKeywordExtras` → `Keyword.extras`/`KeywordDataCache.extras`
  (puja, índice de competición, tendencia mensual/trimestral/anual, enlaces medios del top).
- **Rank Tracking** (`src/lib/serp/`): `SerpCache.panorama` y `RankPosition.serp` guardan los
  bloques del SERP (AI Overview, mapa, snippet, PAA...), el pack local y cómo se ve tu resultado.
- **Backlinks** (`src/lib/backlinks/parse.ts`): `BacklinkSnapshot.profile` = calidad del perfil
  (spam score, IPs/subredes, TLD, países, tipo de web, atributos, CMS/servidor); cada backlink
  guarda país/IP de origen, atributos, spam de destino, keywords de la página que enlaza.
- **Geogrid** (`src/lib/geogrid/maps.ts`): cada negocio del pack guarda teléfono, horario, fotos,
  si la ficha está reclamada, distribución de valoraciones, categorías adicionales, precio y
  justificaciones; el resumen de la rejilla compara a los competidores locales.
- **On-Page** (`src/lib/onpage/parse-extras.ts`): `OnPageAnalysis.extras` = tiempos, CLS, peso,
  recursos, coherencia título/meta↔contenido, duplicados, Open Graph, cabeceras. Un análisis sin
  `extras` no cuenta como fresco.
- **Visibilidad IA**: `AiCheck.fanOutQueries` (búsquedas internas del asistente) y tokens.
- **Copilot** (`src/lib/copilot/context.ts`) e **Informe** (competidores, backlinks) leen todo
  esto sin llamadas nuevas.

## Mejoras añadidas tras comparar con Semrush/Ahrefs/DinoRank (desplegadas en producción el 2026-10-17)

- **Oportunidades** (módulo propio, gratis, solo Search Console; `src/lib/opportunities/compute.ts`):
  pestaña *Mejoras rápidas* (página 2, cerca del top 3, CTR bajo; clics extra estimados con el CTR
  REAL del sitio, sin curva genérica; excluye marca) y *Páginas que bajan* (−30 % y ≥10 clics vs
  el periodo anterior). Botón «Crear tarea».
- **Brief de contenido** (`ContentBriefCard`, en TF-IDF) y **Editor** con puntuación en vivo
  (`src/lib/tfidf/editor-score.ts`, pestaña de Contenido). `TfidfResult.pageWordCounts` nuevo.
- **Auditoría**: pestañas *Cambios* (`src/lib/audit/diff.ts`: arregladas/nuevas entre las dos
  últimas auditorías) y *Velocidad* (`PageSpeedCheck`, PageSpeed por página, gratis).
- **Keywords → Clusters** (`src/lib/keywords/cluster.ts`): agrupa por top-10 compartido (≥3 URLs),
  usa SERP cacheado y paga solo el que falta (con coste a la vista).
- **Rank Tracking**: tarjeta *Cuota de visibilidad* frente a competidores (`share-of-voice.ts`).
- **Alertas** (`src/lib/notifications/alerts.ts`): auditoría que empeora, sale del top 10, AI
  Overview deja de citarte, competidor que crece, backlinks perdidos.
- Informe: sección *Velocidad de la web*; Copilot: velocidad y cambio de auditoría.
- **Competidores**: *Descubrir* (Labs `competitors_domain`, ≈0,013 $) y *Evolución* (curva mensual
  `TrafficHistory`, Labs `historical_rank_overview`, ≈0,13 $ por dominio, guardada 30 días).
  **Backlinks**: anchors y enlaces nuevos/perdidos (`BacklinkSnapshot.anchors/newLost`, ≈0,05 $,
  botón aparte). Parsers verificados contra respuestas reales de producción.
- **Google ya no es un módulo del menú**: es la pestaña *Google* de la **Ficha** (conectar la cuenta,
  elegir propiedades y ver los paneles de este proyecto; la URL sigue siendo `/proyectos/[id]/google`,
  ahora dentro del grupo `(ficha)`). El OAuth vuelve a la ficha vía cookie `google_oauth_return`.
- **Auditoría → pestañas**: Auditoría, Velocidad, Cambios, Enlaces y Canibalizaciones. Velocidad
  necesita `PAGESPEED_API_KEY` (Configuración); sin ella la pestaña lo dice.
- **Oportunidades** va en el menú (módulo `oportunidades`, gratis) y exige Search Console conectado.
- **Datos antiguos**: los análisis hechos antes (competidores, On-Page, backlinks, keywords) tienen
  el formato viejo y se vuelven a pagar al re-analizar; las pantallas nuevas salen vacías hasta entonces.
- **Coste real medido en producción** (sondeo del 2026-10-17: 0,188 $ frente a un tope de 0,10 $; el
  guard solo comprueba antes de cada llamada y `historical_rank_overview` costó 0,127 $): Labs
  `competitors_domain` ≈0,013 $, `historical_rank_overview` ≈0,127 $/dominio, Backlinks `anchors` y
  `bulk_new_lost_backlinks` ≈0,024 $ cada uno. `backlinks/timeseries_summary` rechaza `date_from`.
- **Sin verificar con datos reales**: Mejoras rápidas y Páginas que bajan (probadas solo con datos de
  prueba), Cambios entre auditorías, y `fan_out_queries` de Visibilidad IA (parseado según la
  documentación de DataForSEO, sin muestra real).
- **Pendiente**: reseñas de Google (Business Data) y Google Trends (sin probar su endpoint), portal de
  cliente con login, anchors también en las tarjetas de competidor (hoy solo el dominio propio).

## MCP de Crawlea (Claude Code)

`POST /api/mcp` es un servidor MCP propio (Streamable HTTP, JSON-RPC a mano en
`src/app/api/mcp/route.ts`) para trabajar los proyectos desde Claude Code: ~46 herramientas
(`src/lib/mcp/tools.ts`) que envuelven los handlers de `/api/proyectos/[id]/**` sin red
(`invoke.ts`), así que heredan aislamiento, gating por plan y guard de gasto. Auth con token
personal `crw_…` (`ApiToken`, solo el hash SHA-256 en BD; se crea en Mi perfil) que vale únicamente
en `/api/mcp`: la identidad se inyecta con AsyncLocalStorage (`src/lib/mcp/context.ts`) y
`requireSession()` la respeta. Disponible para todas las cuentas (`MCP_ADMIN_ONLY = false` en `src/lib/mcp/access.ts`; el gasto sale de los créditos de cada cuenta).
Dos vías de acceso: tokens `crw_…` a mano y **conector OAuth 2.1** (descubrimiento RFC 9728/8414, registro dinámico, PKCE, `/oauth/authorize`, `/api/oauth/*`; tokens `crwo_…` de 1 h con refresh rotatorio en `OAuthGrant`) para pegar solo la URL en Claude, ChatGPT o Cursor. Una herramienta que gasta dice su coste en la descripción. No es solo para Claude: cualquier cliente MCP
con URL remota sirve (Codex, Cursor, Gemini CLI, VS Code…); el perfil genera la configuración de cada uno.
Esquemas de herramientas simples (sin `anyOf`/`additionalProperties`) para que los acepten todos. Detalle e instalación en
[`docs/08-mcp.md`](./docs/08-mcp.md).

## Mediciones programadas (pestaña Mediciones de la Ficha)

Un solo sitio para decidir qué se vuelve a medir solo y cada cuánto (semanal, mensual o trimestral):
Rank Tracking, SEO local, Auditoría, Velocidad, Competidores y Backlinks. Modelo `MeasurementSchedule`
(una fila por proyecto y medición: `enabled`, `frequency`, `nextRunAt`, `lastRunAt`, `lastStatus`,
`lastMessage`). `src/lib/measurements/`: `modules.ts` (definiciones puras), `runners.ts` (un runner por
medición, que reutiliza la lógica y guarda en el histórico del propio módulo) y `job.ts`
(`runMeasurementsJob` en el cron, fire-and-forget con su guard, hasta 3 por tick; `executeMeasurement`
también sirve al botón «Medir ahora»). API `/api/proyectos/[id]/mediciones` (GET/PUT/POST). Al activar una
medición no se gasta nada: la primera automática llega una frecuencia después. Los costes salen a la vista
(por vez y al mes) y los runners respetan el tope de gasto; una medición que falla queda anotada sin parar
las demás. Un módulo nuevo que se pueda repetir debe añadirse aquí (`MEASUREMENT_MODULES` + su runner).
Los programadores anteriores (frecuencia por keyword de Rank Tracking, auditoría mensual) siguen
funcionando; el guard de «un chequeo por día» de Rank y el de «auditoría en curso» evitan duplicados.

## Regla: toda herramienta guarda y muestra su historial

Cada vez que se ejecuta una búsqueda, análisis o comprobación (de pago o gratis) queda guardada con
su fecha y resultado, y el módulo la enseña en su **Historial** (`HistoryDropdown` en la barra
superior, ver «Convenciones de UI»). Un módulo nuevo no se da por terminado sin su historial. Con
historial hoy: Analizador de URL, Título y Meta, Contenido, Auditoría, Geogrid, Visibilidad IA
(cada medición de AI Overview y cada pregunta a ChatGPT/Perplexity, `ia/historial`), Competidores
(análisis de visibilidad y curvas de evolución, `competidores/historial`), Backlinks
(`backlinks/historial`) y Velocidad (`velocidad/historial`); estos tres usan el componente genérico
`SimpleHistory` + una ruta `…/historial` que devuelve `{ items }` con la variación frente al análisis
anterior. Keywords tiene sus estudios como historial. Sin persistencia: Oportunidades (se calcula en
vivo desde Search Console), sin historial propio.

## Convenciones de UI (guía de estilo)

**Barra superior de módulo y historial:** todos los módulos con subpantallas, historial o
ambos empiezan con la misma barra blanca (`ModuleTabs.tsx`, en el `layout.tsx` del
módulo): a la izquierda las pestañas como píldoras con una línea de ayuda (o, si el módulo no
tiene pestañas, su nombre como única píldora) y a la derecha el **historial** del módulo
(`HistoryDropdown.tsx`, un desplegable que la vista monta por portal en
`#module-history-slot`). El historial NUNCA va en una columna lateral ni al final de la
página: así el contenido ocupa todo el ancho sin huecos. Un módulo nuevo con historial usa
`<HistoryDropdown count=… >{(close) => …}</HistoryDropdown>` y su layout trae la barra.

**Antes de crear o modificar cualquier componente, lee
[`Guia de estilo/GUIA-DE-ESTILO.md`](./Guia%20de%20estilo/GUIA-DE-ESTILO.md).**
Es la fuente de verdad visual: rampa índigo como único acento, neutros teñidos
de azul, coral (`alert`) SOLO para avisos/errores y bajadas de posición (no hay
verde ni amarillo en la interfaz), tipografía Manrope, tarjetas radio 20px con
sombra casi imperceptible, modo oscuro obligatorio (usa `bg-surface`/`text-ink`/
`border-line`, nunca colores fijos). Los tokens están en `src/app/crawlea.css`;
los alias de la identidad anterior (`bg-brand`, `text-signal`, `bg-sidebar`,
`bg-background`...) se definen en `globals.css` apuntando a la nueva paleta y se
retiran gradualmente a medida que las vistas adopten los tokens canónicos.

## Seguridad

- Contraseñas con `bcryptjs`, nunca en texto plano
- Rate limiting de login por IP y por email (`src/lib/rate-limit.ts`)
- Cabeceras de seguridad y CSP en `next.config.ts`
- Secrets cifrados con AES-256-CBC antes de tocar BD — nunca en texto plano (token de
  Google, `AppSetting` de Configuración). Las claves editables desde Configuración
  nunca vuelven al cliente tras guardarse: la API solo expone si están configuradas y
  desde dónde (BD o `.env`), nunca el valor
- OAuth de Google (Módulo 6): protección CSRF con cookie `google_oauth_state`
  (httpOnly, sameSite=lax, 10 min) comparada contra el parámetro `state` que Google
  devuelve — sin tabla de estados en BD. La cookie de sesión de NextAuth viaja intacta durante toda la redirección
  (SameSite=Lax permite cookies en navegación de nivel superior), así que
  `/api/google/oauth/callback` puede volver a comprobar `getServerSession` con normalidad

## Variables de entorno necesarias

Ver [`.env.example`](./.env.example).

## Git y control de versiones

- Commits en español, describiendo el porqué del cambio
- No hacer commit de `.env` (real) — solo `.env.example`
- Un módulo del spec = una sesión de planificación + implementación, no se mezclan

## Consideraciones de despliegue (VPS Contabo)

**Producción: crawlea.com**, stack Docker aislado en `/opt/crawlea` del VPS
(SSH `vps-omar`): `Dockerfile` multi-stage + `docker-compose.yaml` con redes,
volumen y límites de recursos propios; el Traefik compartido del VPS (Coolify)
enruta el dominio con SSL automático (Let's Encrypt) y `www` hace 301 al
dominio desnudo. `NEXTAUTH_URL` es env de runtime del compose. Actualizar:
`ssh vps-omar`, `cd /opt/crawlea`, `git pull`, `docker compose up -d --build`.
Detalle completo en `docs/03-entorno-desarrollo.md` → "Despliegue en producción".

## Gotcha de desarrollo

**Tras cualquier `prisma migrate`/`prisma generate` hay que reiniciar el dev server
(`npm run dev`).** Next.js dev NO recarga en caliente el cliente de Prisma: el proceso
sigue usando el cliente que cargó al arrancar. Si se añaden modelos/migraciones con el
dev server corriendo, las nuevas tablas (`prisma.geogridRun`, etc.) aparecen como
`undefined` en runtime (`Cannot read properties of undefined (reading 'findMany')`)
aunque el código y `tsc` estén bien. Síntoma: errores 500 en rutas que usan modelos
nuevos que desaparecen al reiniciar el dev.

## Estado y roadmap

Los 9 módulos del spec están completos, más la funcionalidad fuera de spec descrita
arriba ("Lo que estamos construyendo"), incluido ya Backlinks (antes Tier 3 bloqueado,
ver arriba). El proyecto está en transición a SaaS público multi-usuario: el roadmap
activo (5 fases, decisiones de producto aprobadas, estado por fase) vive en
[`docs/06-roadmap-saas.md`](./docs/06-roadmap-saas.md) y se actualiza en el mismo
commit que el cambio. Los pendientes históricos bloqueados por coste/terceros
(Google Ads, Business Profile API, SEO para LLMs) siguen en
[`docs/01-vision-general.md`](./docs/01-vision-general.md).

**Antes de tocar código:** [`docs/00-protocolo-trabajo.md`](./docs/00-protocolo-trabajo.md)
—invariantes no negociables (datos reales, aislamiento multi-tenant, guard de gasto),
recetas, checklist de verificación y coordinación entre varios agentes/personas.
