-- СФ-1, СА-9 (ADR 0049): field schemas of the products and own fields of a clinic.
-- Additive: three new tables, one new foreign key from a new table to "Product". No existing table or row
-- is changed, the old application ignores them (a rollback of the application is safe; to undo the
-- migration drop the three tables).

-- CreateTable
CREATE TABLE "FieldSchema" (
    "id" TEXT NOT NULL,
    "productCode" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "doc" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FieldSchema_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FieldSchemaRevision" (
    "id" TEXT NOT NULL,
    "schemaId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "doc" JSONB NOT NULL,
    "reason" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FieldSchemaRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomField" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "productCode" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "definition" JSONB NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomField_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FieldSchema_productCode_code_key" ON "FieldSchema"("productCode", "code");

-- CreateIndex
CREATE UNIQUE INDEX "FieldSchemaRevision_schemaId_version_key" ON "FieldSchemaRevision"("schemaId", "version");

-- CreateIndex
CREATE INDEX "CustomField_organizationId_productCode_idx" ON "CustomField"("organizationId", "productCode");

-- CreateIndex
CREATE UNIQUE INDEX "CustomField_organizationId_productCode_key_key" ON "CustomField"("organizationId", "productCode", "key");

-- AddForeignKey
ALTER TABLE "FieldSchema" ADD CONSTRAINT "FieldSchema_productCode_fkey" FOREIGN KEY ("productCode") REFERENCES "Product"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FieldSchemaRevision" ADD CONSTRAINT "FieldSchemaRevision_schemaId_fkey" FOREIGN KEY ("schemaId") REFERENCES "FieldSchema"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomField" ADD CONSTRAINT "CustomField_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The shapes the code relies on; the validation of the document itself is in packages/shared.
ALTER TABLE "FieldSchema" ADD CONSTRAINT "FieldSchema_code_check"
  CHECK ("code" ~ '^[a-z][a-z0-9_-]{0,31}$');
ALTER TABLE "FieldSchema" ADD CONSTRAINT "FieldSchema_version_check" CHECK ("version" >= 1);
ALTER TABLE "FieldSchema" ADD CONSTRAINT "FieldSchema_doc_check"
  CHECK (jsonb_typeof("doc") = 'object' AND jsonb_typeof("doc"->'fields') = 'array'
         AND jsonb_array_length("doc"->'fields') <= 40);
ALTER TABLE "FieldSchemaRevision" ADD CONSTRAINT "FieldSchemaRevision_version_check" CHECK ("version" >= 1);
ALTER TABLE "FieldSchemaRevision" ADD CONSTRAINT "FieldSchemaRevision_reason_check"
  CHECK (char_length("reason") BETWEEN 1 AND 500);
ALTER TABLE "CustomField" ADD CONSTRAINT "CustomField_key_check"
  CHECK ("key" ~ '^x_[a-z0-9_]{1,30}$');
ALTER TABLE "CustomField" ADD CONSTRAINT "CustomField_productCode_check"
  CHECK ("productCode" ~ '^[A-Za-z0-9_-]{1,32}$');
ALTER TABLE "CustomField" ADD CONSTRAINT "CustomField_definition_check"
  CHECK (jsonb_typeof("definition") = 'object' AND "definition"->>'key' = "key");
