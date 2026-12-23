-- Product `education` (ADR 0051): the timetable of a school or a university. Additive: six new tables,
-- two new columns of "Screen" (a default keeps every existing screen on the medical board), CHECKs.
-- Rollback: drop the six tables, then the two columns of "Screen".

-- AlterTable
ALTER TABLE "Screen" ADD COLUMN     "eduGroupId" TEXT,
ADD COLUMN     "template" TEXT NOT NULL DEFAULT 'medical';

-- CreateTable
CREATE TABLE "EduGroup" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "name" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "translations" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EduGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EduBell" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "number" INTEGER NOT NULL,
    "startTime" TEXT NOT NULL,
    "endTime" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EduBell_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EduLesson" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "groupId" TEXT NOT NULL,
    "weekday" INTEGER NOT NULL,
    "lessonNumber" INTEGER NOT NULL,
    "subject" TEXT NOT NULL,
    "teacher" TEXT NOT NULL DEFAULT '',
    "room" TEXT NOT NULL DEFAULT '',
    "week" TEXT NOT NULL DEFAULT 'all',
    "translations" JSONB NOT NULL DEFAULT '{}',
    "extra" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EduLesson_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EduSubstitution" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "groupId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "lessonNumber" INTEGER NOT NULL,
    "cancelled" BOOLEAN NOT NULL DEFAULT false,
    "subject" TEXT NOT NULL DEFAULT '',
    "teacher" TEXT NOT NULL DEFAULT '',
    "room" TEXT NOT NULL DEFAULT '',
    "note" TEXT NOT NULL DEFAULT '',
    "translations" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EduSubstitution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EduHoliday" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT,
    "dateFrom" DATE NOT NULL,
    "dateTo" DATE NOT NULL,
    "title" TEXT NOT NULL,
    "translations" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EduHoliday_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EduSettings" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "swapParity" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EduSettings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EduGroup_organizationId_branchId_idx" ON "EduGroup"("organizationId", "branchId");

-- CreateIndex
CREATE UNIQUE INDEX "EduGroup_id_organizationId_key" ON "EduGroup"("id", "organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "EduGroup_organizationId_name_key" ON "EduGroup"("organizationId", "name");

-- CreateIndex
CREATE INDEX "EduBell_organizationId_branchId_idx" ON "EduBell"("organizationId", "branchId");

-- CreateIndex
CREATE UNIQUE INDEX "EduBell_organizationId_branchId_number_key" ON "EduBell"("organizationId", "branchId", "number");

-- CreateIndex
CREATE INDEX "EduLesson_organizationId_groupId_idx" ON "EduLesson"("organizationId", "groupId");

-- CreateIndex
CREATE INDEX "EduLesson_organizationId_branchId_idx" ON "EduLesson"("organizationId", "branchId");

-- CreateIndex
CREATE INDEX "EduSubstitution_organizationId_date_idx" ON "EduSubstitution"("organizationId", "date");

-- CreateIndex
CREATE INDEX "EduSubstitution_organizationId_branchId_idx" ON "EduSubstitution"("organizationId", "branchId");

-- CreateIndex
CREATE UNIQUE INDEX "EduSubstitution_groupId_date_lessonNumber_key" ON "EduSubstitution"("groupId", "date", "lessonNumber");

-- CreateIndex
CREATE INDEX "EduHoliday_organizationId_dateTo_idx" ON "EduHoliday"("organizationId", "dateTo");

-- CreateIndex
CREATE INDEX "EduHoliday_organizationId_branchId_idx" ON "EduHoliday"("organizationId", "branchId");

-- CreateIndex
CREATE UNIQUE INDEX "EduSettings_organizationId_key" ON "EduSettings"("organizationId");

-- CreateIndex
CREATE INDEX "Screen_eduGroupId_idx" ON "Screen"("eduGroupId");

-- AddForeignKey
ALTER TABLE "Screen" ADD CONSTRAINT "Screen_eduGroupId_organizationId_fkey" FOREIGN KEY ("eduGroupId", "organizationId") REFERENCES "EduGroup"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "EduGroup" ADD CONSTRAINT "EduGroup_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EduGroup" ADD CONSTRAINT "EduGroup_branchId_organizationId_fkey" FOREIGN KEY ("branchId", "organizationId") REFERENCES "Branch"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "EduBell" ADD CONSTRAINT "EduBell_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EduBell" ADD CONSTRAINT "EduBell_branchId_organizationId_fkey" FOREIGN KEY ("branchId", "organizationId") REFERENCES "Branch"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "EduLesson" ADD CONSTRAINT "EduLesson_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EduLesson" ADD CONSTRAINT "EduLesson_branchId_organizationId_fkey" FOREIGN KEY ("branchId", "organizationId") REFERENCES "Branch"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "EduLesson" ADD CONSTRAINT "EduLesson_groupId_organizationId_fkey" FOREIGN KEY ("groupId", "organizationId") REFERENCES "EduGroup"("id", "organizationId") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "EduSubstitution" ADD CONSTRAINT "EduSubstitution_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EduSubstitution" ADD CONSTRAINT "EduSubstitution_branchId_organizationId_fkey" FOREIGN KEY ("branchId", "organizationId") REFERENCES "Branch"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "EduSubstitution" ADD CONSTRAINT "EduSubstitution_groupId_organizationId_fkey" FOREIGN KEY ("groupId", "organizationId") REFERENCES "EduGroup"("id", "organizationId") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "EduHoliday" ADD CONSTRAINT "EduHoliday_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EduHoliday" ADD CONSTRAINT "EduHoliday_branchId_organizationId_fkey" FOREIGN KEY ("branchId", "organizationId") REFERENCES "Branch"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "EduSettings" ADD CONSTRAINT "EduSettings_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- The shapes the code relies on (the validation of the content is in packages/shared).
ALTER TABLE "Screen" ADD CONSTRAINT "Screen_template_check" CHECK ("template" IN ('medical', 'education'));
-- A group binding only makes sense on an education screen.
ALTER TABLE "Screen" ADD CONSTRAINT "Screen_eduGroupId_check" CHECK ("eduGroupId" IS NULL OR "template" = 'education');
ALTER TABLE "EduBell" ADD CONSTRAINT "EduBell_number_check" CHECK ("number" BETWEEN 1 AND 14);
ALTER TABLE "EduBell" ADD CONSTRAINT "EduBell_time_check"
  CHECK ("startTime" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "endTime" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "startTime" < "endTime");
ALTER TABLE "EduLesson" ADD CONSTRAINT "EduLesson_weekday_check" CHECK ("weekday" BETWEEN 1 AND 7);
ALTER TABLE "EduLesson" ADD CONSTRAINT "EduLesson_number_check" CHECK ("lessonNumber" BETWEEN 1 AND 14);
ALTER TABLE "EduLesson" ADD CONSTRAINT "EduLesson_week_check" CHECK ("week" IN ('all', 'odd', 'even'));
ALTER TABLE "EduLesson" ADD CONSTRAINT "EduLesson_extra_check" CHECK (jsonb_typeof("extra") = 'object');
ALTER TABLE "EduSubstitution" ADD CONSTRAINT "EduSubstitution_number_check" CHECK ("lessonNumber" BETWEEN 1 AND 14);
ALTER TABLE "EduHoliday" ADD CONSTRAINT "EduHoliday_range_check"
  CHECK ("dateFrom" <= "dateTo" AND "dateTo" - "dateFrom" < 400);

-- The catalogue row exists since the data model migration; this keeps a fresh database right too.
INSERT INTO "Product" ("code", "name", "status", "updatedAt")
VALUES ('education', 'Освіта', 'draft', CURRENT_TIMESTAMP)
ON CONFLICT ("code") DO NOTHING;
