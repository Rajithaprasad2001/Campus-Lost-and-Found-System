import { z } from 'zod';
import type { ReportStatus } from '@prisma/client';
import { ApiError } from '../lib/errors.js';

// Reason stored on PENDING/VERIFIED claims that are auto-rejected when an admin removes the post.
export const REMOVAL_CLAIM_REASON = 'Post removed by admin';

export const removeReportSchema = z.object({
  reason: z.string().trim().max(500, 'Removal reason cannot exceed 500 characters.').optional()
}).strict().transform(({ reason }) => ({ reason: reason || null }));

export function assertRemovable(report: { status: ReportStatus } | null, hasApprovedClaim: boolean) {
  if (!report) throw new ApiError(404, 'Report not found.');
  if (report.status === 'REMOVED') throw new ApiError(409, 'This post has already been removed.');
  // A completed hand-over is part of the custody record and must stay visible to the winner.
  if (hasApprovedClaim) throw new ApiError(409, 'This item already has an approved claim and cannot be removed.');
}

export function assertRestorable(report: { status: ReportStatus; statusBeforeRemoval: ReportStatus | null } | null): ReportStatus {
  if (!report) throw new ApiError(404, 'Report not found.');
  if (report.status !== 'REMOVED') throw new ApiError(409, 'Only removed posts can be restored.');
  return report.statusBeforeRemoval ?? 'PENDING_REVIEW';
}
