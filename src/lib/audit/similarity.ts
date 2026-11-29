// Contenido duplicado y casi duplicado entre páginas de una auditoría.
//
// Módulo PURO (sin imports de la app) para poder probarlo con
// `node --experimental-strip-types` contra texto real.
//
// - Duplicado exacto: mismo hash del texto principal normalizado.
// - Casi duplicado: similitud de Jaccard ESTIMADA con MinHash sobre shingles
//   de 3 palabras. Para no comparar todas las páginas con todas se usa LSH por
//   bandas: solo se comparan las páginas que comparten alguna banda de la firma.
//
// La firma NO se guarda en BD: vive en memoria durante el rastreo y solo se
// persiste el resultado (contentHash, con quién se parece y cuánto).

import { createHash } from "node:crypto";

export const SIGNATURE_SIZE = 64; // funciones hash por firma
const BANDS = 16; // 16 bandas × 4 filas: casi seguro detecta pares con ≥ 80 % de similitud
const ROWS = SIGNATURE_SIZE / BANDS;
const SHINGLE_WORDS = 3;
const MAX_WORDS = 5000; // más texto no mejora la estimación y cuesta CPU
const MAX_BUCKET = 200; // plantillas gigantes: no comparar cubos desbordados

/** Páginas con menos palabras de texto principal no se comparan (todo se parece en un texto corto). */
export const MIN_WORDS_FOR_SIMILARITY = 100;
/** Umbral por defecto de "casi duplicado" (similitud estimada, 0-1). */
export const NEAR_DUPLICATE_THRESHOLD = 0.85;

export function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function contentHash(normalized: string): string {
  return createHash("sha1").update(normalized).digest("hex").slice(0, 20);
}

function fnv1a(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

// Finalizador de MurmurHash3: mezcla barata de 32 bits para derivar N funciones hash.
function mix(x: number): number {
  x ^= x >>> 16;
  x = Math.imul(x, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return x >>> 0;
}

const SEEDS: number[] = Array.from({ length: SIGNATURE_SIZE }, (_, i) => mix(0x9e3779b9 * (i + 1)));

/** Firma MinHash del texto ya normalizado. null si hay menos palabras que un shingle. */
export function minhashSignature(normalized: string): number[] | null {
  const words = normalized.split(" ").filter(Boolean).slice(0, MAX_WORDS);
  if (words.length < SHINGLE_WORDS) return null;
  const sig = new Array<number>(SIGNATURE_SIZE).fill(0xffffffff);
  for (let i = 0; i + SHINGLE_WORDS <= words.length; i++) {
    const base = fnv1a(words.slice(i, i + SHINGLE_WORDS).join(" "));
    for (let k = 0; k < SIGNATURE_SIZE; k++) {
      const v = mix(base ^ SEEDS[k]);
      if (v < sig[k]) sig[k] = v;
    }
  }
  return sig;
}

export function estimateSimilarity(a: number[], b: number[]): number {
  let same = 0;
  for (let k = 0; k < SIGNATURE_SIZE; k++) if (a[k] === b[k]) same++;
  return same / SIGNATURE_SIZE;
}

export type SimilarityItem = {
  url: string;
  hash: string;
  signature: number[];
};

export type SimilarityMatch = {
  /** URL de la página con la que más se parece. */
  of: string;
  /** Porcentaje entero 0-100 (100 = idéntico). */
  similarity: number;
  exact: boolean;
};

/**
 * Devuelve, por URL, con qué otra página se parece más. Solo aparecen las que
 * tienen un duplicado exacto o un casi duplicado ≥ umbral. El orden de entrada
 * decide el desempate (la primera rastreada gana).
 */
export function findDuplicates(
  items: SimilarityItem[],
  threshold = NEAR_DUPLICATE_THRESHOLD
): Map<string, SimilarityMatch> {
  const out = new Map<string, SimilarityMatch>();

  // 1) Duplicados exactos: grupos con el mismo hash.
  const byHash = new Map<string, SimilarityItem[]>();
  for (const it of items) {
    const arr = byHash.get(it.hash) ?? [];
    arr.push(it);
    byHash.set(it.hash, arr);
  }
  const representatives: SimilarityItem[] = [];
  for (const group of byHash.values()) {
    representatives.push(group[0]);
    if (group.length < 2) continue;
    for (let i = 0; i < group.length; i++) {
      out.set(group[i].url, { of: i === 0 ? group[1].url : group[0].url, similarity: 100, exact: true });
    }
  }

  // 2) Casi duplicados: LSH por bandas sobre un representante por grupo exacto.
  const buckets = new Map<string, number[]>();
  representatives.forEach((it, idx) => {
    for (let b = 0; b < BANDS; b++) {
      const key = `${b}:${it.signature.slice(b * ROWS, (b + 1) * ROWS).join(",")}`;
      const arr = buckets.get(key);
      if (arr) arr.push(idx);
      else buckets.set(key, [idx]);
    }
  });

  const best = new Map<number, { other: number; sim: number }>();
  const seen = new Set<string>();
  for (const members of buckets.values()) {
    if (members.length < 2 || members.length > MAX_BUCKET) continue;
    for (let x = 0; x < members.length; x++) {
      for (let y = x + 1; y < members.length; y++) {
        const i = members[x];
        const j = members[y];
        const pairKey = i < j ? `${i}-${j}` : `${j}-${i}`;
        if (seen.has(pairKey)) continue;
        seen.add(pairKey);
        const sim = estimateSimilarity(representatives[i].signature, representatives[j].signature);
        if (sim < threshold) continue;
        for (const [a, b] of [[i, j], [j, i]] as const) {
          const cur = best.get(a);
          if (!cur || sim > cur.sim) best.set(a, { other: b, sim });
        }
      }
    }
  }

  for (const [idx, { other, sim }] of best) {
    const group = byHash.get(representatives[idx].hash) ?? [representatives[idx]];
    const pct = Math.min(99, Math.round(sim * 100)); // 100 queda reservado para el duplicado exacto
    for (const member of group) {
      if (out.has(member.url) && out.get(member.url)!.exact) continue; // ya marcada como duplicado exacto
      out.set(member.url, { of: representatives[other].url, similarity: pct, exact: false });
    }
  }

  return out;
}
