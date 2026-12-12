import { z } from 'zod';
import type { ReportStatus } from '@prisma/client';
import { ApiError } from '../lib/errors.js';

// Reason stored on PENDING/VERIFIED claims that are auto-rejected when an admin removes the post.
export const REMOVAL_CLAIM_REASON = 'Post removed by admin';

// Reason stored on claims of a FOUND report closed because it matched a LOST report.
export const MATCH_CLOSED_CLAIM_REASON = 'Item returned to its owner (matched lost report)';

export const resolveLostSchema = z.object({
  note: z.string().trim().max(1000, 'Note cannot exceed 1000 characters.').optional(),
  matchedReportId: z.string().uuid().optional(),
  closeMatched: z.boolean().optional().default(false)
}).strict().transform(value => ({ ...value, note: value.note || null }));

type ResolvableReport = { id: string; reportType: string; status: ReportStatus };

export function assertLostResolvable(report: ResolvableReport | null) {
  if (!report) throw new ApiError(404, 'Report not found.');
  if (report.reportType !== 'LOST') throw new ApiError(409, 'Only lost reports can be marked as found. Found items are resolved through claims.');
  if (report.status !== 'APPROVED') throw new ApiError(409, 'Only active (approved) lost reports can be marked as found.');
}

export function assertMatchable(lost: ResolvableReport, found: ResolvableReport | null, closeMatched: boolean) {
  if (!found || found.id === lost.id) throw new ApiError(404, 'Matched found report not found.');
  if (found.reportType !== 'FOUND') throw new ApiError(400, 'The matched report must be a found-item report.');
  if (found.status === 'REMOVED') throw new ApiError(409, 'The matched found report was removed.');
  if (closeMatched && found.status !== 'APPROVED') throw new ApiError(409, 'The matched found report is not active, so it cannot be closed. Link it without closing.');
}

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
