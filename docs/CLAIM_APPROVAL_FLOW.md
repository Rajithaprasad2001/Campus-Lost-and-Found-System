# Claim approval flow (Requirements 1–3)

## Item availability
Found-item availability reuses `Report.status`. No new status column was added.

| `Report.status` | Admin API `availability` | Public site |
|---|---|---|
| `APPROVED` | `available` | Visible and claimable |
| `CLOSED` | `claimed` | Hidden (soft hide). The row is never deleted. FOUND: claim approved or matched to a LOST report. LOST: marked as found or returned. |
| `REMOVED` | (state `removed`) | Hidden. Soft-deleted by an admin and restorable. |

The admin item API reports a `state` for each item: `active` (`APPROVED`), `resolved` (`CLOSED`) or `removed` (`REMOVED`).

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
| GET | `/api/v1/admin/items?type=all\|lost\|found&status=all\|active\|resolved\|removed&q=` | **New.** LOST and FOUND items with claim counts and tab counts. |
| GET | `/api/v1/admin/items/:id` | **New.** The item, its full claim history (claimant, status, decider, timestamps), the claim audit trail and `itemEvents` (the item's own audit events). |
| POST | `/api/v1/admin/reports/:id/remove` | **New, admin only.** Soft delete with an optional `reason` (max 500 characters). |
| POST | `/api/v1/admin/reports/:id/restore` | **New, admin only.** Restores the report to `statusBeforeRemoval`. |
| POST | `/api/v1/admin/reports/:id/resolve` | **New, admin only.** Marks an active LOST report as found or returned. Body: `{ note?, matchedReportId?, closeMatched? }`. |
| GET | `/api/v1/admin/claims/:id` | **Extended.** Adds the full item (images, reporter, private details, claimed info), `itemClaimed` and an `otherClaims` summary. |
| POST | `/api/v1/admin/claims/:id/reject` | The `reason` is now optional (max 500 characters). Empty stores "No reason provided". |
| POST | `/api/v1/claims` | Returns 409 `ITEM_ALREADY_CLAIMED` for a claimed item (was 404). |

Error responses may now include a machine-readable `code` field. This is backward compatible.

## UI
- `/admin/items`: Found Items with All / Available / Claimed tabs and the claim history for each item.
- `/admin/claims?claim=<id>`: a side-by-side review (found item on the left, claim on the right; stacked on mobile), a summary of other claims, Verify, then Approve, then Reject. Approve and Reject open a confirmation dialog, and Reject accepts an optional reason.
- Claim form and item page: the Claim button is disabled when the item has been claimed.

## Remove post (admin soft delete)
- **Why a status and not a `deletedAt` column:** every route already decides visibility and claimability from `Report.status`. With a new `REMOVED` status, removed posts are automatically excluded from the public list, search, detail and images (`publicReportWhere`), from claim submission (404), from verify and approve (409 `ITEM_REMOVED`), and from the moderation queue. A `deletedAt` column would need a `deletedAt: null` check in every one of those queries.
- **Schema** (migrations `20261215100000_report_status_removed` for the enum value, then `20261215100500_report_removal_fields`): `statusBeforeRemoval`, `removedById`, `removedAt`, `removalReason`. Nothing is ever hard-deleted, including images and claims.
- **Removing** works on any report (LOST or FOUND, any status). The report row is locked, so removal can't race with a claim submission or an approval. Every `PENDING` or `VERIFIED` claim is rejected with the reason "Post removed by admin", and an `AuditEvent` `REPORT_REMOVED` is recorded with the reason, the previous status and the rejected claim IDs.
- **Blocked** (409) if the item already has an `APPROVED` claim: the hand-over record and the winner's collection details must stay intact.
- **Restoring** returns the report to `statusBeforeRemoval` and clears the removal fields. The history is kept in `AuditEvent` `REPORT_RESTORED`. Claims rejected by the removal stay rejected, and claimants can submit again.
- **Owner self-delete** didn't exist before and hasn't been added.
- **UI:**
  - Admin → Items has All / Active / Resolved / Removed tabs, Remove post (confirmation with an optional reason), Restore post, and an item history.
  - The claim review screen has Remove post, plus a banner when the post is removed.
  - The reporter sees a "Removed by an administrator" banner, with the reason, on their report.

## Marking a LOST report as found or returned
- **Statuses:** this reuses `CLOSED`, just as claimed FOUND items do. Migration `20261215101000_report_resolution` adds `resolvedById`, `resolvedAt`, `resolutionNote` and `matchedReportId` (a self-reference to the matching report). It backfills `resolvedAt` for any LOST report that was already `CLOSED`.
- **Rules:**
  - Only an **active** (`APPROVED`) **LOST** report can be resolved. Otherwise the endpoint returns 409; FOUND items are resolved through claims.
  - The note is optional (max 1000 characters). The resolved report is hidden from every public view.
- **Matching** (optional), with `matchedReportId` set to a FOUND report:
  - **`closeMatched: false`:** only the LOST report is closed and linked. The FOUND report stays active.
  - **`closeMatched: true`:** the FOUND report must be active. It's closed too (`CLOSED` + resolved fields, linked back), and its `PENDING`/`VERIFIED` claims are rejected with the reason "Item returned to its owner (matched lost report)".
  - Both rows are locked in ID order in one transaction. A removed FOUND report can't be matched.
- **Audit:** an `AuditEvent` `REPORT_RESOLVED` is recorded for the LOST report (note, match, whether the match was closed). Another is recorded for the FOUND report when it's closed through the match.
- **Reopening a resolved LOST report** isn't supported yet (not requested). An admin can still remove it.
- **UI:**
  - Admin → **Items** (renamed from Found Items) has type tabs (Lost & Found / Lost / Found) and status tabs (All / Active / Resolved / Removed).
  - An active LOST item has **Mark as found / returned**: a dialog with an optional note, an optional matching found report, and "Also close the matched found report".
  - Resolved items show who resolved them and when, the note, and links to the matched report.
  - The reporter sees "Marked as found by admin" on My Reports and a banner, with the note, on the report page.
