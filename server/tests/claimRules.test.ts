import { describe, expect, it } from 'vitest';
import {
  assertClaimable,
  assertNoActiveClaim,
  assertClaimCanBeApproved,
  assertClaimCanBeRejected,
  assertClaimCanBeVerified,
  createClaimSchema,
  rejectClaimSchema,
  verifyClaimSchema
} from '../src/services/claimRules.js';

const claimantId = 'student-123';
const found = { status: 'APPROVED', reportType: 'FOUND', reporterId: 'student-456' };

describe('CLFR-63: submit ownership claim', () => {
  it('accepts a valid found-item claim with identifying evidence', () => {
    expect(createClaimSchema.parse({
      reportId: '9b127692-e6e5-4a21-98ac-a1b2525e3773',
      ownershipEvidence: 'There is a small unique mark on the underside.'
    }).ownershipEvidence).toContain('unique');
  });

  it('rejects weak or excessive evidence and unknown input fields', () => {
    const input = { reportId: '9b127692-e6e5-4a21-98ac-a1b2525e3773' };
    expect(createClaimSchema.safeParse({ ...input, ownershipEvidence: 'short' }).success).toBe(false);
    expect(createClaimSchema.safeParse({ ...input, ownershipEvidence: 'x'.repeat(1001) }).success).toBe(false);
    expect(createClaimSchema.safeParse({ ...input, ownershipEvidence: 'x'.repeat(30), role: 'ADMIN' }).success).toBe(false);
    expect(createClaimSchema.safeParse({ ...input, ownershipEvidence: 'x'.repeat(30), reportId: 'abc' }).success).toBe(false);
  });

  it('only permits approved FOUND reports', () => {
    expect(() => assertClaimable(found, claimantId)).not.toThrow();
    for (const report of [
      null,
      { ...found, status: 'REJECTED' },
      { ...found, status: 'PENDING_REVIEW' },
      { ...found, reportType: 'LOST' }
    ]) expect(() => assertClaimable(report, claimantId)).toThrow();
  });

  it('returns 409 ITEM_ALREADY_CLAIMED for a claimed (CLOSED) found item', () => {
    try {
      assertClaimable({ ...found, status: 'CLOSED' }, claimantId);
      expect.unreachable('should throw');
    } catch (error) {
      expect(error).toMatchObject({ status: 409, code: 'ITEM_ALREADY_CLAIMED' });
    }
  });

  it('prevents a user from claiming their own report', () => {
    expect(() => assertClaimable({ ...found, reporterId: claimantId }, claimantId)).toThrow();
  });
});

describe('CLFR-64: active-claim and lifecycle rules', () => {
  it('rejects a duplicate active claim but permits a new claim after rejection', () => {
    expect(() => assertNoActiveClaim(false)).not.toThrow();
    expect(() => assertNoActiveClaim(true)).toThrow('You already have an active claim for this item.');
  });

  it('only permits PENDING claims to be verified', () => {
    expect(() => assertClaimCanBeVerified('PENDING')).not.toThrow();
    expect(() => assertClaimCanBeVerified('VERIFIED')).toThrow();
    expect(() => assertClaimCanBeVerified('APPROVED')).toThrow();
  });

  it('only permits VERIFIED claims to be approved', () => {
    expect(() => assertClaimCanBeApproved('VERIFIED')).not.toThrow();
    expect(() => assertClaimCanBeApproved('PENDING')).toThrow();
    expect(() => assertClaimCanBeApproved('REJECTED')).toThrow();
  });

  it('only permits pending or verified claims to be rejected', () => {
    expect(() => assertClaimCanBeRejected('PENDING')).not.toThrow();
    expect(() => assertClaimCanBeRejected('VERIFIED')).not.toThrow();
    expect(() => assertClaimCanBeRejected('APPROVED')).toThrow();
    expect(() => assertClaimCanBeRejected('REJECTED')).toThrow();
  });

  it('requires an administrator verification note and accepts an optional rejection reason', () => {
    expect(verifyClaimSchema.safeParse({ verificationNote: 'Compared the submitted mark with the private record.' }).success).toBe(true);
    expect(verifyClaimSchema.safeParse({ verificationNote: 'ok' }).success).toBe(false);
    expect(rejectClaimSchema.parse({ reason: 'The submitted feature does not match the item.' }).reason).toBe('The submitted feature does not match the item.');
    // Requirement 3: the rejection reason is optional and defaults when empty.
    expect(rejectClaimSchema.parse({}).reason).toBe('No reason provided');
    expect(rejectClaimSchema.parse({ reason: '   ' }).reason).toBe('No reason provided');
    expect(rejectClaimSchema.parse({ reason: 'no' }).reason).toBe('no');
    expect(rejectClaimSchema.safeParse({ reason: 'x'.repeat(501) }).success).toBe(false);
    expect(rejectClaimSchema.safeParse({ reason: 'ok', extra: true }).success).toBe(false);
  });
});
