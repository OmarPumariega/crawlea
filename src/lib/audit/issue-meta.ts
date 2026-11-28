// Fuente única de verdad para el texto de cada tipo de incidencia de
// auditoría — la usan tanto el servidor (generación de Tareas en job.ts)
// como el cliente (listado de incidencias en AuditoriaView). Vive en un
// módulo sin dependencias de servidor (sin prisma) para poder importarse
// desde un componente "use client" sin arrastrar código de servidor al bundle.

export type IssueMeta = {
  label: string;
  description: string;
  // null = incidencia informativa (noindex, sin impresiones GSC): se
  // muestra pero no se ofrece "cómo arreglar" ni cuenta como accionable
  // (tampoco genera Tarea automática, ver src/lib/audit/job.ts).
  fix: string | null;
  // Frase mostrada en "Reglas aprobadas" cuando 0 páginas tienen esta incidencia.
  passText: string;
  tab: "tecnica" | "onpage" | "local";
};

export const ISSUE_META: Record<string, IssueMeta> = {
  missing_canonical: {
    label: "Sin etiqueta canonical",
    description: "No se encontró etiqueta canonical en el <head>.",
    fix: "Añade <link rel='canonical' href='URL_CANÓNICA'> en el <head> para evitar contenido duplicado.",
    passText: "Todas las páginas rastreadas tienen una etiqueta canonical.",
    tab: "tecnica",
  },
  noindex: {
    label: "Marcada noindex",
    description: "La página está marcada explícitamente como noindex.",
    fix: null,
    passText: "Ninguna página está marcada como noindex.",
    tab: "tecnica",
  },
  x_robots_noindex: {
    label: "X-Robots-Tag: noindex",
    description:
      "La cabecera HTTP X-Robots-Tag desindexa la página, aunque su meta robots en HTML no lo diga — puede pasar desapercibido en una revisión manual del código fuente.",
    fix: null,
    passText: "Ninguna página envía X-Robots-Tag: noindex.",
    tab: "tecnica",
  },
  no_https: {
    label: "Sin HTTPS",
    description: "La página se sirve sin cifrado HTTPS.",
    fix: "Instala un certificado SSL y configura redirecciones 301 de HTTP a HTTPS en todo el sitio.",
    passText: "Todo el sitio se sirve por HTTPS.",
    tab: "tecnica",
  },
  redirect: {
    label: "Redirección (3xx)",
    description: "La página devuelve una redirección en vez de responder directamente.",
    fix: "Si es una redirección 301 permanente, actualiza los enlaces internos para apuntar directamente a la URL final.",
    passText: "No se detectaron páginas con redirección durante el rastreo.",
    tab: "tecnica",
  },
  broken_links: {
    label: "Enlaces rotos",
    description: "La página enlaza a una o más URLs internas que devuelven error.",
    fix: "Revisa cada enlace roto: actualiza la URL, añade una redirección 301, o elimina el enlace si ya no existe.",
    passText: "No se encontraron enlaces internos rotos.",
    tab: "tecnica",
  },
  no_gsc_impressions: {
    label: "Sin impresiones GSC (90 días)",
    description: "Sin impresiones en Search Console en los últimos 90 días.",
    fix: null,
    passText: "Todas las páginas rastreadas han recibido impresiones en Search Console en los últimos 90 días.",
    tab: "tecnica",
  },
  missing_alt: {
    label: "Imágenes sin alt",
    description: "Una o más imágenes de la página no tienen atributo alt.",
    fix: "Añade atributos alt descriptivos a las imágenes (describen la imagen para accesibilidad y SEO de imágenes).",
    passText: "Todas las imágenes rastreadas tienen texto alternativo.",
    tab: "onpage",
  },
  thin_content: {
    label: "Thin content (<300 palabras)",
    description: "La página tiene menos de 300 palabras de contenido.",
    fix: "Amplía el contenido a mínimo 300 palabras con información útil, única y relevante para el usuario.",
    passText: "Ninguna página tiene menos de 300 palabras.",
    tab: "onpage",
  },
  missing_title: {
    label: "Sin título",
    description: "La página no tiene etiqueta <title>.",
    fix: "Añade un <title> único de 50-60 caracteres en el <head> de cada página.",
    passText: "Todas las páginas tienen etiqueta <title>.",
    tab: "onpage",
  },
  title_long: {
    label: "Título largo (>65)",
    description: "El título supera los 65 caracteres; Google puede truncarlo en resultados.",
    fix: "Acorta el título a máximo 65 caracteres.",
    passText: "Ningún título supera los 65 caracteres.",
    tab: "onpage",
  },
  title_short: {
    label: "Título corto (<30)",
    description: "El título tiene menos de 30 caracteres.",
    fix: "Amplía el título a mínimo 30 caracteres para mejorar el CTR en los resultados.",
    passText: "Ningún título tiene menos de 30 caracteres.",
    tab: "onpage",
  },
  duplicate_title: {
    label: "Título duplicado",
    description: "El título coincide exactamente con el de otra página del sitio.",
    fix: "Cada página debe tener un título único. Personaliza los títulos para evitar canibalización.",
    passText: "No hay títulos duplicados entre páginas.",
    tab: "onpage",
  },
  missing_meta: {
    label: "Sin meta description",
    description: "La página no tiene meta description.",
    fix: "Añade una meta description de 120-160 caracteres que describa el contenido de la página.",
    passText: "Todas las páginas tienen meta description.",
    tab: "onpage",
  },
  meta_long: {
    label: "Meta larga (>160)",
    description: "La meta description supera los 160 caracteres.",
    fix: "Acorta la meta description a máximo 160 caracteres para que Google no la corte.",
    passText: "Ninguna meta description supera los 160 caracteres.",
    tab: "onpage",
  },
  meta_short: {
    label: "Meta corta (<120)",
    description: "La meta description tiene menos de 120 caracteres.",
    fix: "Amplía la meta description a mínimo 120 caracteres para mejor CTR.",
    passText: "Ninguna meta description tiene menos de 120 caracteres.",
    tab: "onpage",
  },
  duplicate_meta: {
    label: "Meta description duplicada",
    description: "La meta description coincide exactamente con la de otra página del sitio.",
    fix: "Cada meta description debe ser única. Personaliza cada una según el contenido de su página.",
    passText: "No hay meta descriptions duplicadas entre páginas.",
    tab: "onpage",
  },
  missing_h1: {
    label: "Sin H1",
    description: "La página no tiene ningún encabezado H1.",
    fix: "Añade un único encabezado H1 que describa el tema principal de la página.",
    passText: "Todas las páginas tienen un H1.",
    tab: "onpage",
  },
  multiple_h1: {
    label: "Múltiples H1",
    description: "La página tiene más de un encabezado H1.",
    fix: "Deja solo un H1 por página. Convierte los demás en H2 o H3.",
    passText: "Ninguna página tiene más de un H1.",
    tab: "onpage",
  },
  duplicate_content: {
    label: "Contenido duplicado",
    description:
      "El texto principal de la página (sin menú, cabecera ni pie) es idéntico al de otra página indexable del sitio.",
    fix: "Deja una sola versión: unifica las páginas con una redirección 301, marca la principal con canonical en las demás o reescribe el contenido para que cada página aporte algo propio.",
    passText: "No hay páginas con el contenido idéntico a otra.",
    tab: "onpage",
  },
  near_duplicate_content: {
    label: "Contenido casi duplicado (≥85 %)",
    description:
      "El texto principal se parece al de otra página indexable en un 85 % o más (similitud estimada sobre secuencias de 3 palabras). Compite con ella por las mismas búsquedas.",
    fix: "Diferencia las páginas (otro enfoque, datos propios, ejemplos distintos) o unifícalas con una redirección 301 / canonical si responden a la misma búsqueda.",
    passText: "No hay páginas con contenido casi duplicado.",
    tab: "onpage",
  },
  local_phone_missing: {
    label: "Sin teléfono visible",
    description: "La página no muestra ningún teléfono (ni enlace tel: ni número en el texto).",
    fix: "Muestra el teléfono del negocio en la cabecera o el pie de todas las páginas, como enlace tel: para que se pueda pulsar desde el móvil.",
    passText: "Todas las páginas indexables muestran un teléfono.",
    tab: "local",
  },
  local_phone_not_clickable: {
    label: "Teléfono sin enlace tel:",
    description: "La página muestra un teléfono pero no como enlace tel:, así que no se puede llamar con un toque desde el móvil.",
    fix: "Envuelve el teléfono en <a href=\"tel:+34XXXXXXXXX\">.",
    passText: "Los teléfonos visibles son enlaces tel:.",
    tab: "local",
  },
  local_phone_mismatch: {
    label: "Teléfono distinto al de la ficha",
    description: "Los teléfonos de la página no incluyen el teléfono del proyecto (el de la ficha de Datos).",
    fix: "Usa el mismo teléfono en la web, en el schema y en la ficha de Google (NAP coherente). Si el de la ficha de Datos está desactualizado, corrígelo allí.",
    passText: "Los teléfonos de las páginas coinciden con el del proyecto.",
    tab: "local",
  },
  local_phone_rare: {
    label: "Teléfono inusual (aparece en pocas páginas)",
    description: "La página muestra un teléfono que solo aparece en una o dos páginas del sitio y no es el del proyecto.",
    fix: "Revisa si es un número de otro negocio, de un proveedor o un resto antiguo. Si es del negocio, unifícalo con el teléfono principal.",
    passText: "No hay teléfonos inusuales repartidos por el sitio.",
    tab: "local",
  },
  local_no_contact_page: {
    label: "Sin página de contacto",
    description: "No se encontró ninguna página de contacto o ubicación entre las páginas rastreadas.",
    fix: "Crea una página de contacto con dirección, teléfono, horario y mapa, y enlázala desde todo el sitio.",
    passText: "El sitio tiene página de contacto.",
    tab: "local",
  },
  local_no_contact_link: {
    label: "Sin enlace a la página de contacto",
    description: "La página no enlaza a la página de contacto del sitio.",
    fix: "Incluye el enlace a Contacto en el menú o el pie para que aparezca en todas las páginas.",
    passText: "Todas las páginas indexables enlazan a la página de contacto.",
    tab: "local",
  },
  local_no_map: {
    label: "Sin mapa de Google",
    description: "Ninguna página rastreada incrusta un mapa de Google ni enlaza a Google Maps.",
    fix: "Incrusta el mapa de la ficha de Google Maps en la página de contacto (y enlaza «Cómo llegar»).",
    passText: "El sitio muestra un mapa o enlaza a Google Maps.",
    tab: "local",
  },
  local_no_whatsapp: {
    label: "Sin enlace de WhatsApp",
    description: "Ninguna página rastreada enlaza a WhatsApp.",
    fix: null,
    passText: "El sitio ofrece contacto por WhatsApp.",
    tab: "local",
  },
  local_no_schema: {
    label: "Sin datos estructurados de negocio local",
    description:
      "Ninguna página tiene un JSON-LD de negocio local (LocalBusiness o un tipo propio con dirección y teléfono).",
    fix: "Añade en la home un JSON-LD con el tipo más específico de tu negocio (LocalBusiness o un subtipo), con nombre, dirección, teléfono, horario y coordenadas.",
    passText: "El sitio incluye datos estructurados de negocio local.",
    tab: "local",
  },
  local_schema_phone_mismatch: {
    label: "Schema: teléfono distinto al de la ficha",
    description: "El teléfono del JSON-LD de negocio no coincide con el del proyecto.",
    fix: "Actualiza el campo telephone del schema para que coincida con el teléfono del negocio.",
    passText: "El teléfono del schema coincide con el del proyecto.",
    tab: "local",
  },
  local_schema_name_mismatch: {
    label: "Schema: nombre distinto al de la ficha",
    description: "El nombre del JSON-LD de negocio no coincide con el nombre del negocio del proyecto.",
    fix: "Usa en el schema el mismo nombre que en la ficha de Google y en la web.",
    passText: "El nombre del schema coincide con el del proyecto.",
    tab: "local",
  },
  local_schema_address_mismatch: {
    label: "Schema: código postal distinto al de la ficha",
    description: "El código postal del JSON-LD de negocio no coincide con el de la dirección del proyecto.",
    fix: "Corrige el postalCode del schema o la dirección del proyecto para que coincidan.",
    passText: "El código postal del schema coincide con el del proyecto.",
    tab: "local",
  },
};

export const TECNICA_ISSUES = Object.entries(ISSUE_META)
  .filter(([, m]) => m.tab === "tecnica")
  .map(([k]) => k);

export const ONPAGE_ISSUES = Object.entries(ISSUE_META)
  .filter(([, m]) => m.tab === "onpage")
  .map(([k]) => k);

export const LOCAL_ISSUES = Object.entries(ISSUE_META)
  .filter(([, m]) => m.tab === "local")
  .map(([k]) => k);
