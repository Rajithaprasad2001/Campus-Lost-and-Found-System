import { z } from 'zod';
import type { Prisma, ReportStatus } from '@prisma/client';

/**
 * Item state reuses Report.status:
 *   APPROVED -> "active"   (publicly visible; FOUND items can be claimed)
 *   CLOSED   -> "resolved" (FOUND: a claim was approved or it was matched to a LOST
 *                           report; LOST: marked as found / returned)
 *   REMOVED  -> "removed"  (soft-deleted by an administrator; restorable)
 * Resolved and removed items are soft-hidden from public views and never deleted.
 */
export type Availability = 'available' | 'claimed';
export type ItemState = 'active' | 'resolved' | 'removed';

// Every public (non-admin) query MUST use this filter so claimed, resolved,
// removed, pending and rejected reports are never exposed.
export const publicReportWhere = { status: 'APPROVED' } as const satisfies Prisma.ReportWhereInput;

export const itemStatusFilterSchema = z.enum(['all', 'active', 'resolved', 'removed']).default('all');
export type ItemStatusFilter = z.infer<typeof itemStatusFilterSchema>;
export const itemTypeFilterSchema = z.enum(['all', 'lost', 'found']).default('all');
export type ItemTypeFilter = z.infer<typeof itemTypeFilterSchema>;

const statusForState: Record<ItemState, ReportStatus> = { active: 'APPROVED', resolved: 'CLOSED', removed: 'REMOVED' };

export function adminItemsWhere(filter: ItemStatusFilter, type: ItemTypeFilter = 'all'): Prisma.ReportWhereInput {
  const status = filter === 'all' ? Object.values(statusForState) : [statusForState[filter]];
  return { ...(type === 'all' ? {} : { reportType: type === 'lost' ? 'LOST' : 'FOUND' }), status: { in: status } };
}

export function toItemState(status: ReportStatus): ItemState | null {
  if (status === 'APPROVED') return 'active';
  if (status === 'CLOSED') return 'resolved';
  if (status === 'REMOVED') return 'removed';
  return null; // still in moderation (PENDING_REVIEW / REJECTED)
}

// FOUND-item wording used by the claim review screen.
export function toAvailability(status: ReportStatus): Availability | null {
  if (status === 'APPROVED') return 'available';
  if (status === 'CLOSED') return 'claimed';
  return null;
}
