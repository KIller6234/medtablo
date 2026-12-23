// Helpers for the limits of the sector products (ADR 0052 item 8): a list read with one row over the limit
// proves that it is cut, and the cabinet says so; nothing is cut silently.
export function cutList<T>(rows: readonly T[], limit: number): { items: T[]; truncated: boolean } {
  return { items: rows.slice(0, limit), truncated: rows.length > limit };
}
