-- Requirement 1: soft-hide claimed found items and keep a full claim decision trail.
-- Item availability reuses "Report"."status": APPROVED = available, CLOSED = claimed.
-- This migration is additive. It never deletes reports or claims.

ALTER TABLE "Report"
  ADD COLUMN IF NOT EXISTS "claimedById" TEXT,
  ADD COLUMN IF NOT EXISTS "claimedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "approvedClaimId" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "Report_approvedClaimId_key" ON "Report"("approvedClaimId");

ALTER TABLE "Report" ADD CONSTRAINT "Report_claimedById_fkey"
  FOREIGN KEY ("claimedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Report" ADD CONSTRAINT "Report_approvedClaimId_fkey"
  FOREIGN KEY ("approvedClaimId") REFERENCES "Claim"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Claim"
  ADD COLUMN IF NOT EXISTS "decidedById" TEXT,
  ADD COLUMN IF NOT EXISTS "decidedAt" TIMESTAMP(3);

ALTER TABLE "Claim" ADD CONSTRAINT "Claim_decidedById_fkey"
  FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill 1: reports that already have an approved claim are "claimed".
UPDATE "Report" r
SET "status" = 'CLOSED',
    "claimedById" = c."claimantId",
    "claimedAt" = COALESCE(c."approvedAt", c."updatedAt"),
    "approvedClaimId" = c."id"
FROM "Claim" c
WHERE c."reportId" = r."id"
  AND c."status" = 'APPROVED'
  AND r."status" IN ('APPROVED', 'CLOSED')
  AND r."approvedClaimId" IS NULL;

-- Backfill 2: who approved / rejected each claim, taken from the audit trail.
UPDATE "Claim" c
SET "decidedById" = a."actorId",
    "decidedAt" = a."occurredAt"
FROM (
  SELECT DISTINCT ON ("entityId") "entityId", "actorId", "occurredAt"
  FROM "AuditEvent"
  WHERE "entityType" = 'CLAIM' AND "action" IN ('CLAIM_APPROVED', 'CLAIM_REJECTED')
  ORDER BY "entityId", "occurredAt" DESC
) a
WHERE a."entityId" = c."id"
  AND c."status" IN ('APPROVED', 'REJECTED')
  AND c."decidedById" IS NULL;

-- Backfill 3: competing claims that were auto-rejected by an approval inherit
-- the approving administrator as their decider.
UPDATE "Claim" c
SET "decidedById" = w."decidedById",
    "decidedAt" = w."decidedAt"
FROM "Claim" w
WHERE w."reportId" = c."reportId"
  AND w."status" = 'APPROVED'
  AND w."decidedById" IS NOT NULL
  AND c."id" <> w."id"
  AND c."status" = 'REJECTED'
  AND c."decidedById" IS NULL;
