-- R2.2 (ADR 0039): the last known air-raid state is kept in the database, so that a restart of the
-- server during an alert does not show the schedule instead of the warning.
-- Additive: one new platform-only table, no existing table is touched, no data is read or changed.
-- One row per watched provider region that is in alert (R, Y or P), shared by all clinics of the
-- region, so there is no organizationId. Old code ignores the table (a rollback of the application
-- is safe).
CREATE TABLE "AlertState" (
  "regionId" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "startedAt" TIMESTAMP(3) NOT NULL,
  "startedSource" TEXT NOT NULL,
  "lastConfirmedAt" TIMESTAMP(3) NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AlertState_pkey" PRIMARY KEY ("regionId"),
  CONSTRAINT "AlertState_regionId_check" CHECK ("regionId" ~ '^[0-9]{1,6}$'),
  CONSTRAINT "AlertState_status_check" CHECK ("status" IN ('R', 'Y', 'P')),
  CONSTRAINT "AlertState_startedSource_check" CHECK ("startedSource" IN ('provider', 'detected'))
);
CREATE INDEX "AlertState_lastConfirmedAt_idx" ON "AlertState"("lastConfirmedAt");
