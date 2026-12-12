/** A stored JSON value as a plain object; anything else (null, array, scalar) is an empty one. */
export const asObject = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
