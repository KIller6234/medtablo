-- Additive: a new platform-only table, no existing table is touched (ADR 0025).
CREATE TABLE "ApkRelease" (
  "id" TEXT NOT NULL,
  "versionName" TEXT NOT NULL,
  "versionCode" INTEGER NOT NULL,
  "sha256" TEXT NOT NULL,
  "sizeBytes" INTEGER NOT NULL,
  "fileKey" TEXT NOT NULL,
  "mandatory" BOOLEAN NOT NULL DEFAULT false,
  "rolloutPercent" INTEGER NOT NULL DEFAULT 100,
  "notes" TEXT NOT NULL DEFAULT '',
  "publishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdById" TEXT,
  "revokedAt" TIMESTAMP(3),
  "revokedById" TEXT,
  CONSTRAINT "ApkRelease_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ApkRelease_sha256_check" CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "ApkRelease_fileKey_check" CHECK ("fileKey" ~ '^[A-Za-z0-9_-]{1,64}\.apk$'),
  CONSTRAINT "ApkRelease_versionCode_check" CHECK ("versionCode" > 0),
  CONSTRAINT "ApkRelease_sizeBytes_check" CHECK ("sizeBytes" > 0),
  CONSTRAINT "ApkRelease_rolloutPercent_check" CHECK ("rolloutPercent" BETWEEN 0 AND 100)
);
CREATE UNIQUE INDEX "ApkRelease_versionCode_key" ON "ApkRelease"("versionCode");
CREATE UNIQUE INDEX "ApkRelease_fileKey_key" ON "ApkRelease"("fileKey");
CREATE INDEX "ApkRelease_revokedAt_versionCode_idx" ON "ApkRelease"("revokedAt", "versionCode");
