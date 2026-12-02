-- Board look (task 3.3): the theme column already exists, add the large-letters switch.
ALTER TABLE "Organization" ADD COLUMN "largeText" BOOLEAN NOT NULL DEFAULT false;
