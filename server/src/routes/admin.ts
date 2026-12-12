import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/db.js';
import { ApiError, itemAlreadyClaimedError, itemRemovedError } from '../lib/errors.js';
import { requireAuth, requireAdmin } from '../middleware/guards.js';
import { assertCanModerate } from '../services/reportRules.js';
import {
  assertClaimCanBeApproved,
  assertClaimCanBeRejected,
  assertClaimCanBeVerified,
  AUTO_REJECT_REASON,
  rejectClaimSchema,
  verifyClaimSchema
} from '../services/claimRules.js';
import { adminItemsWhere, itemStatusFilterSchema, itemTypeFilterSchema, toAvailability, toItemState } from '../services/itemAvailability.js';
import {
  assertLostResolvable,
  assertMatchable,
  assertRemovable,
  assertRestorable,
  MATCH_CLOSED_CLAIM_REASON,
  REMOVAL_CLAIM_REASON,
  removeReportSchema,
  resolveLostSchema
} from '../services/itemModeration.js';

export const adminRouter = Router();

function isPrismaError(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}
adminRouter.use(requireAuth, requireAdmin);

const reportInclude = {
  reporter: { select: { id: true, fullName: true, email: true } },
  category: true,
  location: true,
  privateDetails: true,
  images: { select: { id: true, mimeType: true, sizeBytes: true } }
} as const;

// Existing Sprint 1 report moderation.
adminRouter.get('/reports/pending', async (_req, res, next) => {
  try {
    const reports = await prisma.report.findMany({
      where: { status: 'PENDING_REVIEW' },
      include: reportInclude,
      orderBy: { createdAt: 'asc' }
    });
    res.json({ success: true, data: { reports } });
  } catch (error) { next(error); }
});

adminRouter.get('/reports/:id', async (req, res, next) => {
  try {
    const report = await prisma.report.findUnique({ where: { id: req.params.id }, include: reportInclude });
    if (!report) throw new ApiError(404, 'Report not found.');
    res.json({ success: true, data: { report } });
  } catch (error) { next(error); }
});

async function decideReport(reportId: string, adminId: string, decision: 'APPROVED' | 'REJECTED', reason?: string) {
  return prisma.$transaction(async (tx) => {
    const current = await tx.report.findUnique({ where: { id: reportId } });
    if (!current) throw new ApiError(404, 'Report not found.');
    assertCanModerate(current.status);
    const result = await tx.report.updateMany({
      where: { id: reportId, status: 'PENDING_REVIEW' },
      data: { status: decision, lastReviewReason: decision === 'REJECTED' ? reason ?? 'No reason provided' : null }
    });
    if (!result.count) throw new ApiError(409, 'Report was already reviewed.');
    await tx.moderationReview.create({ data: { reportId, reviewerId: adminId, decision, reason: reason || null } });
    await tx.auditEvent.create({
      data: { actorId: adminId, action: `REPORT_${decision}`, entityType: 'REPORT', entityId: reportId, metadata: { reason: reason || null } }
    });
  });
}

adminRouter.post('/reports/:id/approve', async (req, res, next) => {
  try {
    await decideReport(req.params.id, req.user!.id, 'APPROVED');
    res.json({ success: true, message: 'Report approved. It is now visible in the public repository.' });
  } catch (error) { next(error); }
});

adminRouter.post('/reports/:id/reject', async (req, res, next) => {
  try {
    const { reason } = z.object({ reason: z.string().trim().min(5).max(500) }).parse(req.body);
    await decideReport(req.params.id, req.user!.id, 'REJECTED', reason);
    res.json({ success: true, message: 'Report rejected with reason.' });
  } catch (error) { next(error); }
});

// Admin item list. Claimed, resolved and removed items are soft-hidden from the
// public site but always visible here. status=all|active|resolved|removed maps to
// Report.status APPROVED / CLOSED / REMOVED; type=all|lost|found.
const itemsQuerySchema = z.object({
  status: itemStatusFilterSchema,
  type: itemTypeFilterSchema,
  q: z.string().trim().max(100).optional()
});

const personSelect = { select: { id: true, fullName: true, email: true } } as const;

adminRouter.get('/items', async (req, res, next) => {
  try {
    const { status, type, q } = itemsQuerySchema.parse(req.query);
    const search = q ? { OR: [
      { title: { contains: q, mode: 'insensitive' as const } },
      { publicDescription: { contains: q, mode: 'insensitive' as const } }
    ] } : {};
    const [items, active, resolved, removed] = await Promise.all([
      prisma.report.findMany({
        where: { ...adminItemsWhere(status, type), ...search },
        select: {
          id: true,
          title: true,
          reportType: true,
          status: true,
          eventDate: true,
          createdAt: true,
          claimedAt: true,
          approvedClaimId: true,
          removedAt: true,
          resolvedAt: true,
          category: { select: { id: true, name: true } },
          location: { select: { id: true, name: true } },
          claimedBy: personSelect,
          _count: { select: { claims: true, images: true } }
        },
        orderBy: { createdAt: 'desc' },
        take: 200
      }),
      prisma.report.count({ where: { ...adminItemsWhere('active', type), ...search } }),
      prisma.report.count({ where: { ...adminItemsWhere('resolved', type), ...search } }),
      prisma.report.count({ where: { ...adminItemsWhere('removed', type), ...search } })
    ]);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({
      success: true,
      data: {
        items: items.map(item => ({ ...item, state: toItemState(item.status) })),
        counts: { all: active + resolved + removed, active, resolved, removed }
      }
    });
  } catch (error) { next(error); }
});

// Item detail with its full history: every claim (status, who decided it and
// when), the claim audit trail, and the item's own audit events
// (submitted, approved, removed, restored, ...).
adminRouter.get('/items/:id', async (req, res, next) => {
  try {
    const item = await prisma.report.findFirst({
      where: { id: req.params.id },
      include: {
        ...reportInclude,
        claimedBy: personSelect,
        removedBy: personSelect,
        resolvedBy: personSelect,
        matchedReport: { select: { id: true, title: true, reportType: true, status: true } },
        matchedBy: { select: { id: true, title: true, reportType: true, status: true } },
        claims: {
          select: {
            id: true,
            status: true,
            ownershipEvidence: true,
            rejectionReason: true,
            verificationNote: true,
            verifiedAt: true,
            approvedAt: true,
            decidedAt: true,
            createdAt: true,
            updatedAt: true,
            claimant: personSelect,
            decidedBy: personSelect
          },
          orderBy: { createdAt: 'asc' }
        }
      }
    });
    if (!item) throw new ApiError(404, 'Item not found.');
    const eventSelect = { id: true, action: true, entityType: true, entityId: true, occurredAt: true, metadata: true, actor: { select: { id: true, fullName: true, role: true } } } as const;
    const [auditTrail, itemEvents] = await Promise.all([
      item.claims.length ? prisma.auditEvent.findMany({
        where: { entityType: 'CLAIM', entityId: { in: item.claims.map(claim => claim.id) } },
        select: eventSelect,
        orderBy: { occurredAt: 'asc' }
      }) : Promise.resolve([]),
      prisma.auditEvent.findMany({ where: { entityType: 'REPORT', entityId: item.id }, select: eventSelect, orderBy: { occurredAt: 'asc' } })
    ]);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ success: true, data: { item: { ...item, state: toItemState(item.status) }, auditTrail, itemEvents } });
  } catch (error) { next(error); }
});

// Issue 1: admin soft delete ("Remove post") for any report, any status.
// Locks the report row (serialises with claim submission and approval),
// auto-rejects active claims, and records who removed it and why.
adminRouter.post('/reports/:id/remove', async (req, res, next) => {
  try {
    const { reason } = removeReportSchema.parse(req.body ?? {});
    const adminId = req.user!.id;
    const result = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Report" WHERE "id" = ${req.params.id} FOR UPDATE`;
      const report = await tx.report.findUnique({ where: { id: req.params.id }, select: { id: true, status: true } });
      const approvedClaims = report ? await tx.claim.count({ where: { reportId: report.id, status: 'APPROVED' } }) : 0;
      assertRemovable(report, approvedClaims > 0);
      const now = new Date();
      const updated = await tx.report.updateMany({
        where: { id: report!.id, status: report!.status },
        data: { status: 'REMOVED', statusBeforeRemoval: report!.status, removedById: adminId, removedAt: now, removalReason: reason }
      });
      if (!updated.count) throw new ApiError(409, 'Report status changed. Refresh and try again.');
      const activeClaims = await tx.claim.findMany({ where: { reportId: report!.id, status: { in: ['PENDING', 'VERIFIED'] } }, select: { id: true } });
      if (activeClaims.length) {
        await tx.claim.updateMany({
          where: { id: { in: activeClaims.map(claim => claim.id) } },
          data: { status: 'REJECTED', rejectionReason: REMOVAL_CLAIM_REASON, decidedById: adminId, decidedAt: now }
        });
      }
      await tx.auditEvent.create({
        data: {
          actorId: adminId, action: 'REPORT_REMOVED', entityType: 'REPORT', entityId: report!.id,
          metadata: { reason, previousStatus: report!.status, rejectedClaimIds: activeClaims.map(claim => claim.id) }
        }
      });
      return { rejectedClaims: activeClaims.length };
    });
    res.json({
      success: true,
      message: result.rejectedClaims ? `Post removed. ${result.rejectedClaims} active claim(s) were rejected.` : 'Post removed. It is no longer visible to the public.',
      data: result
    });
  } catch (error) { next(error); }
});

// Issue 2: mark an active LOST report as found / returned (status CLOSED).
// Optionally link it to a FOUND report and close that one too, rejecting the
// FOUND report's active claims. Both rows are locked in a fixed order.
adminRouter.post('/reports/:id/resolve', async (req, res, next) => {
  try {
    const { note, matchedReportId, closeMatched } = resolveLostSchema.parse(req.body ?? {});
    const adminId = req.user!.id;
    const result = await prisma.$transaction(async (tx) => {
      const ids = [req.params.id, ...(matchedReportId ? [matchedReportId] : [])].sort();
      await tx.$queryRaw`SELECT "id" FROM "Report" WHERE "id" = ANY(${ids}::text[]) ORDER BY "id" FOR UPDATE`;
      const select = { id: true, reportType: true, status: true } as const;
      const lost = await tx.report.findUnique({ where: { id: req.params.id }, select });
      assertLostResolvable(lost);
      const found = matchedReportId ? await tx.report.findUnique({ where: { id: matchedReportId }, select }) : null;
      if (matchedReportId) assertMatchable(lost!, found, closeMatched);
      const now = new Date();

      const updated = await tx.report.updateMany({
        where: { id: lost!.id, status: 'APPROVED', reportType: 'LOST' },
        data: { status: 'CLOSED', resolvedById: adminId, resolvedAt: now, resolutionNote: note, matchedReportId: matchedReportId ?? null }
      });
      if (!updated.count) throw new ApiError(409, 'Report status changed. Refresh and try again.');
      await tx.auditEvent.create({
        data: { actorId: adminId, action: 'REPORT_RESOLVED', entityType: 'REPORT', entityId: lost!.id, metadata: { note, matchedReportId: matchedReportId ?? null, closedMatched: Boolean(found && closeMatched) } }
      });

      let rejectedClaims = 0;
      if (found && closeMatched) {
        const closed = await tx.report.updateMany({
          where: { id: found.id, status: 'APPROVED', reportType: 'FOUND' },
          data: { status: 'CLOSED', resolvedById: adminId, resolvedAt: now, resolutionNote: note, matchedReportId: lost!.id }
        });
        if (!closed.count) throw new ApiError(409, 'The matched found report changed. Refresh and try again.');
        const activeClaims = await tx.claim.findMany({ where: { reportId: found.id, status: { in: ['PENDING', 'VERIFIED'] } }, select: { id: true } });
        if (activeClaims.length) {
          await tx.claim.updateMany({
            where: { id: { in: activeClaims.map(claim => claim.id) } },
            data: { status: 'REJECTED', rejectionReason: MATCH_CLOSED_CLAIM_REASON, decidedById: adminId, decidedAt: now }
          });
        }
        rejectedClaims = activeClaims.length;
        await tx.auditEvent.create({
          data: { actorId: adminId, action: 'REPORT_RESOLVED', entityType: 'REPORT', entityId: found.id, metadata: { note, matchedReportId: lost!.id, via: 'MATCHED_LOST_REPORT', rejectedClaimIds: activeClaims.map(claim => claim.id) } }
        });
      }
      return { closedMatched: Boolean(found && closeMatched), rejectedClaims };
    });
    res.json({
      success: true,
      message: result.closedMatched
        ? `Lost report marked as found. The matched found report was closed too${result.rejectedClaims ? ` and ${result.rejectedClaims} active claim(s) were rejected` : ''}.`
        : 'Lost report marked as found / returned. It is no longer visible to the public.',
      data: result
    });
  } catch (error) { next(error); }
});

// Issue 1: restore a removed report to the status it had before removal.
// Claims rejected by the removal stay rejected (claimants can submit again).
adminRouter.post('/reports/:id/restore', async (req, res, next) => {
  try {
    const adminId = req.user!.id;
    const restoredStatus = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Report" WHERE "id" = ${req.params.id} FOR UPDATE`;
      const report = await tx.report.findUnique({ where: { id: req.params.id }, select: { id: true, status: true, statusBeforeRemoval: true } });
      const target = assertRestorable(report);
      const updated = await tx.report.updateMany({
        where: { id: report!.id, status: 'REMOVED' },
        data: { status: target, statusBeforeRemoval: null, removedById: null, removedAt: null, removalReason: null }
      });
      if (!updated.count) throw new ApiError(409, 'Report status changed. Refresh and try again.');
      await tx.auditEvent.create({ data: { actorId: adminId, action: 'REPORT_RESTORED', entityType: 'REPORT', entityId: report!.id, metadata: { restoredStatus: target } } });
      return target;
    });
    res.json({ success: true, message: `Post restored (status: ${restoredStatus.replace(/_/g, ' ').toLowerCase()}).`, data: { status: restoredStatus } });
  } catch (error) { next(error); }
});

// CLFR-66: queue contains only claims that still require an administrator decision.
// The selected private attributes are visible to administrators only.
adminRouter.get('/claims/queue', async (_req, res, next) => {
  try {
    const claims = await prisma.claim.findMany({
      where: { status: { in: ['PENDING', 'VERIFIED'] } },
      select: {
        id: true,
        reportId: true,
        ownershipEvidence: true,
        status: true,
        verificationNote: true,
        verifiedAt: true,
        createdAt: true,
        claimant: { select: { id: true, fullName: true, email: true } },
        report: {
          select: {
            id: true,
            title: true,
            publicDescription: true,
            reportType: true,
            status: true,
            eventDate: true,
            category: { select: { id: true, name: true } },
            location: { select: { id: true, name: true } },
            privateDetails: { select: { secretAttributes: true } }
          }
        }
      },
      orderBy: { createdAt: 'asc' }
    });
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ success: true, data: { claims } });
  } catch (error) { next(error); }
});

// CLFR-67 + Requirement 3: full side-by-side review record. Returns the claim
// with the complete found item (images, reporter, private details), the
// claimant, and a summary of the other claims on the same item, in one response.
adminRouter.get('/claims/:id', async (req, res, next) => {
  try {
    const claim = await prisma.claim.findUnique({
      where: { id: req.params.id },
      select: {
        id: true,
        reportId: true,
        ownershipEvidence: true,
        status: true,
        rejectionReason: true,
        verificationNote: true,
        verifiedAt: true,
        approvedAt: true,
        decidedAt: true,
        createdAt: true,
        updatedAt: true,
        claimant: { select: { id: true, fullName: true, email: true } },
        decidedBy: { select: { id: true, fullName: true, email: true } },
        report: {
          select: {
            id: true,
            title: true,
            publicDescription: true,
            reportType: true,
            status: true,
            eventDate: true,
            createdAt: true,
            claimedAt: true,
            approvedClaimId: true,
            category: { select: { id: true, name: true } },
            location: { select: { id: true, name: true } },
            reporter: { select: { id: true, fullName: true, email: true } },
            claimedBy: { select: { id: true, fullName: true, email: true } },
            removedAt: true,
            removalReason: true,
            removedBy: { select: { id: true, fullName: true, email: true } },
            images: { select: { id: true, mimeType: true, sizeBytes: true }, orderBy: { uploadedAt: 'asc' } },
            privateDetails: { select: { secretAttributes: true, storageLocation: true, finderContact: true } }
          }
        }
      }
    });
    if (!claim) throw new ApiError(404, 'Claim not found.');
    const otherClaims = await prisma.claim.findMany({
      where: { reportId: claim.reportId, id: { not: claim.id } },
      select: { id: true, status: true, createdAt: true, claimant: { select: { id: true, fullName: true } } },
      orderBy: { createdAt: 'asc' }
    });
    const byStatus = { PENDING: 0, VERIFIED: 0, APPROVED: 0, REJECTED: 0 };
    for (const other of otherClaims) byStatus[other.status] += 1;
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({
      success: true,
      data: {
        claim: {
          ...claim,
          report: { ...claim.report, availability: toAvailability(claim.report.status) },
          itemClaimed: claim.report.status === 'CLOSED',
          itemRemoved: claim.report.status === 'REMOVED',
          otherClaims: { total: otherClaims.length, byStatus, claims: otherClaims }
        }
      }
    });
  } catch (error) { next(error); }
});

// CLFR-67: an authorized officer manually compares the evidence with the
// private identifying attributes, then records what was checked.
adminRouter.post('/claims/:id/verify', async (req, res, next) => {
  try {
    const { verificationNote } = verifyClaimSchema.parse(req.body);
    await prisma.$transaction(async (tx) => {
      const current = await tx.claim.findUnique({
        where: { id: req.params.id },
        select: { id: true, reportId: true, status: true, report: { select: { status: true, reportType: true } } }
      });
      if (!current) throw new ApiError(404, 'Claim not found.');
      if (current.report.status === 'CLOSED') throw itemAlreadyClaimedError();
      if (current.report.status === 'REMOVED') throw itemRemovedError();
      assertClaimCanBeVerified(current.status);
      if (current.report.status !== 'APPROVED' || current.report.reportType !== 'FOUND') {
        throw new ApiError(409, 'The found-item report is no longer available for verification.');
      }
      const updated = await tx.claim.updateMany({
        where: { id: current.id, status: 'PENDING' },
        data: { status: 'VERIFIED', verificationNote, verifiedAt: new Date() }
      });
      if (!updated.count) throw new ApiError(409, 'Claim status changed. Refresh and try again.');
      await tx.auditEvent.create({
        data: {
          actorId: req.user!.id,
          action: 'CLAIM_VERIFIED',
          entityType: 'CLAIM',
          entityId: current.id,
          metadata: { reportId: current.reportId }
        }
      });
    });
    res.json({ success: true, message: 'Claim verified. It can now be approved or rejected.' });
  } catch (error) { next(error); }
});

// CLFR-68 + Requirement 2: approve only a verified claim, atomically.
// 1. Lock the report row (serialises concurrent approvals and new submissions).
// 2. Conditional update: report APPROVED -> CLOSED; 409 if it was already claimed.
// 3. Claim VERIFIED -> APPROVED.
// 4. Auto-reject every other PENDING/VERIFIED claim for the item.
// The partial unique index "Claim_one_approved_per_report_key" is the final DB guard.
adminRouter.post('/claims/:id/approve', async (req, res, next) => {
  try {
    await prisma.$transaction(async (tx) => {
      const firstRead = await tx.claim.findUnique({ where: { id: req.params.id }, select: { reportId: true } });
      if (!firstRead) throw new ApiError(404, 'Claim not found.');

      await tx.$queryRaw`SELECT "id" FROM "Report" WHERE "id" = ${firstRead.reportId} FOR UPDATE`;

      const claim = await tx.claim.findUnique({
        where: { id: req.params.id },
        select: { id: true, reportId: true, claimantId: true, status: true, report: { select: { status: true, reportType: true } } }
      });
      if (!claim) throw new ApiError(404, 'Claim not found.');
      // Check the item first so a losing concurrent approval gets a clear message.
      if (claim.report.status === 'CLOSED') throw itemAlreadyClaimedError();
      if (claim.report.status === 'REMOVED') throw itemRemovedError();
      assertClaimCanBeApproved(claim.status);
      if (claim.report.status !== 'APPROVED' || claim.report.reportType !== 'FOUND') {
        throw new ApiError(409, 'The found-item report is no longer available for approval.');
      }

      const decidedAt = new Date();
      const adminId = req.user!.id;
      // Requirement 1: soft-hide the item (status CLOSED = claimed) in the same
      // transaction as the approval. The report row is never deleted.
      const closedReport = await tx.report.updateMany({
        where: { id: claim.reportId, status: 'APPROVED', reportType: 'FOUND' },
        data: { status: 'CLOSED', claimedById: claim.claimantId, claimedAt: decidedAt, approvedClaimId: claim.id }
      });
      if (!closedReport.count) throw itemAlreadyClaimedError();

      const approvedClaim = await tx.claim.updateMany({
        where: { id: claim.id, status: 'VERIFIED' },
        data: { status: 'APPROVED', approvedAt: decidedAt, rejectionReason: null, decidedById: adminId, decidedAt }
      });
      if (!approvedClaim.count) throw new ApiError(409, 'Claim status changed. Refresh and try again.');

      await tx.claim.updateMany({
        where: {
          reportId: claim.reportId,
          id: { not: claim.id },
          status: { in: ['PENDING', 'VERIFIED'] }
        },
        data: { status: 'REJECTED', rejectionReason: AUTO_REJECT_REASON, decidedById: adminId, decidedAt }
      });

      await tx.auditEvent.create({
        data: {
          actorId: req.user!.id,
          action: 'CLAIM_APPROVED',
          entityType: 'CLAIM',
          entityId: claim.id,
          metadata: { reportId: claim.reportId }
        }
      });
    });
    res.json({ success: true, message: 'Claim approved. The found item is closed and collection details are released to the approved claimant.' });
  } catch (error) {
    // P2002: the one-approved-claim-per-item unique index fired.
    // P2034: a concurrent transaction conflicted. Both mean another approval won.
    if (isPrismaError(error, 'P2002') || isPrismaError(error, 'P2034')) return next(itemAlreadyClaimedError());
    next(error);
  }
});

// CLFR-69: reject pending or verified claims with an explicit reason.
adminRouter.post('/claims/:id/reject', async (req, res, next) => {
  try {
    const { reason } = rejectClaimSchema.parse(req.body);
    await prisma.$transaction(async (tx) => {
      const current = await tx.claim.findUnique({ where: { id: req.params.id }, select: { id: true, reportId: true, status: true } });
      if (!current) throw new ApiError(404, 'Claim not found.');
      assertClaimCanBeRejected(current.status);
      const updated = await tx.claim.updateMany({
        where: { id: current.id, status: { in: ['PENDING', 'VERIFIED'] } },
        data: { status: 'REJECTED', rejectionReason: reason, decidedById: req.user!.id, decidedAt: new Date() }
      });
      if (!updated.count) throw new ApiError(409, 'Claim status changed. Refresh and try again.');
      await tx.auditEvent.create({
        data: {
          actorId: req.user!.id,
          action: 'CLAIM_REJECTED',
          entityType: 'CLAIM',
          entityId: current.id,
          metadata: { reportId: current.reportId }
        }
      });
    });
    res.json({ success: true, message: 'Claim rejected. The claimant can see the reason in My Claims.' });
  } catch (error) { next(error); }
});
