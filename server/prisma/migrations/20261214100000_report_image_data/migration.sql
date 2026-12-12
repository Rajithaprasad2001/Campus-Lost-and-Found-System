-- Requirement 4: store uploaded image bytes in PostgreSQL because the hosting
-- platform has no persistent disk. Additive; existing rows keep data = NULL and
-- continue to be served from FILE_UPLOAD_DIR.
ALTER TABLE "ReportImage" ADD COLUMN IF NOT EXISTS "data" BYTEA;
