export type User = { id: string; fullName: string; email: string; role: 'USER' | 'ADMIN' };
export type Picklist = { id: number; name: string };
export type ImageRecord = { id: string; mimeType: string; sizeBytes: number };
export type Report = {
  id: string;
  title: string;
  publicDescription: string;
  reportType: 'LOST' | 'FOUND';
  status: 'PENDING_REVIEW' | 'APPROVED' | 'REJECTED' | 'CLOSED' | 'REMOVED';
  eventDate: string;
  createdAt: string;
  categoryId: number;
  locationId: number;
  category: Picklist;
  location: Picklist;
  lastReviewReason?: string | null;
  removedAt?: string | null;
  removalReason?: string | null;
  resolvedAt?: string | null;
  resolutionNote?: string | null;
  reporterId: string;
  reporter?: { id: string; fullName: string; email: string };
  images: ImageRecord[];
  privateDetails?: { secretAttributes: string | null; storageLocation: string | null; finderContact: string | null } | null;
};

export type ClaimStatus = 'PENDING' | 'VERIFIED' | 'APPROVED' | 'REJECTED';
export type Claim = {
  id: string;
  reportId: string;
  status: ClaimStatus;
  createdAt: string;
  updatedAt?: string;
  verifiedAt?: string | null;
  approvedAt?: string | null;
  rejectionReason?: string | null;
  verificationNote?: string | null;
  report: Pick<Report, 'id' | 'title' | 'publicDescription' | 'reportType' | 'status' | 'eventDate' | 'category' | 'location'>;
};

export type ClaimCollectionDetails = {
  claimId: string;
  report: { id: string; title: string; location: { name: string } };
  collectionDetails: { storageLocation: string | null; finderContact: string | null };
};

export type AdminClaim = Claim & {
  ownershipEvidence: string;
  claimant: { id: string; fullName: string; email: string };
  report: Claim['report'] & { privateDetails: { secretAttributes: string | null } | null };
};

export type Availability = 'available' | 'claimed';
// Admin item state: APPROVED = active, CLOSED = resolved, REMOVED = removed.
export type ItemState = 'active' | 'resolved' | 'removed';
export type ItemStatusFilter = 'all' | ItemState;
export type ItemTypeFilter = 'all' | 'lost' | 'found';
type ReportRef = { id: string; title: string; reportType: Report['reportType']; status: Report['status'] };
type PersonRef = { id: string; fullName: string; email: string };

export type AdminItemSummary = {
  id: string;
  title: string;
  reportType: Report['reportType'];
  status: Report['status'];
  state: ItemState | null;
  removedAt: string | null;
  resolvedAt: string | null;
  eventDate: string;
  createdAt: string;
  claimedAt: string | null;
  approvedClaimId: string | null;
  category: Picklist;
  location: Picklist;
  claimedBy: PersonRef | null;
  _count: { claims: number; images: number };
};

export type ClaimHistoryEntry = {
  id: string;
  status: ClaimStatus;
  ownershipEvidence: string;
  rejectionReason: string | null;
  verificationNote: string | null;
  verifiedAt: string | null;
  approvedAt: string | null;
  decidedAt: string | null;
  createdAt: string;
  updatedAt: string;
  claimant: PersonRef;
  decidedBy: PersonRef | null;
};

export type AdminItemDetail = Report & {
  state: ItemState | null;
  claimedAt: string | null;
  approvedClaimId: string | null;
  claimedBy: PersonRef | null;
  removedBy: PersonRef | null;
  statusBeforeRemoval: Report['status'] | null;
  resolvedBy: PersonRef | null;
  matchedReport: ReportRef | null;
  matchedBy: ReportRef[];
  claims: ClaimHistoryEntry[];
};

export type ClaimAuditEvent = {
  id: string;
  action: string;
  entityType?: string;
  entityId: string;
  occurredAt: string;
  metadata?: { reason?: string | null; previousStatus?: string; restoredStatus?: string; note?: string | null } | null;
  actor: { id: string; fullName: string; role: User['role'] };
};

// Requirement 3: GET /admin/claims/:id — claim + full item + other-claim summary.
export type AdminClaimReview = Omit<AdminClaim, 'report'> & {
  decidedAt: string | null;
  decidedBy: PersonRef | null;
  itemClaimed: boolean;
  itemRemoved: boolean;
  report: Pick<Report, 'id' | 'title' | 'publicDescription' | 'reportType' | 'status' | 'eventDate' | 'createdAt' | 'category' | 'location' | 'images'> & {
    availability: Availability | null;
    claimedAt: string | null;
    approvedClaimId: string | null;
    reporter: PersonRef;
    claimedBy: PersonRef | null;
    removedAt: string | null;
    removalReason: string | null;
    removedBy: PersonRef | null;
    privateDetails: { secretAttributes: string | null; storageLocation: string | null; finderContact: string | null } | null;
  };
  otherClaims: {
    total: number;
    byStatus: Record<ClaimStatus, number>;
    claims: Array<{ id: string; status: ClaimStatus; createdAt: string; claimant: { id: string; fullName: string } }>;
  };
};

export type ReportInput = {
  reportType: 'LOST' | 'FOUND';
  title: string;
  publicDescription: string;
  categoryId: number;
  locationId: number;
  eventDate: string;
  secretAttributes: string;
  storageLocation: string;
  finderContact: string;
};

type ApiResponse<T> = {
  success: boolean;
  message?: string;
  code?: string;
  data: T;
  details?: { issues?: Array<{ path: (string | number)[]; message: string }> };
};
// Same-origin by default: in production Vercel rewrites /api/* to the backend,
// in development Vite proxies /api to localhost:4000. Override with VITE_API_BASE_URL.
const base = (import.meta.env.VITE_API_BASE_URL || '/api/v1').replace(/\/+$/, '');

export const ITEM_ALREADY_CLAIMED = 'ITEM_ALREADY_CLAIMED';
// Error thrown by request(); `code` carries the API's machine-readable reason, if any.
export class ApiRequestError extends Error {
  constructor(message: string, public status: number, public code?: string) { super(message); }
}
export const isAlreadyClaimed = (error: unknown) => error instanceof ApiRequestError && error.code === ITEM_ALREADY_CLAIMED;

export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const isForm = init.body instanceof FormData;
  const response = await fetch(base + path, {
    credentials: 'include',
    ...init,
    headers: { ...(isForm ? {} : { 'Content-Type': 'application/json' }), ...init.headers }
  });
  let parsed: ApiResponse<T>;
  try {
    parsed = await response.json() as ApiResponse<T>;
  } catch {
    throw new Error('Server response was not valid JSON.');
  }
  if (!response.ok) {
    const issue = parsed.details?.issues?.[0];
    throw new ApiRequestError(issue ? `${issue.path.join('.') || 'Form'}: ${issue.message}` : parsed.message || 'Request failed.', response.status, parsed.code);
  }
  return parsed.data;
}

export async function messageRequest(path: string, init: RequestInit = {}) {
  const response = await fetch(base + path, {
    credentials: 'include',
    ...init,
    headers: { 'Content-Type': 'application/json', ...init.headers }
  });
  const parsed = await response.json() as { success: boolean; message: string; code?: string };
  if (!response.ok) throw new ApiRequestError(parsed.message || 'Request failed.', response.status, parsed.code);
  return parsed.message;
}

export function apiImage(reportId: string, imageId: string) {
  return `${base}/reports/${reportId}/images/${imageId}`;
}

export function publicImage(reportId: string, imageId: string) {
  return `${base}/public/reports/${reportId}/images/${imageId}`;
}
