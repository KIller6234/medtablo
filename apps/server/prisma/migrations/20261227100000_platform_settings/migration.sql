-- СА-12 (ADR 0048): the settings of the platform. Additive: one new table, nothing else changes.

-- CreateTable
CREATE TABLE "PlatformSetting" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "secret" BOOLEAN NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlatformSetting_pkey" PRIMARY KEY ("key")
);

-- The key is a dotted name of the registry (packages/shared platform-settings.ts); the list itself
-- lives in code, so the database only refuses a malformed one.
ALTER TABLE "PlatformSetting" ADD CONSTRAINT "PlatformSetting_key_check"
  CHECK ("key" ~ '^[a-z]+\.[A-Za-z]+$' AND char_length("key") <= 40);
-- A secret is only ever the sealed form; an open setting is a short non-empty text. Code that forgets
-- to encrypt is stopped here.
ALTER TABLE "PlatformSetting" ADD CONSTRAINT "PlatformSetting_value_check"
  CHECK (
    ("secret" AND "value" ~ '^s1\.[0-9a-f]{8}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22,}$' AND char_length("value") <= 4096)
    OR (NOT "secret" AND char_length("value") BETWEEN 1 AND 1024)
  );
