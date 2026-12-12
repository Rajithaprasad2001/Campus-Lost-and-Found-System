# Claim approval flow (Requirements 1–3)

## Item availability
Found-item availability reuses `Report.status`. No new status column was added.

| `Report.status` | Admin API `availability` | Public site |
|---|---|---|
| `APPROVED` | `available` | Visible and claimable |
| `CLOSED` | `claimed` | Hidden (soft hide). The row is never deleted. |

All public queries use the shared `publicReportWhere` filter in `server/src/services/itemAvailability.ts`.

## Schema changes (migration `20261213100000_clfr_item_claimed_status`)
- `Report.claimedById`, `Report.claimedAt`, `Report.approvedClaimId` (unique): set in the same transaction as the approval.
- `Claim.decidedById`, `Claim.decidedAt`: the admin who approved or rejected the claim, and when.
- Backfill: reports that already have an approved claim become `CLOSED` and get the claimed fields filled in. Deciders are filled from `AuditEvent`.
- The existing partial unique index `Claim_one_approved_per_report_key` (`WHERE status = 'APPROVED'`) is the database guarantee that each item has at most one approved claim.

## Approval (`POST /api/v1/admin/claims/:id/approve`, admin only)
All steps run in one transaction:
1. Lock the report row with `SELECT … FOR UPDATE`.
2. If the item is already `CLOSED`, return **409** with `code: ITEM_ALREADY_CLAIMED`.
3. The claim must be `VERIFIED`. The flow stays two-step: PENDING, then VERIFIED, then APPROVED.
4. Conditionally update the report from `APPROVED` to `CLOSED`, and fill in the claimed fields.
5. Set the claim to `APPROVED`.
6. Set every other `PENDING` or `VERIFIED` claim on the item to `REJECTED`, with the reason "Item already claimed by another user."

A unique-index violation (`P2002`) or a transaction conflict (`P2034`) also returns a clean 409, never a 500.

## Endpoints added or changed
| Method | Endpoint | Change |
|---|---|---|
| GET | `/api/v1/admin/items?availability=all\|available\|claimed&q=` | **New.** Found items with claim counts and tab counts. |
| GET | `/api/v1/admin/items/:id` | **New.** The item, its full claim history (claimant, status, decider, timestamps) and the audit trail. |
| GET | `/api/v1/admin/claims/:id` | **Extended.** Adds the full item (images, reporter, private details, claimed info), `itemClaimed` and an `otherClaims` summary. |
| POST | `/api/v1/admin/claims/:id/reject` | The `reason` is now optional (max 500 characters). Empty stores "No reason provided". |
| POST | `/api/v1/claims` | Returns 409 `ITEM_ALREADY_CLAIMED` for a claimed item (was 404). |

Error responses may now include a machine-readable `code` field. This is backward compatible.

## UI
- `/admin/items`: Found Items with All / Available / Claimed tabs and the claim history for each item.
- `/admin/claims?claim=<id>`: a side-by-side review (found item on the left, claim on the right; stacked on mobile), a summary of other claims, Verify, then Approve, then Reject. Approve and Reject open a confirmation dialog, and Reject accepts an optional reason.
- Claim form and item page: the Claim button is disabled when the item has been claimed.
