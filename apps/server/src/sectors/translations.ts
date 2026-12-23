/** One language of the translations of a row: field name -> text. */
export type Tr = Record<string, Record<string, string>>;

/** Only the rotation languages and the known fields are copied; a damaged row loses its translation, nothing more. */
export function trOf(
  raw: unknown,
  langs: readonly string[],
  fields: readonly string[],
): Tr | undefined {
  if (langs.length === 0 || typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return undefined;
  }
  const out: Tr = {};
  for (const lang of langs) {
    if (!Object.hasOwn(raw, lang)) continue;
    const one = (raw as Record<string, unknown>)[lang];
    if (typeof one !== 'object' || one === null || Array.isArray(one)) continue;
    const picked: Record<string, string> = {};
    for (const f of fields) {
      const v = Object.hasOwn(one, f) ? (one as Record<string, unknown>)[f] : undefined;
      if (typeof v === 'string' && v.trim() !== '' && v.length <= 400) picked[f] = v;
    }
    if (Object.keys(picked).length > 0) out[lang] = picked;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}
