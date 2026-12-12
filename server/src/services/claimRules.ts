import { z } from 'zod';
import { ApiError, itemAlreadyClaimedError } from '../lib/errors.js';

// Reason stored on competing claims that are auto-rejected when one claim is approved.
export const AUTO_REJECT_REASON = 'Item already claimed by another user.';

// Claim evidence is private and must never be copied into public report data.
export const createClaimSchema = z.object({
  reportId: z.string().uuid(),
  ownershipEvidence: z.string().trim()
    .min(20, 'Provide at least 20 characters of identifying evidence.')
    .max(1000, 'Ownership evidence cannot exceed 1000 characters.')
}).strict();

export const verifyClaimSchema = z.object({
  verificationNote: z.string().trim()
    .min(10, 'Explain what you checked before verifying this claim.')
    .max(1000)
}).strict();

export const DEFAULT_REJECTION_REASON = 'No reason provided';
// Requirement 3: the rejection reason is optional; empty means the default text.
export const rejectClaimSchema = z.object({
  reason: z.string().trim().max(500, 'Rejection reason cannot exceed 500 characters.').optional()
}).strict().transform(({ reason }) => ({ reason: reason || DEFAULT_REJECTION_REASON }));

export type ClaimableReport = {
  reportType: string;
  status: string;
  reporterId: string;
};

export function assertClaimable(report: ClaimableReport | null, claimantId: string) {
  // A FOUND item that was already claimed (CLOSED) gets an explicit 409.
  if (report && report.reportType === 'FOUND' && report.status === 'CLOSED') throw itemAlreadyClaimedError();
  // Conceal unapproved / unavailable reports and only permit found items.
  if (!report || report.status !== 'APPROVED' || report.reportType !== 'FOUND') {
    throw new ApiError(404, 'Approved found report not available for claiming.');
  }
  if (report.reporterId === claimantId) {
    throw new ApiError(403, 'You cannot claim an item you reported.');
  }
}

export function assertNoActiveClaim(alreadyActive: boolean) {
  if (alreadyActive) {
    throw new ApiError(409, 'You already have an active claim for this item.');
  }
}

export function assertClaimCanBeVerified(status: string) {
  if (status !== 'PENDING') {
    throw new ApiError(409, 'Only pending claims can be verified.');
  }
}

export function assertClaimCanBeApproved(status: string) {
  if (status !== 'VERIFIED') {
    throw new ApiError(409, 'Only verified claims can be approved.');
  }
}

export function assertClaimCanBeRejected(status: string) {
  if (!['PENDING', 'VERIFIED'].includes(status)) {
    throw new ApiError(409, 'Only pending or verified claims can be rejected.');
  }
}
