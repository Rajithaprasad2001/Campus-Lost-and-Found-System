import { z } from 'zod';
import type { Prisma, ReportStatus } from '@prisma/client';

/**
 * Item availability reuses Report.status:
 *   APPROVED -> "available" (publicly visible, can be claimed)
 *   CLOSED   -> "claimed"   (a claim was approved; soft-hidden from public views)
 * Reports are never deleted when claimed.
 */
export type Availability = 'available' | 'claimed';

// Every public (non-admin) query MUST use this filter so claimed, pending
// and rejected reports are never exposed.
export const publicReportWhere = { status: 'APPROVED' } as const satisfies Prisma.ReportWhereInput;

export const availabilityFilterSchema = z.enum(['all', 'available', 'claimed']).default('all');
export type AvailabilityFilter = z.infer<typeof availabilityFilterSchema>;

export function adminItemsWhere(filter: AvailabilityFilter): Prisma.ReportWhereInput {
  const status: ReportStatus[] = filter === 'available' ? ['APPROVED'] : filter === 'claimed' ? ['CLOSED'] : ['APPROVED', 'CLOSED'];
  return { reportType: 'FOUND', status: { in: status } };
}

export function toAvailability(status: ReportStatus): Availability | null {
  if (status === 'APPROVED') return 'available';
  if (status === 'CLOSED') return 'claimed';
  return null;
}
