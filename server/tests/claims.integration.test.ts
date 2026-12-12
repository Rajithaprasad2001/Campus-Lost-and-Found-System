/**
 * CLFR-63–CLFR-70 API integration tests.
 * These tests use the PostgreSQL database configured for the test run.
 * CI applies Prisma migrations before running Vitest.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Role } from '@prisma/client';
import { app } from '../src/app.js';
import { prisma } from '../src/lib/db.js';
import { signSession } from '../src/lib/auth.js';

type Identity = { id: string; cookie: string };
let server: Server;
let baseUrl = '';
const userIds: string[] = [];
const reportIds: string[] = [];
const categoryName = `Sprint 2 Test Category ${randomUUID()}`;
const locationName = `Sprint 2 Test Location ${randomUUID()}`;
let categoryId: number;
let locationId: number;

async function createIdentity(role: Role = Role.USER): Promise<Identity> {
  const id = randomUUID();
  const email = `sprint2-${id}@engug.ruh.ac.lk`;
  await prisma.user.create({
    data: {
      id,
      fullName: role === Role.ADMIN ? 'Sprint 2 Test Admin' : 'Sprint 2 Test User',
      email,
      passwordHash: 'test-only-password-hash',
      role,
      emailVerifiedAt: new Date()
    }
  });
  userIds.push(id);
  return { id, cookie: `clfr_session=${signSession(id, 0)}` };
}

async function createFoundReport(ownerId: string, status: 'APPROVED' | 'PENDING_REVIEW' = 'APPROVED') {
  const report = await prisma.report.create({
    data: {
      reporterId: ownerId,
      reportType: 'FOUND',
      categoryId,
      locationId,
      title: `Sprint 2 Test Found Item ${randomUUID().slice(0, 8)}`,
      publicDescription: 'A test found item used only by the Sprint 2 integration suite.',
      eventDate: new Date('2026-12-01T00:00:00.000Z'),
      status,
      privateDetails: {
        create: {
          secretAttributes: 'A tiny crescent scratch on the lower-right corner.',
          storageLocation: 'Campus Security Office, collection desk 2.',
          finderContact: 'Ask the duty officer at the security office.'
        }
      }
    },
    select: { id: true }
  });
  reportIds.push(report.id);
  return report.id;
}

async function createLostReport(ownerId: string) {
  const report = await prisma.report.create({
    data: {
      reporterId: ownerId,
      reportType: 'LOST',
      categoryId,
      locationId,
      title: `Sprint 2 Test Lost Item ${randomUUID().slice(0, 8)}`,
      publicDescription: 'A test lost item used only by the Sprint 2 integration suite.',
      eventDate: new Date('2026-12-01T00:00:00.000Z'),
      status: 'APPROVED'
    },
    select: { id: true }
  });
  reportIds.push(report.id);
  return report.id;
}

async function api(path: string, identity?: Identity, method = 'GET', body?: unknown) {
  const headers: Record<string, string> = {};
  if (identity) headers.Cookie = identity.cookie;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return fetch(`${baseUrl}/api/v1${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });
}

beforeAll(async () => {
  await prisma.$connect();
  const category = await prisma.itemCategory.upsert({ where: { name: categoryName }, update: {}, create: { name: categoryName } });
  const location = await prisma.campusLocation.upsert({ where: { name: locationName }, update: {}, create: { name: locationName } });
  categoryId = category.id;
  locationId = location.id;
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  if (reportIds.length) {
    const claims = await prisma.claim.findMany({ where: { reportId: { in: reportIds } }, select: { id: true } });
    const claimIds = claims.map(claim => claim.id);
    if (claimIds.length) {
      await prisma.auditEvent.deleteMany({ where: { entityType: 'CLAIM', entityId: { in: claimIds } } });
      await prisma.claim.deleteMany({ where: { id: { in: claimIds } } });
    }
    await prisma.report.deleteMany({ where: { id: { in: reportIds } } });
  }
  if (userIds.length) {
    await prisma.auditEvent.deleteMany({ where: { actorId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  }
  if (categoryId) await prisma.itemCategory.deleteMany({ where: { id: categoryId } });
  if (locationId) await prisma.campusLocation.deleteMany({ where: { id: locationId } });
  await prisma.$disconnect();
});

describe('Sprint 2 claim workflow integration', () => {
  it('submits claims, prevents duplicate active claims, verifies, approves and releases collection details only to the winner', async () => {
    const owner = await createIdentity();
    const claimant = await createIdentity();
    const competingClaimant = await createIdentity();
    const unrelatedUser = await createIdentity();
    const admin = await createIdentity(Role.ADMIN);
    const reportId = await createFoundReport(owner.id);

    const firstSubmission = await api('/claims', claimant, 'POST', {
      reportId,
      ownershipEvidence: 'The lower-right corner has the crescent scratch and my initials are engraved inside.'
    });
    expect(firstSubmission.status).toBe(201);
    const firstBody = await firstSubmission.json();
    const firstClaimId = firstBody.data.claim.id as string;
    expect(firstBody.data.claim.status).toBe('PENDING');

    const duplicate = await api('/claims', claimant, 'POST', {
      reportId,
      ownershipEvidence: 'The same unique crescent scratch is on the lower-right corner of my item.'
    });
    expect(duplicate.status).toBe(409);

    const competitorSubmission = await api('/claims', competingClaimant, 'POST', {
      reportId,
      ownershipEvidence: 'I can identify a unique serial label and a small mark beneath the item.'
    });
    expect(competitorSubmission.status).toBe(201);
    const competitorClaimId = (await competitorSubmission.json()).data.claim.id as string;

    const mine = await api('/claims/mine', claimant);
    expect(mine.status).toBe(200);
    const mineBody = await mine.json();
    expect(mineBody.data.claims.some((claim: { id: string }) => claim.id === firstClaimId)).toBe(true);
    expect(mineBody.data.claims.some((claim: { id: string }) => claim.id === competitorClaimId)).toBe(false);

    const forbiddenQueue = await api('/admin/claims/queue', claimant);
    expect(forbiddenQueue.status).toBe(403);

    const queue = await api('/admin/claims/queue', admin);
    expect(queue.status).toBe(200);
    const queueBody = await queue.json();
    const queued = queueBody.data.claims.find((claim: { id: string }) => claim.id === firstClaimId);
    expect(queued.ownershipEvidence).toContain('crescent scratch');
    expect(queued.report.privateDetails.secretAttributes).toContain('crescent scratch');
    const adminDetail = await api(`/admin/claims/${firstClaimId}`, admin);
    expect(adminDetail.status).toBe(200);
    expect((await adminDetail.json()).data.claim.ownershipEvidence).toContain('crescent scratch');

    const prematureApproval = await api(`/admin/claims/${firstClaimId}/approve`, admin, 'POST', {});
    expect(prematureApproval.status).toBe(409);

    const verify = await api(`/admin/claims/${firstClaimId}/verify`, admin, 'POST', {
      verificationNote: 'Compared the crescent scratch described by the claimant with the private report attribute.'
    });
    expect(verify.status).toBe(200);

    const approve = await api(`/admin/claims/${firstClaimId}/approve`, admin, 'POST', {});
    expect(approve.status).toBe(200);

    const storedWinningClaim = await prisma.claim.findUnique({ where: { id: firstClaimId } });
    const storedCompetingClaim = await prisma.claim.findUnique({ where: { id: competitorClaimId } });
    const storedReport = await prisma.report.findUnique({ where: { id: reportId } });
    expect(storedWinningClaim?.status).toBe('APPROVED');
    expect(storedCompetingClaim?.status).toBe('REJECTED');
    expect(storedReport?.status).toBe('CLOSED');

    const collection = await api(`/claims/${firstClaimId}/collection-details`, claimant);
    expect(collection.status).toBe(200);
    const collectionBody = await collection.json();
    expect(collectionBody.data.collectionDetails.storageLocation).toBe('Campus Security Office, collection desk 2.');
    expect(collectionBody.data.collectionDetails.finderContact).toBe('Ask the duty officer at the security office.');
    expect(JSON.stringify(collectionBody.data)).not.toContain('secretAttributes');

    const otherUserCollection = await api(`/claims/${firstClaimId}/collection-details`, unrelatedUser);
    expect(otherUserCollection.status).toBe(404);

    const competingMine = await api('/claims/mine', competingClaimant);
    const competingBody = await competingMine.json();
    const rejected = competingBody.data.claims.find((claim: { id: string }) => claim.id === competitorClaimId);
    expect(rejected.status).toBe('REJECTED');
    expect(rejected.rejectionReason).toBe('Item already claimed by another user.');
  });

  it('rejects claims for LOST reports and reports that are not yet approved', async () => {
    const owner = await createIdentity();
    const claimant = await createIdentity();
    const lostReportId = await createLostReport(owner.id);
    const pendingFoundReportId = await createFoundReport(owner.id, 'PENDING_REVIEW');

    const lostResponse = await api('/claims', claimant, 'POST', {
      reportId: lostReportId,
      ownershipEvidence: 'A private distinguishing mark and serial details for the lost property.'
    });
    expect(lostResponse.status).toBe(404);

    const pendingResponse = await api('/claims', claimant, 'POST', {
      reportId: pendingFoundReportId,
      ownershipEvidence: 'A private distinguishing mark and serial details for the found property.'
    });
    expect(pendingResponse.status).toBe(404);
  });

  it('prevents the report author from claiming their own found report', async () => {
    const owner = await createIdentity();
    const reportId = await createFoundReport(owner.id);
    const response = await api('/claims', owner, 'POST', {
      reportId,
      ownershipEvidence: 'I can describe the hidden scratch and the number engraved on the inside.'
    });
    expect(response.status).toBe(403);
  });

  it('rejects a pending claim with a reason and exposes the reason only in that claimant account', async () => {
    const owner = await createIdentity();
    const claimant = await createIdentity();
    const unrelatedUser = await createIdentity();
    const admin = await createIdentity(Role.ADMIN);
    const reportId = await createFoundReport(owner.id);

    const submission = await api('/claims', claimant, 'POST', {
      reportId,
      ownershipEvidence: 'My item has a unique mark next to the power button and a missing screw.'
    });
    const claimId = (await submission.json()).data.claim.id as string;

    // The reason is optional (Requirement 3) but still validated: over-long reasons are refused.
    const invalidReason = await api(`/admin/claims/${claimId}/reject`, admin, 'POST', { reason: 'x'.repeat(501) });
    expect(invalidReason.status).toBe(400);

    const rejection = await api(`/admin/claims/${claimId}/reject`, admin, 'POST', {
      reason: 'The identifying features do not match the private details recorded for this item.'
    });
    expect(rejection.status).toBe(200);

    const mine = await api('/claims/mine', claimant);
    const mineBody = await mine.json();
    const rejected = mineBody.data.claims.find((claim: { id: string }) => claim.id === claimId);
    expect(rejected.status).toBe('REJECTED');
    expect(rejected.rejectionReason).toContain('do not match');

    const collection = await api(`/claims/${claimId}/collection-details`, claimant);
    expect(collection.status).toBe(404);
    const unrelatedCollection = await api(`/claims/${claimId}/collection-details`, unrelatedUser);
    expect(unrelatedCollection.status).toBe(404);

    // A rejected claim is no longer active, so the same claimant may submit again.
    const retry = await api('/claims', claimant, 'POST', {
      reportId,
      ownershipEvidence: 'I can provide a second identifying detail matching the underside marking.'
    });
    expect(retry.status).toBe(201);
  });

  it('allows only one simultaneous active submission for the same claimant and found report', async () => {
    const owner = await createIdentity();
    const claimant = await createIdentity();
    const reportId = await createFoundReport(owner.id);
    const body = {
      reportId,
      ownershipEvidence: 'There is a unique engraved code hidden beneath the rubber panel.'
    };

    const responses = await Promise.all([
      api('/claims', claimant, 'POST', body),
      api('/claims', claimant, 'POST', body)
    ]);
    const statuses = responses.map(response => response.status).sort();
    expect(statuses).toEqual([201, 409]);

    const count = await prisma.claim.count({ where: { reportId, claimantId: claimant.id, status: { in: ['PENDING', 'VERIFIED'] } } });
    expect(count).toBe(1);
  });
});
