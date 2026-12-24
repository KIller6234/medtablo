-- Product `culture` (ADR 0053): events and shows of a cultural venue. Additive: five new tables (CultureVenue,
-- CultureEvent, CultureShow, CultureHoliday, CultureSettings), ONE new column of "Screen" ("cultureVenueId"),
-- the CHECK of "Screen"."template" widened to 'culture', one row of "Product" (it exists since the data model
-- migration; the insert is a no-op there).
--
-- Rollback (data of the venue is lost; first `UPDATE "Screen" SET "template" = 'medical' WHERE "template" = 'culture'`):
--   (the "Product" row of `culture` is not removed: it exists since the data model migration and accesses may point at it)
--   ALTER TABLE "Screen" DROP CONSTRAINT "Screen_cultureVenueId_check";
--   ALTER TABLE "Screen" DROP CONSTRAINT "Screen_template_check";
--   ALTER TABLE "Screen" ADD CONSTRAINT "Screen_template_check" CHECK ("template" IN ('medical', 'education', 'sport'));
--   ALTER TABLE "Screen" DROP COLUMN "cultureVenueId";
--   DROP TABLE "CultureShow", "CultureHoliday", "CultureSettings", "CultureEvent", "CultureVenue";

-- AlterTable
ALTER TABLE "Screen" ADD COLUMN     "cultureVenueId" TEXT;

-- CreateTable
CREATE TABLE "CultureVenue" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "name" TEXT NOT NULL,
    "capacity" INTEGER,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "translations" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CultureVenue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CultureEvent" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "title" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT '',
    "ageLimit" TEXT NOT NULL DEFAULT '',
    "durationMin" INTEGER,
    "description" TEXT NOT NULL DEFAULT '',
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "translations" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CultureEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CultureShow" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "eventId" TEXT NOT NULL,
    "venueId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "startTime" TEXT NOT NULL,
    "endTime" TEXT NOT NULL,
    "price" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'scheduled',
    "note" TEXT NOT NULL DEFAULT '',
    "translations" JSONB NOT NULL DEFAULT '{}',
    "extra" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CultureShow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CultureHoliday" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "dateFrom" DATE NOT NULL,
    "dateTo" DATE NOT NULL,
    "title" TEXT NOT NULL,
    "translations" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CultureHoliday_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CultureSettings" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "horizonDays" INTEGER NOT NULL DEFAULT 3,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CultureSettings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CultureVenue_organizationId_branchId_idx" ON "CultureVenue"("organizationId", "branchId");

-- CreateIndex
CREATE UNIQUE INDEX "CultureVenue_id_organizationId_key" ON "CultureVenue"("id", "organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "CultureVenue_organizationId_name_key" ON "CultureVenue"("organizationId", "name");

-- CreateIndex
CREATE INDEX "CultureEvent_organizationId_branchId_idx" ON "CultureEvent"("organizationId", "branchId");

-- CreateIndex
CREATE UNIQUE INDEX "CultureEvent_id_organizationId_key" ON "CultureEvent"("id", "organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "CultureEvent_organizationId_title_key" ON "CultureEvent"("organizationId", "title");

-- CreateIndex
CREATE INDEX "CultureShow_organizationId_date_idx" ON "CultureShow"("organizationId", "date");

-- CreateIndex
CREATE INDEX "CultureShow_organizationId_eventId_idx" ON "CultureShow"("organizationId", "eventId");

-- CreateIndex
CREATE INDEX "CultureShow_organizationId_venueId_idx" ON "CultureShow"("organizationId", "venueId");

-- CreateIndex
CREATE INDEX "CultureShow_organizationId_branchId_idx" ON "CultureShow"("organizationId", "branchId");

-- CreateIndex
CREATE UNIQUE INDEX "CultureShow_id_organizationId_key" ON "CultureShow"("id", "organizationId");

-- CreateIndex
CREATE INDEX "CultureHoliday_organizationId_dateTo_idx" ON "CultureHoliday"("organizationId", "dateTo");

-- CreateIndex
CREATE INDEX "CultureHoliday_organizationId_branchId_idx" ON "CultureHoliday"("organizationId", "branchId");

-- CreateIndex
CREATE UNIQUE INDEX "CultureSettings_organizationId_key" ON "CultureSettings"("organizationId");

-- CreateIndex
CREATE INDEX "Screen_cultureVenueId_idx" ON "Screen"("cultureVenueId");

-- AddForeignKey
ALTER TABLE "Screen" ADD CONSTRAINT "Screen_cultureVenueId_organizationId_fkey" FOREIGN KEY ("cultureVenueId", "organizationId") REFERENCES "CultureVenue"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "CultureVenue" ADD CONSTRAINT "CultureVenue_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CultureVenue" ADD CONSTRAINT "CultureVenue_branchId_organizationId_fkey" FOREIGN KEY ("branchId", "organizationId") REFERENCES "Branch"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "CultureEvent" ADD CONSTRAINT "CultureEvent_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CultureEvent" ADD CONSTRAINT "CultureEvent_branchId_organizationId_fkey" FOREIGN KEY ("branchId", "organizationId") REFERENCES "Branch"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "CultureShow" ADD CONSTRAINT "CultureShow_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CultureShow" ADD CONSTRAINT "CultureShow_branchId_organizationId_fkey" FOREIGN KEY ("branchId", "organizationId") REFERENCES "Branch"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "CultureShow" ADD CONSTRAINT "CultureShow_eventId_organizationId_fkey" FOREIGN KEY ("eventId", "organizationId") REFERENCES "CultureEvent"("id", "organizationId") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "CultureShow" ADD CONSTRAINT "CultureShow_venueId_organizationId_fkey" FOREIGN KEY ("venueId", "organizationId") REFERENCES "CultureVenue"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "CultureHoliday" ADD CONSTRAINT "CultureHoliday_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CultureHoliday" ADD CONSTRAINT "CultureHoliday_branchId_organizationId_fkey" FOREIGN KEY ("branchId", "organizationId") REFERENCES "Branch"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "CultureSettings" ADD CONSTRAINT "CultureSettings_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- The shapes the code relies on (the validation of the content is in packages/shared).
ALTER TABLE "Screen" DROP CONSTRAINT "Screen_template_check";
ALTER TABLE "Screen" ADD CONSTRAINT "Screen_template_check" CHECK ("template" IN ('medical', 'education', 'sport', 'culture'));
-- A hall binding only makes sense on a culture screen.
ALTER TABLE "Screen" ADD CONSTRAINT "Screen_cultureVenueId_check" CHECK ("cultureVenueId" IS NULL OR "template" = 'culture');
ALTER TABLE "CultureVenue" ADD CONSTRAINT "CultureVenue_capacity_check" CHECK ("capacity" IS NULL OR "capacity" BETWEEN 1 AND 100000);
ALTER TABLE "CultureEvent" ADD CONSTRAINT "CultureEvent_duration_check" CHECK ("durationMin" IS NULL OR "durationMin" BETWEEN 1 AND 1440);
ALTER TABLE "CultureShow" ADD CONSTRAINT "CultureShow_status_check" CHECK ("status" IN ('scheduled', 'sold_out', 'cancelled', 'moved', 'free_entry'));
ALTER TABLE "CultureShow" ADD CONSTRAINT "CultureShow_time_check"
  CHECK ("startTime" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "endTime" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "startTime" < "endTime");
ALTER TABLE "CultureShow" ADD CONSTRAINT "CultureShow_extra_check" CHECK (jsonb_typeof("extra") = 'object');
ALTER TABLE "CultureVenue" ADD CONSTRAINT "CultureVenue_translations_check" CHECK (jsonb_typeof("translations") = 'object');
ALTER TABLE "CultureEvent" ADD CONSTRAINT "CultureEvent_translations_check" CHECK (jsonb_typeof("translations") = 'object');
ALTER TABLE "CultureShow" ADD CONSTRAINT "CultureShow_translations_check" CHECK (jsonb_typeof("translations") = 'object');
ALTER TABLE "CultureHoliday" ADD CONSTRAINT "CultureHoliday_translations_check" CHECK (jsonb_typeof("translations") = 'object');
ALTER TABLE "CultureHoliday" ADD CONSTRAINT "CultureHoliday_range_check"
  CHECK ("dateFrom" <= "dateTo" AND "dateTo" - "dateFrom" < 400);
ALTER TABLE "CultureShow" ADD CONSTRAINT "CultureShow_date_check" CHECK ("date" BETWEEN DATE '1900-01-01' AND DATE '2100-12-31');
ALTER TABLE "CultureHoliday" ADD CONSTRAINT "CultureHoliday_dates_check" CHECK ("dateFrom" >= DATE '1900-01-01' AND "dateTo" <= DATE '2100-12-31');
ALTER TABLE "CultureSettings" ADD CONSTRAINT "CultureSettings_horizon_check" CHECK ("horizonDays" BETWEEN 1 AND 7);
-- The branch of a show must follow its event and hall; that needs a join, so the code keeps it (ADR 0053).

-- The catalogue row exists since the data model migration; this keeps a fresh database right too.
INSERT INTO "Product" ("code", "name", "status", "updatedAt")
VALUES ('culture', 'Культура', 'draft', CURRENT_TIMESTAMP)
ON CONFLICT ("code") DO NOTHING;
