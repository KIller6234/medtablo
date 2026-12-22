-- P2.14 (ADR 0045): full branding of the board: a background colour or picture and a footer text.
-- Additive: four nullable/defaulted columns on "Organization" and one new client table; no existing
-- row is rewritten beyond the column defaults. Old code ignores the new columns and the table (a
-- rollback of the application is safe); no value = the board looks as before.
ALTER TABLE "Organization"
  ADD COLUMN "boardBgColor" TEXT,
  ADD COLUMN "boardBgDim" INTEGER NOT NULL DEFAULT 85,
  ADD COLUMN "footerUk" TEXT,
  ADD COLUMN "footerEn" TEXT;
ALTER TABLE "Organization"
  ADD CONSTRAINT "Organization_boardBgColor_check" CHECK ("boardBgColor" ~ '^#[0-9a-f]{6}$'),
  ADD CONSTRAINT "Organization_boardBgDim_check" CHECK ("boardBgDim" BETWEEN 77 AND 95),
  ADD CONSTRAINT "Organization_footerUk_check" CHECK (char_length("footerUk") BETWEEN 1 AND 120),
  ADD CONSTRAINT "Organization_footerEn_check" CHECK (char_length("footerEn") BETWEEN 1 AND 120);

CREATE TABLE "OrganizationBackground" (
  "organizationId" TEXT NOT NULL,
  "mime" TEXT NOT NULL,
  "data" BYTEA NOT NULL,
  "width" INTEGER NOT NULL,
  "height" INTEGER NOT NULL,
  "bytes" INTEGER NOT NULL,
  "sha256" TEXT NOT NULL,
  "token" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "OrganizationBackground_pkey" PRIMARY KEY ("organizationId"),
  CONSTRAINT "OrganizationBackground_mime_check" CHECK ("mime" IN ('image/png', 'image/jpeg', 'image/webp')),
  CONSTRAINT "OrganizationBackground_size_check" CHECK ("bytes" > 0 AND "bytes" <= 524288 AND "bytes" = octet_length("data") AND "width" BETWEEN 1 AND 1920 AND "height" BETWEEN 1 AND 1920),
  CONSTRAINT "OrganizationBackground_sha256_check" CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "OrganizationBackground_token_check" CHECK ("token" ~ '^[0-9a-f]{32}$')
);
CREATE UNIQUE INDEX "OrganizationBackground_token_key" ON "OrganizationBackground"("token");
ALTER TABLE "OrganizationBackground" ADD CONSTRAINT "OrganizationBackground_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
