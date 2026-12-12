-- Resolving LOST reports (mark as found / returned) and optionally the matched
-- FOUND report. Reuses status CLOSED, like claimed FOUND items. Additive only.
ALTER TABLE "Report"
  ADD COLUMN IF NOT EXISTS "resolvedById" TEXT,
  ADD COLUMN IF NOT EXISTS "resolvedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "resolutionNote" TEXT,
  ADD COLUMN IF NOT EXISTS "matchedReportId" TEXT;

ALTER TABLE "Report" ADD CONSTRAINT "Report_resolvedById_fkey"
  FOREIGN KEY ("resolvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Report" ADD CONSTRAINT "Report_matchedReportId_fkey"
  FOREIGN KEY ("matchedReportId") REFERENCES "Report"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill: the app never closed LOST reports before this change, but if any
-- exist, give them a resolution timestamp so they appear correctly as resolved.
UPDATE "Report"
SET "resolvedAt" = "updatedAt"
WHERE "reportType" = 'LOST' AND "status" = 'CLOSED' AND "resolvedAt" IS NULL;
