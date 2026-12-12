-- Admin soft delete metadata. Additive only: no rows are deleted or changed.
ALTER TABLE "Report"
  ADD COLUMN IF NOT EXISTS "statusBeforeRemoval" "ReportStatus",
  ADD COLUMN IF NOT EXISTS "removedById" TEXT,
  ADD COLUMN IF NOT EXISTS "removedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "removalReason" TEXT;

ALTER TABLE "Report" ADD CONSTRAINT "Report_removedById_fkey"
  FOREIGN KEY ("removedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
