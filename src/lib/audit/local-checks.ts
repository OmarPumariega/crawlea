// Checks de SEO local sobre las páginas rastreadas (solo proyectos de negocio
// local). Módulo PURO: la extracción recibe un CheerioAPI ya cargado y las
// comprobaciones trabajan sobre las señales extraídas, así se prueban contra
// HTML real con `node --experimental-strip-types`.
//
// Solo se afirma lo que se mide: el teléfono se compara con el del proyecto, el
// schema con los datos de la ficha, y el resto son presencias (tel:, mapa,
// WhatsApp, enlace a contacto). Los patrones de teléfono están pensados para
// numeración española (9 dígitos que empiezan por 6-9, con o sin +34).

import type { CheerioAPI } from "cheerio";

export type LocalSignals = {
  /** Teléfonos de enlaces tel: (normalizados a 9 dígitos), máx. 5. */
  tel: string[];
  /** Teléfonos visibles en el texto de la página (normalizados), máx. 5. */
  phones: string[];
  whatsapp: boolean;
  map: boolean;
  schema: {
    /** Hay un nodo JSON-LD de negocio local (LocalBusiness o con dirección + teléfono). */
    business: boolean;
    phones: string[];
    name: string | null;
    postalCode: string | null;
  };
};

export type LocalContext = {
  /** Teléfono del proyecto ya normalizado (9 dígitos) o null. */
  phone: string | null;
  businessName: string | null;
  /** Código postal de 5 dígitos extraído de la dirección del proyecto, o null. */
  postalCode: string | null;
};

export type LocalPageInput = {
  url: string;
  statusCode: number | null;
  metaRobots: string | null;
  xRobotsTag: string | null;
  signals: LocalSignals | null;
};

const PHONE_PATTERNS = [
  /(?<![\d])(?:(?:\+|00)?34[\s.-]?)?[6-9]\d{2}[\s.-]?\d{3}[\s.-]?\d{3}(?![\d])/g,
  /(?<![\d])(?:(?:\+|00)?34[\s.-]?)?[6-9]\d{2}[\s.-]?\d{2}[\s.-]?\d{2}[\s.-]?\d{2}(?![\d])/g,
];
const CONTACT_PATH = /(contact|contacto|contactar|contactanos|donde-estamos|ubicacion|localizacion|como-llegar)/i;
const MAX_PHONES = 5;

/** Teléfono → 9 dígitos (sin prefijo +34/0034). null si no parece un teléfono. */
export function normalizePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let digits = raw.replace(/\D/g, "");
  if (digits.startsWith("0034")) digits = digits.slice(4);
  else if (digits.startsWith("34") && digits.length === 11) digits = digits.slice(2);
  if (digits.length < 9) return null;
  return digits.slice(-9);
}

export function postalCodeOf(address: string | null | undefined): string | null {
  const m = address?.match(/(?<!\d)(\d{5})(?!\d)/);
  return m ? m[1] : null;
}

function normName(s: string | null | undefined): string {
  return (s ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function add<T>(arr: T[], v: T | null) {
  if (v !== null && !arr.includes(v) && arr.length < MAX_PHONES) arr.push(v);
}

export function visiblePhones(text: string): string[] {
  const found: string[] = [];
  for (const re of PHONE_PATTERNS) {
    for (const m of text.matchAll(re)) add(found, normalizePhone(m[0]));
  }
  return found;
}

type JsonObj = Record<string, unknown>;

function flattenJsonLd(parsed: unknown, out: JsonObj[] = []): JsonObj[] {
  if (Array.isArray(parsed)) parsed.forEach((p) => flattenJsonLd(p, out));
  else if (parsed && typeof parsed === "object") {
    const obj = parsed as JsonObj;
    out.push(obj);
    if (obj["@graph"]) flattenJsonLd(obj["@graph"], out);
  }
  return out;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/** Extrae las señales locales de una página ya cargada con cheerio. */
export function extractLocalSignals($: CheerioAPI, bodyText: string): LocalSignals {
  const tel: string[] = [];
  $('a[href^="tel:" i]').each((_, el) => {
    add(tel, normalizePhone(decodeURIComponent($(el).attr("href")?.slice(4) ?? "")));
  });

  const whatsapp =
    $('a[href*="wa.me" i], a[href*="api.whatsapp.com" i], a[href*="web.whatsapp.com" i], a[href^="whatsapp:" i]').length > 0;

  const map =
    $('iframe[src*="google.com/maps" i], iframe[src*="maps.google" i], iframe[src*="openstreetmap.org" i]').length > 0 ||
    $('a[href*="google.com/maps" i], a[href*="maps.app.goo.gl" i], a[href*="goo.gl/maps" i], a[href*="maps.google" i]').length > 0;

  const schema: LocalSignals["schema"] = { business: false, phones: [], name: null, postalCode: null };
  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).contents().text().trim();
    if (!raw) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    for (const node of flattenJsonLd(parsed)) {
      const types = ([] as unknown[]).concat(node["@type"] ?? []).map(String);
      const address = node.address as JsonObj | string | undefined;
      const phone = normalizePhone(str(node.telephone));
      const isLocal = types.some((t) => /LocalBusiness/i.test(t)) || (!!address && !!phone);
      if (!isLocal) continue;
      schema.business = true;
      add(schema.phones, phone);
      schema.name ??= str(node.name);
      if (!schema.postalCode) {
        schema.postalCode =
          typeof address === "object" && address ? str(address.postalCode) : postalCodeOf(typeof address === "string" ? address : null);
      }
    }
  });

  return { tel, phones: visiblePhones(bodyText), whatsapp, map, schema };
}

function isIndexable(p: LocalPageInput): boolean {
  if (p.statusCode !== 200 || !p.signals) return false;
  const robots = `${p.metaRobots ?? ""} ${p.xRobotsTag ?? ""}`.toLowerCase();
  return !robots.includes("noindex");
}

/**
 * Incidencias de SEO local por URL. `linkGraph` es el grafo de enlaces internos
 * del rastreo (url → enlaces). Si el proyecto no tiene teléfono/nombre/código
 * postal, esas comparaciones se omiten (no hay con qué comparar).
 */
export function buildLocalIssues(
  pages: LocalPageInput[],
  linkGraph: { url: string; links: string[] }[],
  ctx: LocalContext
): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const flag = (url: string, issue: string) => {
    const arr = out.get(url) ?? [];
    if (!arr.includes(issue)) arr.push(issue);
    out.set(url, arr);
  };

  const eligible = pages.filter(isIndexable);
  if (eligible.length === 0) return out;
  const home = eligible[0];

  // En cuántas páginas aparece cada teléfono visible.
  const phonePages = new Map<string, number>();
  for (const p of eligible) for (const ph of p.signals!.phones) phonePages.set(ph, (phonePages.get(ph) ?? 0) + 1);

  const contact = eligible.find((p) => CONTACT_PATH.test(new URL(p.url).pathname));
  const linksOf = new Map(linkGraph.map((n) => [n.url, new Set(n.links)]));

  for (const p of eligible) {
    const s = p.signals!;
    const known = new Set([...s.tel, ...s.phones, ...s.schema.phones]);

    if (s.tel.length === 0 && s.phones.length === 0) flag(p.url, "local_phone_missing");
    else if (s.tel.length === 0) flag(p.url, "local_phone_not_clickable");

    if (ctx.phone && known.size > 0 && !known.has(ctx.phone)) flag(p.url, "local_phone_mismatch");

    if (eligible.length >= 10) {
      for (const ph of s.phones) {
        if (ph !== ctx.phone && (phonePages.get(ph) ?? 0) <= 2) flag(p.url, "local_phone_rare");
      }
    }

    if (contact && p.url !== contact.url && !linksOf.get(p.url)?.has(contact.url)) flag(p.url, "local_no_contact_link");

    if (s.schema.business) {
      if (ctx.phone && s.schema.phones.length > 0 && !s.schema.phones.includes(ctx.phone)) flag(p.url, "local_schema_phone_mismatch");
      const a = normName(s.schema.name);
      const b = normName(ctx.businessName);
      if (a && b && !a.includes(b) && !b.includes(a)) flag(p.url, "local_schema_name_mismatch");
      if (ctx.postalCode && s.schema.postalCode && postalCodeOf(s.schema.postalCode) !== ctx.postalCode) {
        flag(p.url, "local_schema_address_mismatch");
      }
    }
  }

  // Comprobaciones de sitio entero: se señalan en la página de contacto (o la home).
  const anchor = contact ?? home;
  if (!contact) flag(home.url, "local_no_contact_page");
  if (!home.signals!.schema.business && !eligible.some((p) => p.signals!.schema.business)) flag(home.url, "local_no_schema");
  if (!eligible.some((p) => p.signals!.map)) flag(anchor.url, "local_no_map");
  if (!eligible.some((p) => p.signals!.whatsapp)) flag(home.url, "local_no_whatsapp");

  return out;
}
