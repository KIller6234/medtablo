-- Product `sport` (ADR 0052): trainings and sections of a sports club. Additive: six new tables (SportVenue,
-- SportSection, SportSession, SportChange, SportHoliday, SportSettings), ONE new column of "Screen"
-- ("sportVenueId"), the CHECK of "Screen"."template" widened to 'sport', one row of "Product".
--
-- Rollback (data of the club is lost; first `UPDATE "Screen" SET "template" = 'medical' WHERE "template" = 'sport'`):
--   DELETE FROM "Product" WHERE "code" = 'sport' AND NOT EXISTS (SELECT 1 FROM "Entitlement" WHERE "productCode" = 'sport');
--   ALTER TABLE "Screen" DROP CONSTRAINT "Screen_sportVenueId_check";
--   ALTER TABLE "Screen" DROP CONSTRAINT "Screen_template_check";
--   ALTER TABLE "Screen" ADD CONSTRAINT "Screen_template_check" CHECK ("template" IN ('medical', 'education'));
--   ALTER TABLE "Screen" DROP COLUMN "sportVenueId";
--   DROP TABLE "SportChange", "SportSession", "SportHoliday", "SportSettings", "SportSection", "SportVenue";

-- AlterTable
ALTER TABLE "Screen" ADD COLUMN     "sportVenueId" TEXT;

-- CreateTable
CREATE TABLE "SportVenue" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "name" TEXT NOT NULL,
    "capacity" INTEGER,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "translations" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SportVenue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SportSection" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "name" TEXT NOT NULL,
    "ageMin" INTEGER,
    "ageMax" INTEGER,
    "level" TEXT NOT NULL DEFAULT '',
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "translations" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SportSection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SportSession" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "sectionId" TEXT NOT NULL,
    "venueId" TEXT NOT NULL,
    "weekday" INTEGER NOT NULL,
    "startTime" TEXT NOT NULL,
    "endTime" TEXT NOT NULL,
    "coach" TEXT NOT NULL DEFAULT '',
    "week" TEXT NOT NULL DEFAULT 'all',
    "note" TEXT NOT NULL DEFAULT '',
    "translations" JSONB NOT NULL DEFAULT '{}',
    "extra" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SportSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SportChange" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "sessionId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "cancelled" BOOLEAN NOT NULL DEFAULT false,
    "venueId" TEXT,
    "coach" TEXT NOT NULL DEFAULT '',
    "startTime" TEXT NOT NULL DEFAULT '',
    "endTime" TEXT NOT NULL DEFAULT '',
    "note" TEXT NOT NULL DEFAULT '',
    "translations" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SportChange_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SportHoliday" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "dateFrom" DATE NOT NULL,
    "dateTo" DATE NOT NULL,
    "title" TEXT NOT NULL,
    "translations" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SportHoliday_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SportSettings" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "swapParity" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SportSettings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SportVenue_organizationId_branchId_idx" ON "SportVenue"("organizationId", "branchId");

-- CreateIndex
CREATE UNIQUE INDEX "SportVenue_id_organizationId_key" ON "SportVenue"("id", "organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "SportVenue_organizationId_name_key" ON "SportVenue"("organizationId", "name");

-- CreateIndex
CREATE INDEX "SportSection_organizationId_branchId_idx" ON "SportSection"("organizationId", "branchId");

-- CreateIndex
CREATE UNIQUE INDEX "SportSection_id_organizationId_key" ON "SportSection"("id", "organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "SportSection_organizationId_name_key" ON "SportSection"("organizationId", "name");

-- CreateIndex
CREATE INDEX "SportSession_organizationId_sectionId_idx" ON "SportSession"("organizationId", "sectionId");

-- CreateIndex
CREATE INDEX "SportSession_organizationId_venueId_idx" ON "SportSession"("organizationId", "venueId");

-- CreateIndex
CREATE INDEX "SportSession_organizationId_branchId_idx" ON "SportSession"("organizationId", "branchId");

-- CreateIndex
CREATE UNIQUE INDEX "SportSession_id_organizationId_key" ON "SportSession"("id", "organizationId");

-- CreateIndex
CREATE INDEX "SportChange_organizationId_date_idx" ON "SportChange"("organizationId", "date");

-- CreateIndex
CREATE INDEX "SportChange_organizationId_branchId_idx" ON "SportChange"("organizationId", "branchId");

-- CreateIndex
CREATE INDEX "SportChange_organizationId_venueId_idx" ON "SportChange"("organizationId", "venueId");

-- CreateIndex
CREATE UNIQUE INDEX "SportChange_sessionId_date_key" ON "SportChange"("sessionId", "date");

-- CreateIndex
CREATE INDEX "SportHoliday_organizationId_dateTo_idx" ON "SportHoliday"("organizationId", "dateTo");

-- CreateIndex
CREATE INDEX "SportHoliday_organizationId_branchId_idx" ON "SportHoliday"("organizationId", "branchId");

-- CreateIndex
CREATE UNIQUE INDEX "SportSettings_organizationId_key" ON "SportSettings"("organizationId");

-- CreateIndex
CREATE INDEX "Screen_sportVenueId_idx" ON "Screen"("sportVenueId");

-- AddForeignKey
ALTER TABLE "Screen" ADD CONSTRAINT "Screen_sportVenueId_organizationId_fkey" FOREIGN KEY ("sportVenueId", "organizationId") REFERENCES "SportVenue"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "SportVenue" ADD CONSTRAINT "SportVenue_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SportVenue" ADD CONSTRAINT "SportVenue_branchId_organizationId_fkey" FOREIGN KEY ("branchId", "organizationId") REFERENCES "Branch"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "SportSection" ADD CONSTRAINT "SportSection_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SportSection" ADD CONSTRAINT "SportSection_branchId_organizationId_fkey" FOREIGN KEY ("branchId", "organizationId") REFERENCES "Branch"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "SportSession" ADD CONSTRAINT "SportSession_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SportSession" ADD CONSTRAINT "SportSession_branchId_organizationId_fkey" FOREIGN KEY ("branchId", "organizationId") REFERENCES "Branch"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "SportChange" ADD CONSTRAINT "SportChange_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SportChange" ADD CONSTRAINT "SportChange_branchId_organizationId_fkey" FOREIGN KEY ("branchId", "organizationId") REFERENCES "Branch"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "SportHoliday" ADD CONSTRAINT "SportHoliday_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SportHoliday" ADD CONSTRAINT "SportHoliday_branchId_organizationId_fkey" FOREIGN KEY ("branchId", "organizationId") REFERENCES "Branch"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "SportSettings" ADD CONSTRAINT "SportSettings_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SportSession" ADD CONSTRAINT "SportSession_sectionId_organizationId_fkey" FOREIGN KEY ("sectionId", "organizationId") REFERENCES "SportSection"("id", "organizationId") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "SportSession" ADD CONSTRAINT "SportSession_venueId_organizationId_fkey" FOREIGN KEY ("venueId", "organizationId") REFERENCES "SportVenue"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "SportChange" ADD CONSTRAINT "SportChange_sessionId_organizationId_fkey" FOREIGN KEY ("sessionId", "organizationId") REFERENCES "SportSession"("id", "organizationId") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "SportChange" ADD CONSTRAINT "SportChange_venueId_organizationId_fkey" FOREIGN KEY ("venueId", "organizationId") REFERENCES "SportVenue"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- The shapes the code relies on (the validation of the content is in packages/shared).
ALTER TABLE "Screen" DROP CONSTRAINT "Screen_template_check";
ALTER TABLE "Screen" ADD CONSTRAINT "Screen_template_check" CHECK ("template" IN ('medical', 'education', 'sport'));
-- A venue binding only makes sense on a sport screen.
ALTER TABLE "Screen" ADD CONSTRAINT "Screen_sportVenueId_check" CHECK ("sportVenueId" IS NULL OR "template" = 'sport');
ALTER TABLE "SportVenue" ADD CONSTRAINT "SportVenue_capacity_check" CHECK ("capacity" IS NULL OR "capacity" BETWEEN 1 AND 10000);
ALTER TABLE "SportSection" ADD CONSTRAINT "SportSection_age_check"
  CHECK (("ageMin" IS NULL OR "ageMin" BETWEEN 0 AND 99) AND ("ageMax" IS NULL OR "ageMax" BETWEEN 0 AND 99)
    AND ("ageMin" IS NULL OR "ageMax" IS NULL OR "ageMin" <= "ageMax"));
ALTER TABLE "SportSession" ADD CONSTRAINT "SportSession_weekday_check" CHECK ("weekday" BETWEEN 1 AND 7);
ALTER TABLE "SportSession" ADD CONSTRAINT "SportSession_week_check" CHECK ("week" IN ('all', 'odd', 'even'));
ALTER TABLE "SportSession" ADD CONSTRAINT "SportSession_time_check"
  CHECK ("startTime" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "endTime" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "startTime" < "endTime");
ALTER TABLE "SportSession" ADD CONSTRAINT "SportSession_extra_check" CHECK (jsonb_typeof("extra") = 'object');
-- Both times of a change or none: '' means "not changed".
ALTER TABLE "SportChange" ADD CONSTRAINT "SportChange_time_check"
  CHECK (("startTime" = '' AND "endTime" = '')
    OR ("startTime" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "endTime" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "startTime" < "endTime"));
ALTER TABLE "SportVenue" ADD CONSTRAINT "SportVenue_translations_check" CHECK (jsonb_typeof("translations") = 'object');
ALTER TABLE "SportSection" ADD CONSTRAINT "SportSection_translations_check" CHECK (jsonb_typeof("translations") = 'object');
ALTER TABLE "SportSession" ADD CONSTRAINT "SportSession_translations_check" CHECK (jsonb_typeof("translations") = 'object');
ALTER TABLE "SportChange" ADD CONSTRAINT "SportChange_translations_check" CHECK (jsonb_typeof("translations") = 'object');
ALTER TABLE "SportHoliday" ADD CONSTRAINT "SportHoliday_translations_check" CHECK (jsonb_typeof("translations") = 'object');
-- A cancelled change carries no other values: it only says "this session does not take place on that date".
ALTER TABLE "SportChange" ADD CONSTRAINT "SportChange_cancelled_check"
  CHECK (NOT "cancelled" OR ("venueId" IS NULL AND "coach" = '' AND "startTime" = '' AND "endTime" = ''));
-- The branch of a session must follow its section and venue; that needs a join, so the code keeps it (ADR 0052).
ALTER TABLE "SportHoliday" ADD CONSTRAINT "SportHoliday_range_check"
  CHECK ("dateFrom" <= "dateTo" AND "dateTo" - "dateFrom" < 400);

-- The catalogue row exists since the data model migration; this keeps a fresh database right too.
INSERT INTO "Product" ("code", "name", "status", "updatedAt")
VALUES ('sport', 'Спорт', 'draft', CURRENT_TIMESTAMP)
ON CONFLICT ("code") DO NOTHING;
