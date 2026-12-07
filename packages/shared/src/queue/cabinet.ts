// Cabinet comparison key. Kept free of imports: the player bundles it, and must not pull the
// zod schemas of settings.ts along (ADR 0012 size budget).

/** Latin letters that look like Cyrillic ones (after lower-casing) -> the Cyrillic letter. */
const LOOKALIKE: Record<string, string> = {
  a: 'а',
  b: 'в',
  c: 'с',
  e: 'е',
  h: 'н',
  i: 'і',
  k: 'к',
  m: 'м',
  o: 'о',
  p: 'р',
  t: 'т',
  x: 'х',
};

/**
 * Cabinet text -> comparison key: "Каб. 12 " = "12" = "кабінет №12"; "12А" (Cyrillic) = "12A"
 * (Latin) = "12-А" = "12 а". '' means "nothing usable": it must never match anything.
 */
export function normalizeCabinet(v: string): string {
  return v
    .normalize('NFC')
    .toLowerCase()
    .trim()
    .replace(/^(кабінет|кабинет|каб|cabinet|cab|room|office)(?!\p{L})\.?/u, '')
    .replace(/[a-z]/g, (c) => LOOKALIKE[c] ?? c)
    .replace(/[№#.]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/(\p{N})[\s-]+(?=\p{L})/gu, '$1');
}
