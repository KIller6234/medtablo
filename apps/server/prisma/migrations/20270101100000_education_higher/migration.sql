-- Product `education`, the university mode (ADR 0056). Additive: one column each in three tables, all with a default
-- that keeps every existing row exactly as it was (a school, a pair of one bell, a screen of one group or branch).
-- The number 14 below is `EDU_LIMITS.bells` (packages/shared/src/products/education/limits.ts): raise both together.
-- The name keeps the date after `20261231120000_transport_departures`: migrations run in the order of their names,
-- and this one needs the Screen columns that the sector migrations before it made.
-- Rollback (nothing else refers to them):
--   ALTER TABLE "Screen" DROP CONSTRAINT "Screen_eduAllBranches_check", DROP COLUMN "eduAllBranches";
--   ALTER TABLE "EduLesson" DROP CONSTRAINT "EduLesson_span_check", DROP COLUMN "span";
--   ALTER TABLE "EduSettings" DROP CONSTRAINT "EduSettings_mode_check", DROP COLUMN "mode";

-- AlterTable
ALTER TABLE "EduSettings" ADD COLUMN "mode" TEXT NOT NULL DEFAULT 'school';
ALTER TABLE "EduLesson" ADD COLUMN "span" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "Screen" ADD COLUMN "eduAllBranches" BOOLEAN NOT NULL DEFAULT false;

-- The shapes the code relies on (the validation of the content is in packages/shared).
ALTER TABLE "EduSettings" ADD CONSTRAINT "EduSettings_mode_check" CHECK ("mode" IN ('school', 'higher'));
-- A pair takes 1..4 bells and never runs past the last bell (14).
ALTER TABLE "EduLesson" ADD CONSTRAINT "EduLesson_span_check"
  CHECK ("span" BETWEEN 1 AND 4 AND "lessonNumber" + "span" - 1 <= 14);
-- "All corpuses" only makes sense on an education screen that is bound to no group.
ALTER TABLE "Screen" ADD CONSTRAINT "Screen_eduAllBranches_check"
  CHECK (NOT "eduAllBranches" OR ("template" = 'education' AND "eduGroupId" IS NULL));
