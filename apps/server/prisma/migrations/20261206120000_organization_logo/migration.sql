-- Board logo (task A.1, ADR 0016): the sanitised image, one row per organization.
CREATE TABLE "OrganizationLogo" (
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

    CONSTRAINT "OrganizationLogo_pkey" PRIMARY KEY ("organizationId"),
    CONSTRAINT "OrganizationLogo_mime_check" CHECK ("mime" IN ('image/png', 'image/jpeg', 'image/webp')),
    CONSTRAINT "OrganizationLogo_size_check" CHECK ("bytes" > 0 AND "bytes" <= 524288 AND "bytes" = octet_length("data") AND "width" BETWEEN 1 AND 2000 AND "height" BETWEEN 1 AND 2000),
    CONSTRAINT "OrganizationLogo_sha256_check" CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "OrganizationLogo_token_check" CHECK ("token" ~ '^[0-9a-f]{32}$')
);

CREATE UNIQUE INDEX "OrganizationLogo_token_key" ON "OrganizationLogo"("token");

ALTER TABLE "OrganizationLogo" ADD CONSTRAINT "OrganizationLogo_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
