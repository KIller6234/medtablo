-- Hand-written constraints (Prisma cannot express CHECKs). Task 4.1.
-- Rows written before 4.1 are normalised first, so the migration also applies to a database
-- with "wrong" language rows. ORDER MATTERS: lower-case the codes first, then fix flags by the
-- final code (otherwise "UK" disabled or "EN" builtin would be handled wrongly).

-- 1. Lower-case a code only where that cannot collide with a row of the same organization.
-- If several rows collide (EN, En, en) exactly one gets the plain code (an existing plain row wins,
-- otherwise builtin/enabled first); the others stay untouched.
UPDATE "Language" l SET "code" = lower(l."code")
FROM (
  SELECT "id",
         row_number() OVER (
           PARTITION BY "organizationId", lower("code")
           ORDER BY "builtin" DESC, "enabled" DESC, "id"
         ) AS rn
  FROM "Language" s
  WHERE s."code" <> lower(s."code")
    AND NOT EXISTS (
      SELECT 1 FROM "Language" o
      WHERE o."organizationId" = s."organizationId" AND o."code" = lower(s."code")
    )
) r
WHERE l."id" = r."id" AND r.rn = 1;

-- 2. Flags, by the final code.
UPDATE "Language" SET "enabled" = true WHERE "code" = 'uk' AND NOT "enabled";
UPDATE "Language" SET "builtin" = false WHERE "builtin" AND "code" NOT IN ('uk', 'en');

-- Ukrainian is the fallback of every missing string and can never be switched off.
ALTER TABLE "Language" ADD CONSTRAINT "Language_uk_enabled_check" CHECK ("code" <> 'uk' OR "enabled");
-- Only uk and en are built in.
ALTER TABLE "Language" ADD CONSTRAINT "Language_builtin_check" CHECK (NOT "builtin" OR "code" IN ('uk', 'en'));
-- A language code is a lower-case ISO 639 tag with optional subtags (pt-BR, zh-Hant-TW), at most
-- 35 characters (the same cap as the player schema).
-- NOT VALID: a legacy code that cannot be normalised automatically (garbage, case-collision, too
-- long) does not block the migration; the rule still applies to every new or changed row.
-- Later, once such rows are fixed by hand: ALTER TABLE "Language" VALIDATE CONSTRAINT "Language_code_check";
ALTER TABLE "Language" ADD CONSTRAINT "Language_code_check"
  CHECK ("code" ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$' AND length("code") <= 35) NOT VALID;
