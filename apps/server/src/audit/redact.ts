// Redaction and size limits for AuditLog.details. Only trusted, short facts belong there
// (docs/ARCHITECTURE.md "Audit journal"); this is a safety net, not a licence to dump data.
export const REDACTED = '[redacted]';
export const TRUNCATED = '[truncated]';
export const MAX_DEPTH = 6;
/** Max length of one string value inside details. */
export const MAX_STRING = 200;
/** Max serialized size of details, in characters. */
export const MAX_DETAILS_SIZE = 2048;

// Deliberately no bare `key`/`code` (they would hide `monkey`, `sortKey`, `statusCode`).
export const SECRET_KEY =
  /password|passwd|pwd|pass|secret|token|authorization|cookie|credential|bearer|session|pairCode|pin|apiKey|api_key|secretKey|privateKey|queueKey/i;

/** Deep copy with secret-looking keys replaced by `[redacted]` and long strings cut. */
export function redactDetails(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) return REDACTED;
  if (Array.isArray(value)) return value.map((v) => redactDetails(v, depth + 1));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        SECRET_KEY.test(k) ? REDACTED : redactDetails(v, depth + 1),
      ]),
    );
  }
  if (typeof value === 'string' && value.length > MAX_STRING) {
    return value.slice(0, MAX_STRING) + TRUNCATED;
  }
  return value;
}

/** Redact, then cap the serialized size: an oversized object becomes a short preview. */
export function sanitizeDetails(value: Record<string, unknown> | undefined): object {
  const clean = redactDetails(value ?? {}) as object;
  const text = JSON.stringify(clean);
  if (text.length <= MAX_DETAILS_SIZE) return clean;
  return { truncated: TRUNCATED, preview: text.slice(0, MAX_DETAILS_SIZE / 2 - 100) };
}
