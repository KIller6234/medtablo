-- D5 (ADR 0040): public keys of the schedule widget for a clinic's own website.
-- Additive: one new client table, no existing table is changed, no data is read or written.
-- Old code ignores the table (a rollback of the application is safe).
CREATE TABLE "WidgetKey" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "publicKey" TEXT NOT NULL,
  "label" TEXT NOT NULL DEFAULT '',
  "branchId" TEXT,
  "allowedOrigins" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "consentAt" TIMESTAMP(3) NOT NULL,
  "consentBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "revokedAt" TIMESTAMP(3),
  "lastSeenAt" TIMESTAMP(3),
  CONSTRAINT "WidgetKey_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "WidgetKey_publicKey_check" CHECK ("publicKey" ~ '^wk_[A-Za-z0-9_-]{22}$'),
  CONSTRAINT "WidgetKey_label_check" CHECK (char_length("label") <= 80),
  CONSTRAINT "WidgetKey_allowedOrigins_check" CHECK (cardinality("allowedOrigins") <= 10)
);
CREATE UNIQUE INDEX "WidgetKey_publicKey_key" ON "WidgetKey"("publicKey");
CREATE INDEX "WidgetKey_organizationId_idx" ON "WidgetKey"("organizationId");
ALTER TABLE "WidgetKey" ADD CONSTRAINT "WidgetKey_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
