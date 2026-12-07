-- Alert source replaced by Ukraine Alarm (ADR 0015). The old alerts.in.ua settings fields
-- `hromadaUid` (a uid of a different numbering, meaningless now) and `uidChanges` (rate-limit
-- bookkeeping) are removed from every Settings.alerts value. Every other field (oblast,
-- partialAsYellow, siren, showMap) is left untouched. Idempotent: a second run changes nothing.
-- Only JSON objects are touched: `-` on an array would remove matching elements instead.
-- System migration: it writes no AuditLog row. Organization.hromadaUid stays (unused column).
UPDATE "Settings"
SET "alerts" = ("alerts" - 'hromadaUid') - 'uidChanges'
WHERE jsonb_typeof("alerts") = 'object'
  AND ("alerts" ? 'hromadaUid' OR "alerts" ? 'uidChanges');
