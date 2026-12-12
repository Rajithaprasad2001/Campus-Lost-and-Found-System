/**
 * Claim approval flow integration tests (Requirements 1-3).
 * Uses the PostgreSQL database configured for the test run (CI applies
 * Prisma migrations first). Creates and removes its own temporary data.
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
const categoryName = `Approval Test Category ${randomUUID()}`;
const locationName = `Approval Test Location ${randomUUID()}`;
let categoryId: number;
let locationId: number;

async function createIdentity(role: Role = Role.USER): Promise<Identity> {
  const id = randomUUID();
  await prisma.user.create({
    data: {
      id,
      fullName: role === Role.ADMIN ? `Approval Admin ${id.slice(0, 4)}` : `Approval User ${id.slice(0, 4)}`,
      email: `approval-${id}@engug.ruh.ac.lk`,
      passwordHash: 'test-only-password-hash',
      role,
      emailVerifiedAt: new Date()
    }
  });
  userIds.push(id);
  return { id, cookie: `clfr_session=${signSession(id, 0)}` };
}

async function createFoundItem(ownerId: string) {
  const title = `Approval Test Item ${randomUUID()}`;
  const report = await prisma.report.create({
    data: {
      reporterId: ownerId,
      reportType: 'FOUND',
      categoryId,
      locationId,
      title,
      publicDescription: 'A found item used only by the claim approval integration suite.',
      eventDate: new Date('2026-12-01T00:00:00.000Z'),
      status: 'APPROVED',
      privateDetails: { create: { secretAttributes: 'Blue sticker under the battery cover.', storageLocation: 'Security desk 1', finderContact: 'Duty officer' } }
    },
    select: { id: true }
  });
  reportIds.push(report.id);
  return { id: report.id, title };
}

async function api(path: string, identity?: Identity, method = 'GET', body?: unknown) {
  const headers: Record<string, string> = {};
  if (identity) headers.Cookie = identity.cookie;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return fetch(`${baseUrl}/api/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

async function submitClaim(claimant: Identity, reportId: string) {
  const response = await api('/claims', claimant, 'POST', {
    reportId,
    ownershipEvidence: 'There is a blue sticker under the battery cover with my initials on it.'
  });
  expect(response.status).toBe(201);
  return (await response.json()).data.claim.id as string;
}

async function verifyClaim(admin: Identity, claimId: string) {
  const response = await api(`/admin/claims/${claimId}/verify`, admin, 'POST', { verificationNote: 'Compared evidence with the private sticker record.' });
  expect(response.status).toBe(200);
}

async function publicListContains(title: string) {
  const response = await api(`/public/reports?q=${encodeURIComponent(title)}`);
  expect(response.status).toBe(200);
  return ((await response.json()).data.reports as Array<{ title: string }>).some(report => report.title === title);
}

beforeAll(async () => {
  await prisma.$connect();
  categoryId = (await prisma.itemCategory.create({ data: { name: categoryName } })).id;
  locationId = (await prisma.campusLocation.create({ data: { name: locationName } })).id;
  await new Promise<void>(resolve => {
    server = app.listen(0, '127.0.0.1', () => {
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  if (reportIds.length) {
    // Clear the approved-claim pointer first so claims can be removed.
    await prisma.report.updateMany({ where: { id: { in: reportIds } }, data: { approvedClaimId: null } });
    const claimIds = (await prisma.claim.findMany({ where: { reportId: { in: reportIds } }, select: { id: true } })).map(claim => claim.id);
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
  await prisma.itemCategory.deleteMany({ where: { id: categoryId } });
  await prisma.campusLocation.deleteMany({ where: { id: locationId } });
  await prisma.$disconnect();
});

describe('Requirement 1: approved/claimed items are soft-hidden from public views', () => {
  it('hides a claimed item from home, listings, search and detail, but admins still see it with full history', async () => {
    const owner = await createIdentity();
    const winner = await createIdentity();
    const admin = await createIdentity(Role.ADMIN);
    const item = await createFoundItem(owner.id);

    // Visible while available.
    expect(await publicListContains(item.title)).toBe(true);
    expect((await api(`/public/reports/${item.id}`)).status).toBe(200);

    const claimId = await submitClaim(winner, item.id);
    await verifyClaim(admin, claimId);
    expect((await api(`/admin/claims/${claimId}/approve`, admin, 'POST', {})).status).toBe(200);

    // Home / listing (no filter), FOUND listing, keyword search and detail all hide it.
    const home = await api('/public/reports');
    expect(((await home.json()).data.reports as Array<{ id: string }>).some(report => report.id === item.id)).toBe(false);
    const foundListing = await api('/public/reports?reportType=FOUND&categoryId=' + categoryId);
    expect((await foundListing.json()).data.reports).toEqual([]);
    expect(await publicListContains(item.title)).toBe(false);
    expect((await api(`/public/reports/${item.id}`)).status).toBe(404);

    // Never deleted; claimed metadata is recorded.
    const row = await prisma.report.findUnique({ where: { id: item.id } });
    expect(row).not.toBeNull();
    expect(row!.status).toBe('CLOSED');
    expect(row!.claimedById).toBe(winner.id);
    expect(row!.approvedClaimId).toBe(claimId);
    expect(row!.claimedAt).toBeInstanceOf(Date);

    // Admin list filters.
    const claimedList = await (await api(`/admin/items?availability=claimed&q=${encodeURIComponent(item.title)}`, admin)).json();
    expect(claimedList.data.items).toHaveLength(1);
    expect(claimedList.data.items[0]).toMatchObject({ id: item.id, availability: 'claimed', approvedClaimId: claimId, claimedBy: { id: winner.id } });
    expect(claimedList.data.counts).toMatchObject({ all: 1, available: 0, claimed: 1 });
    const availableList = await (await api(`/admin/items?availability=available&q=${encodeURIComponent(item.title)}`, admin)).json();
    expect(availableList.data.items).toHaveLength(0);
    const allList = await (await api(`/admin/items?availability=all&q=${encodeURIComponent(item.title)}`, admin)).json();
    expect(allList.data.items).toHaveLength(1);

    // Admin detail: full claim history with decider + audit trail.
    const detail = await (await api(`/admin/items/${item.id}`, admin)).json();
    expect(detail.data.item.availability).toBe('claimed');
    expect(detail.data.item.claims).toHaveLength(1);
    expect(detail.data.item.claims[0]).toMatchObject({ id: claimId, status: 'APPROVED', decidedBy: { id: admin.id }, claimant: { id: winner.id } });
    expect(detail.data.auditTrail.map((event: { action: string }) => event.action)).toEqual(['CLAIM_SUBMITTED', 'CLAIM_VERIFIED', 'CLAIM_APPROVED']);
  });

  it('keeps the admin item endpoints admin-only', async () => {
    const user = await createIdentity();
    expect((await api('/admin/items', user)).status).toBe(403);
    expect((await api('/admin/items')).status).toBe(401);
  });

  it('records who rejected a claim', async () => {
    const owner = await createIdentity();
    const claimant = await createIdentity();
    const admin = await createIdentity(Role.ADMIN);
    const item = await createFoundItem(owner.id);
    const claimId = await submitClaim(claimant, item.id);
    expect((await api(`/admin/claims/${claimId}/reject`, admin, 'POST', { reason: 'Evidence does not match.' })).status).toBe(200);
    const claim = await prisma.claim.findUnique({ where: { id: claimId } });
    expect(claim).toMatchObject({ status: 'REJECTED', decidedById: admin.id });
    expect(claim!.decidedAt).toBeInstanceOf(Date);
  });
});
