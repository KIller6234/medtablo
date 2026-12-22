-- КК-5 (ADR 0046): letters to the cabinet when a screen is offline for long. Additive: two new client
-- tables, no existing table is changed, no data is read or written. Old code ignores them (a rollback
-- of the application is safe); no settings row = the letters are off.
CREATE TABLE "OfflineNotifySettings" (
  "organizationId" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "thresholdMin" INTEGER NOT NULL DEFAULT 30,
  "recipientIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "updatedBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "OfflineNotifySettings_pkey" PRIMARY KEY ("organizationId"),
  CONSTRAINT "OfflineNotifySettings_threshold_check" CHECK ("thresholdMin" BETWEEN 15 AND 240),
  CONSTRAINT "OfflineNotifySettings_recipients_check" CHECK (cardinality("recipientIds") <= 10)
);
ALTER TABLE "OfflineNotifySettings" ADD CONSTRAINT "OfflineNotifySettings_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ScreenOfflineNotice" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "screenId" TEXT NOT NULL,
  "episodeSeenAt" TIMESTAMP(3) NOT NULL,
  "offlineSentAt" TIMESTAMP(3),
  "recoverySentAt" TIMESTAMP(3),
  "failures" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ScreenOfflineNotice_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ScreenOfflineNotice_failures_check" CHECK ("failures" BETWEEN 0 AND 100)
);
CREATE UNIQUE INDEX "ScreenOfflineNotice_screenId_key" ON "ScreenOfflineNotice"("screenId");
CREATE INDEX "ScreenOfflineNotice_organizationId_idx" ON "ScreenOfflineNotice"("organizationId");
ALTER TABLE "ScreenOfflineNotice" ADD CONSTRAINT "ScreenOfflineNotice_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ScreenOfflineNotice" ADD CONSTRAINT "ScreenOfflineNotice_screenId_fkey"
  FOREIGN KEY ("screenId") REFERENCES "Screen"("id") ON DELETE CASCADE ON UPDATE CASCADE;
