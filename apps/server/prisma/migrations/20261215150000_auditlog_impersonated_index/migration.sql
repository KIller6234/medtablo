-- Support-session rows are a tiny share of AuditLog, but the superadmin journal and the dashboard
-- events block filter on `impersonatedBy IS NOT NULL` (OR with actorType IN (platform, partner)).
-- A partial index keeps the table write cost near zero for ordinary client rows.
-- Additive: one index, no data change. Prisma cannot express a partial index in schema.prisma and
-- ignores it in `migrate diff` (same as "User_owner_key").
CREATE INDEX IF NOT EXISTS "AuditLog_impersonatedBy_createdAt_idx" ON "AuditLog"("impersonatedBy", "createdAt") WHERE "impersonatedBy" IS NOT NULL;

-- Screen.lastSeenAt is rewritten every ~120 s per screen; the index blocked HOT updates and no query
-- gains from it on a table of hundreds of rows (the online/offline filters seq-scan in milliseconds).
DROP INDEX IF EXISTS "Screen_lastSeenAt_idx";
