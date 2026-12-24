-- Product `transport` (ADR 0054): departures of a station or a stop. Additive: six new tables (TransportStop,
-- TransportRoute, TransportDeparture, TransportChange, TransportHoliday, TransportSettings), ONE new column of
-- "Screen" ("transportStopId"), the CHECK of "Screen"."template" widened to 'transport', one row of "Product" (it
-- exists since the data model migration; the insert is a no-op there).
--
-- Rollback (data of the operator is lost; first `UPDATE "Screen" SET "template" = 'medical' WHERE "template" = 'transport'`):
--   (the "Product" row of `transport` is not removed: it exists since the data model migration and accesses may point at it)
--   ALTER TABLE "Screen" DROP CONSTRAINT "Screen_transportStopId_check";
--   ALTER TABLE "Screen" DROP CONSTRAINT "Screen_template_check";
--   ALTER TABLE "Screen" ADD CONSTRAINT "Screen_template_check" CHECK ("template" IN ('medical', 'education', 'sport', 'culture'));
--   ALTER TABLE "Screen" DROP COLUMN "transportStopId";
--   DROP TABLE "TransportChange", "TransportDeparture", "TransportHoliday", "TransportSettings", "TransportRoute", "TransportStop";

-- AlterTable
ALTER TABLE "Screen" ADD COLUMN     "transportStopId" TEXT;

-- CreateTable
CREATE TABLE "TransportStop" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "name" TEXT NOT NULL,
    "platforms" INTEGER,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "translations" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "TransportStop_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TransportRoute" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "name" TEXT NOT NULL,
    "carrier" TEXT NOT NULL DEFAULT '',
    "kind" TEXT NOT NULL DEFAULT 'bus',
    "destination" TEXT NOT NULL DEFAULT '',
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "translations" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "TransportRoute_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TransportDeparture" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "routeId" TEXT NOT NULL,
    "stopId" TEXT NOT NULL,
    "platform" TEXT NOT NULL DEFAULT '',
    "days" INTEGER NOT NULL DEFAULT 0,
    "date" DATE,
    "time" TEXT NOT NULL,
    "arrive" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'scheduled',
    "delayMin" INTEGER,
    "note" TEXT NOT NULL DEFAULT '',
    "translations" JSONB NOT NULL DEFAULT '{}',
    "extra" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "TransportDeparture_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TransportChange" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "departureId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'scheduled',
    "delayMin" INTEGER,
    "platform" TEXT NOT NULL DEFAULT '',
    "time" TEXT NOT NULL DEFAULT '',
    "note" TEXT NOT NULL DEFAULT '',
    "translations" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "TransportChange_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TransportHoliday" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "dateFrom" DATE NOT NULL,
    "dateTo" DATE NOT NULL,
    "title" TEXT NOT NULL,
    "translations" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "TransportHoliday_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TransportSettings" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "pageSize" INTEGER NOT NULL DEFAULT 10,
    "soonMin" INTEGER NOT NULL DEFAULT 10,
    "horizonHours" INTEGER NOT NULL DEFAULT 6,
    "groupBy" TEXT NOT NULL DEFAULT 'time',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "TransportSettings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TransportStop_organizationId_branchId_idx" ON "TransportStop"("organizationId", "branchId");

-- CreateIndex
CREATE UNIQUE INDEX "TransportStop_id_organizationId_key" ON "TransportStop"("id", "organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "TransportStop_organizationId_name_key" ON "TransportStop"("organizationId", "name");

-- CreateIndex
CREATE INDEX "TransportRoute_organizationId_branchId_idx" ON "TransportRoute"("organizationId", "branchId");

-- CreateIndex
CREATE UNIQUE INDEX "TransportRoute_id_organizationId_key" ON "TransportRoute"("id", "organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "TransportRoute_organizationId_name_key" ON "TransportRoute"("organizationId", "name");

-- CreateIndex
CREATE INDEX "TransportDeparture_organizationId_routeId_idx" ON "TransportDeparture"("organizationId", "routeId");

-- CreateIndex
CREATE INDEX "TransportDeparture_organizationId_stopId_idx" ON "TransportDeparture"("organizationId", "stopId");

-- CreateIndex
CREATE INDEX "TransportDeparture_organizationId_date_idx" ON "TransportDeparture"("organizationId", "date");

-- CreateIndex
CREATE INDEX "TransportDeparture_organizationId_branchId_idx" ON "TransportDeparture"("organizationId", "branchId");

-- CreateIndex
CREATE UNIQUE INDEX "TransportDeparture_id_organizationId_key" ON "TransportDeparture"("id", "organizationId");

-- CreateIndex
CREATE INDEX "TransportChange_organizationId_date_idx" ON "TransportChange"("organizationId", "date");

-- CreateIndex
CREATE INDEX "TransportChange_organizationId_branchId_idx" ON "TransportChange"("organizationId", "branchId");

-- CreateIndex
CREATE UNIQUE INDEX "TransportChange_departureId_date_key" ON "TransportChange"("departureId", "date");

-- CreateIndex
CREATE INDEX "TransportHoliday_organizationId_dateTo_idx" ON "TransportHoliday"("organizationId", "dateTo");

-- CreateIndex
CREATE INDEX "TransportHoliday_organizationId_branchId_idx" ON "TransportHoliday"("organizationId", "branchId");

-- CreateIndex
CREATE UNIQUE INDEX "TransportSettings_organizationId_key" ON "TransportSettings"("organizationId");

-- CreateIndex
CREATE INDEX "Screen_transportStopId_idx" ON "Screen"("transportStopId");

-- AddForeignKey
ALTER TABLE "Screen" ADD CONSTRAINT "Screen_transportStopId_organizationId_fkey" FOREIGN KEY ("transportStopId", "organizationId") REFERENCES "TransportStop"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "TransportStop" ADD CONSTRAINT "TransportStop_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransportStop" ADD CONSTRAINT "TransportStop_branchId_organizationId_fkey" FOREIGN KEY ("branchId", "organizationId") REFERENCES "Branch"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "TransportRoute" ADD CONSTRAINT "TransportRoute_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransportRoute" ADD CONSTRAINT "TransportRoute_branchId_organizationId_fkey" FOREIGN KEY ("branchId", "organizationId") REFERENCES "Branch"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "TransportDeparture" ADD CONSTRAINT "TransportDeparture_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransportDeparture" ADD CONSTRAINT "TransportDeparture_branchId_organizationId_fkey" FOREIGN KEY ("branchId", "organizationId") REFERENCES "Branch"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "TransportChange" ADD CONSTRAINT "TransportChange_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransportChange" ADD CONSTRAINT "TransportChange_branchId_organizationId_fkey" FOREIGN KEY ("branchId", "organizationId") REFERENCES "Branch"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "TransportHoliday" ADD CONSTRAINT "TransportHoliday_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransportHoliday" ADD CONSTRAINT "TransportHoliday_branchId_organizationId_fkey" FOREIGN KEY ("branchId", "organizationId") REFERENCES "Branch"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "TransportDeparture" ADD CONSTRAINT "TransportDeparture_routeId_organizationId_fkey" FOREIGN KEY ("routeId", "organizationId") REFERENCES "TransportRoute"("id", "organizationId") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "TransportDeparture" ADD CONSTRAINT "TransportDeparture_stopId_organizationId_fkey" FOREIGN KEY ("stopId", "organizationId") REFERENCES "TransportStop"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "TransportChange" ADD CONSTRAINT "TransportChange_departureId_organizationId_fkey" FOREIGN KEY ("departureId", "organizationId") REFERENCES "TransportDeparture"("id", "organizationId") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "TransportSettings" ADD CONSTRAINT "TransportSettings_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- The shapes the code relies on (the validation of the content is in packages/shared).
ALTER TABLE "Screen" DROP CONSTRAINT "Screen_template_check";
ALTER TABLE "Screen" ADD CONSTRAINT "Screen_template_check" CHECK ("template" IN ('medical', 'education', 'sport', 'culture', 'transport'));
-- A stop binding only makes sense on a transport screen.
ALTER TABLE "Screen" ADD CONSTRAINT "Screen_transportStopId_check" CHECK ("transportStopId" IS NULL OR "template" = 'transport');
ALTER TABLE "TransportStop" ADD CONSTRAINT "TransportStop_platforms_check" CHECK ("platforms" IS NULL OR "platforms" BETWEEN 1 AND 99);
ALTER TABLE "TransportRoute" ADD CONSTRAINT "TransportRoute_kind_check" CHECK ("kind" IN ('bus', 'train', 'tram', 'metro', 'other'));
ALTER TABLE "TransportDeparture" ADD CONSTRAINT "TransportDeparture_status_check"
  CHECK ("status" IN ('scheduled', 'boarding', 'departed', 'delayed', 'cancelled', 'arrived'));
ALTER TABLE "TransportDeparture" ADD CONSTRAINT "TransportDeparture_time_check"
  CHECK ("time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND ("arrive" = '' OR "arrive" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'));
-- Weekdays or one date, never both and never none.
ALTER TABLE "TransportDeparture" ADD CONSTRAINT "TransportDeparture_days_check"
  CHECK ("days" BETWEEN 0 AND 127 AND (("days" = 0) = ("date" IS NOT NULL)));
ALTER TABLE "TransportDeparture" ADD CONSTRAINT "TransportDeparture_date_check"
  CHECK ("date" IS NULL OR "date" BETWEEN DATE '1900-01-01' AND DATE '2100-12-31');
-- A delay is set exactly when the status is `delayed`.
ALTER TABLE "TransportDeparture" ADD CONSTRAINT "TransportDeparture_delay_check"
  CHECK (("status" = 'delayed') = ("delayMin" IS NOT NULL) AND ("delayMin" IS NULL OR "delayMin" BETWEEN 1 AND 1440));
ALTER TABLE "TransportDeparture" ADD CONSTRAINT "TransportDeparture_extra_check" CHECK (jsonb_typeof("extra") = 'object');
ALTER TABLE "TransportChange" ADD CONSTRAINT "TransportChange_status_check"
  CHECK ("status" IN ('scheduled', 'boarding', 'departed', 'delayed', 'cancelled', 'arrived'));
ALTER TABLE "TransportChange" ADD CONSTRAINT "TransportChange_time_check"
  CHECK ("time" = '' OR "time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
ALTER TABLE "TransportChange" ADD CONSTRAINT "TransportChange_delay_check"
  CHECK (("status" = 'delayed') = ("delayMin" IS NOT NULL) AND ("delayMin" IS NULL OR "delayMin" BETWEEN 1 AND 1440));
-- A change must change something.
ALTER TABLE "TransportChange" ADD CONSTRAINT "TransportChange_something_check"
  CHECK ("status" <> 'scheduled' OR "platform" <> '' OR "time" <> '' OR "note" <> '');
ALTER TABLE "TransportChange" ADD CONSTRAINT "TransportChange_date_check" CHECK ("date" BETWEEN DATE '1900-01-01' AND DATE '2100-12-31');
ALTER TABLE "TransportStop" ADD CONSTRAINT "TransportStop_translations_check" CHECK (jsonb_typeof("translations") = 'object');
ALTER TABLE "TransportRoute" ADD CONSTRAINT "TransportRoute_translations_check" CHECK (jsonb_typeof("translations") = 'object');
ALTER TABLE "TransportDeparture" ADD CONSTRAINT "TransportDeparture_translations_check" CHECK (jsonb_typeof("translations") = 'object');
ALTER TABLE "TransportChange" ADD CONSTRAINT "TransportChange_translations_check" CHECK (jsonb_typeof("translations") = 'object');
ALTER TABLE "TransportHoliday" ADD CONSTRAINT "TransportHoliday_translations_check" CHECK (jsonb_typeof("translations") = 'object');
ALTER TABLE "TransportHoliday" ADD CONSTRAINT "TransportHoliday_range_check"
  CHECK ("dateFrom" <= "dateTo" AND "dateTo" - "dateFrom" < 400);
ALTER TABLE "TransportHoliday" ADD CONSTRAINT "TransportHoliday_dates_check" CHECK ("dateFrom" >= DATE '1900-01-01' AND "dateTo" <= DATE '2100-12-31');
ALTER TABLE "TransportSettings" ADD CONSTRAINT "TransportSettings_page_check" CHECK ("pageSize" BETWEEN 5 AND 30);
ALTER TABLE "TransportSettings" ADD CONSTRAINT "TransportSettings_soon_check" CHECK ("soonMin" BETWEEN 1 AND 60);
ALTER TABLE "TransportSettings" ADD CONSTRAINT "TransportSettings_horizon_check" CHECK ("horizonHours" BETWEEN 1 AND 24);
ALTER TABLE "TransportSettings" ADD CONSTRAINT "TransportSettings_group_check" CHECK ("groupBy" IN ('time', 'platform'));
-- The branch of a departure must follow its route and stop; that needs a join, so the code keeps it (ADR 0054).

-- The catalogue row exists since the data model migration; this keeps a fresh database right too.
INSERT INTO "Product" ("code", "name", "status", "updatedAt")
VALUES ('transport', 'Транспорт', 'draft', CURRENT_TIMESTAMP)
ON CONFLICT ("code") DO NOTHING;
