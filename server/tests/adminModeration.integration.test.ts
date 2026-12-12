/**
 * Admin moderation integration tests: Remove / Restore posts (Issue 1) and
 * resolving LOST reports (Issue 2). Uses the PostgreSQL test database and
 * cleans up its own data.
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
let categoryId: number;
let locationId: number;

async function createIdentity(role: Role = Role.USER): Promise<Identity> {
  const id = randomUUID();
  await prisma.user.create({ data: { id, fullName: `Moderation ${role} ${id.slice(0, 4)}`, email: `moderation-${id}@engug.ruh.ac.lk`, passwordHash: 'x', role, emailVerifiedAt: new Date() } });
  userIds.push(id);
  return { id, cookie: `clfr_session=${signSession(id, 0)}` };
}

async function createReport(ownerId: string, reportType: 'LOST' | 'FOUND', status: 'APPROVED' | 'PENDING_REVIEW' = 'APPROVED') {
  const title = `Moderation Test ${reportType} ${randomUUID()}`;
  const report = await prisma.report.create({
    data: { reporterId: ownerId, reportType, categoryId, locationId, title, publicDescription: 'Moderation integration test report.', eventDate: new Date('2026-12-01T00:00:00.000Z'), status },
    select: { id: true }
  });
  reportIds.push(report.id);
  return { id: report.id, title };
}

const seedClaim = async (claimantId: string, reportId: string, status: 'PENDING' | 'VERIFIED' | 'APPROVED' = 'PENDING') =>
  (await prisma.claim.create({ data: { reportId, claimantId, ownershipEvidence: 'Seeded evidence for moderation tests.', status }, select: { id: true } })).id;

async function api(path: string, identity?: Identity, method = 'GET', body?: unknown) {
  const headers: Record<string, string> = {};
  if (identity) headers.Cookie = identity.cookie;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return fetch(`${baseUrl}/api/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

async function isPublic(report: { id: string; title: string }) {
  const list = await (await api(`/public/reports?q=${encodeURIComponent(report.title)}`)).json();
  const listed = (list.data.reports as Array<{ id: string }>).some(r => r.id === report.id);
  const detail = (await api(`/public/reports/${report.id}`)).status;
  expect(listed).toBe(detail === 200); // list and detail must agree
  return listed;
}

beforeAll(async () => {
  categoryId = (await prisma.itemCategory.create({ data: { name: `Moderation Category ${randomUUID()}` } })).id;
  locationId = (await prisma.campusLocation.create({ data: { name: `Moderation Location ${randomUUID()}` } })).id;
  await new Promise<void>(resolve => {
    server = app.listen(0, '127.0.0.1', () => { baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`; resolve(); });
  });
});

afterAll(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  await prisma.report.updateMany({ where: { id: { in: reportIds } }, data: { approvedClaimId: null } });
  const claimIds = (await prisma.claim.findMany({ where: { reportId: { in: reportIds } }, select: { id: true } })).map(c => c.id);
  await prisma.auditEvent.deleteMany({ where: { OR: [{ entityId: { in: [...claimIds, ...reportIds] } }, { actorId: { in: userIds } }] } });
  await prisma.claim.deleteMany({ where: { id: { in: claimIds } } });
  // Clear self-references before deleting the reports.
  await prisma.$executeRawUnsafe(`UPDATE "Report" SET "matchedReportId" = NULL WHERE "id" = ANY($1::text[])`, reportIds).catch(() => undefined);
  await prisma.report.deleteMany({ where: { id: { in: reportIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.itemCategory.deleteMany({ where: { id: categoryId } });
  await prisma.campusLocation.deleteMany({ where: { id: locationId } });
  await prisma.$disconnect();
});

describe('Issue 1: admin Remove post (soft delete) and Restore', () => {
  it('removing a FOUND item hides it from every public view and auto-rejects its active claims', async () => {
    const owner = await createIdentity();
    const [a, b, c] = [await createIdentity(), await createIdentity(), await createIdentity()];
    const admin = await createIdentity(Role.ADMIN);
    const item = await createReport(owner.id, 'FOUND');
    const pending = await seedClaim(a.id, item.id, 'PENDING');
    const verified = await seedClaim(b.id, item.id, 'VERIFIED');
    expect(await isPublic(item)).toBe(true);

    const response = await api(`/admin/reports/${item.id}/remove`, admin, 'POST', { reason: 'Duplicate of another post.' });
    expect(response.status).toBe(200);
    expect((await response.json()).data.rejectedClaims).toBe(2);

    expect(await isPublic(item)).toBe(false);
    const home = await (await api('/public/reports')).json();
    expect((home.data.reports as Array<{ id: string }>).some(r => r.id === item.id)).toBe(false);

    // Never hard-deleted; who/why/previous status recorded.
    const row = await prisma.report.findUnique({ where: { id: item.id } });
    expect(row).toMatchObject({ status: 'REMOVED', statusBeforeRemoval: 'APPROVED', removedById: admin.id, removalReason: 'Duplicate of another post.' });
    for (const claimId of [pending, verified]) {
      expect(await prisma.claim.findUnique({ where: { id: claimId } })).toMatchObject({ status: 'REJECTED', rejectionReason: 'Post removed by admin', decidedById: admin.id });
    }

    // New claims, verify and approve on a removed post are refused.
    const lateClaim = await api('/claims', c, 'POST', { reportId: item.id, ownershipEvidence: 'Evidence submitted after the post was removed.' });
    expect(lateClaim.status).toBe(404);
    await prisma.claim.update({ where: { id: verified }, data: { status: 'VERIFIED' } });
    const approve = await api(`/admin/claims/${verified}/approve`, admin, 'POST', {});
    expect(approve.status).toBe(409);
    expect((await approve.json()).code).toBe('ITEM_REMOVED');
    await prisma.claim.update({ where: { id: verified }, data: { status: 'REJECTED' } });

    // Admin list filter + history.
    const removedList = await (await api(`/admin/items?status=removed&q=${encodeURIComponent(item.title)}`, admin)).json();
    expect(removedList.data.items).toHaveLength(1);
    expect(removedList.data.items[0]).toMatchObject({ id: item.id, state: 'removed' });
    expect(removedList.data.counts).toMatchObject({ removed: 1, active: 0 });
    const detail = await (await api(`/admin/items/${item.id}`, admin)).json();
    expect(detail.data.item).toMatchObject({ state: 'removed', removedBy: { id: admin.id }, removalReason: 'Duplicate of another post.' });
    expect(detail.data.itemEvents.map((e: { action: string }) => e.action)).toContain('REPORT_REMOVED');
    const review = await (await api(`/admin/claims/${pending}`, admin)).json();
    expect(review.data.claim).toMatchObject({ itemRemoved: true, report: { removalReason: 'Duplicate of another post.' } });
  });

  it('restore returns the post to its previous status and makes it public again', async () => {
    const owner = await createIdentity();
    const admin = await createIdentity(Role.ADMIN);
    const item = await createReport(owner.id, 'FOUND');
    expect((await api(`/admin/reports/${item.id}/remove`, admin, 'POST', {})).status).toBe(200);
    expect((await prisma.report.findUnique({ where: { id: item.id } }))!.removalReason).toBeNull();
    expect(await isPublic(item)).toBe(false);

    const restore = await api(`/admin/reports/${item.id}/restore`, admin, 'POST', {});
    expect(restore.status).toBe(200);
    expect((await restore.json()).data.status).toBe('APPROVED');
    expect(await isPublic(item)).toBe(true);
    expect(await prisma.report.findUnique({ where: { id: item.id } })).toMatchObject({ status: 'APPROVED', statusBeforeRemoval: null, removedById: null, removedAt: null });

    const events = await prisma.auditEvent.findMany({ where: { entityType: 'REPORT', entityId: item.id }, orderBy: { occurredAt: 'asc' } });
    expect(events.map(e => [e.action, e.actorId])).toEqual([['REPORT_REMOVED', admin.id], ['REPORT_RESTORED', admin.id]]);
    // Restoring something that is not removed is refused.
    expect((await api(`/admin/reports/${item.id}/restore`, admin, 'POST', {})).status).toBe(409);
  });

  it('removes a pending LOST report and restores it back to PENDING_REVIEW', async () => {
    const owner = await createIdentity();
    const admin = await createIdentity(Role.ADMIN);
    const report = await createReport(owner.id, 'LOST', 'PENDING_REVIEW');
    expect((await api(`/admin/reports/${report.id}/remove`, admin, 'POST', { reason: 'Spam' })).status).toBe(200);
    expect((await api(`/admin/reports/${report.id}/remove`, admin, 'POST', {})).status).toBe(409); // already removed
    expect((await api(`/admin/reports/${report.id}/restore`, admin, 'POST', {})).status).toBe(200);
    expect((await prisma.report.findUnique({ where: { id: report.id } }))!.status).toBe('PENDING_REVIEW');
  });

  it('blocks removing an item that already has an approved claim', async () => {
    const owner = await createIdentity();
    const winner = await createIdentity();
    const admin = await createIdentity(Role.ADMIN);
    const item = await createReport(owner.id, 'FOUND');
    await seedClaim(winner.id, item.id, 'APPROVED');
    await prisma.report.update({ where: { id: item.id }, data: { status: 'CLOSED' } });
    const response = await api(`/admin/reports/${item.id}/remove`, admin, 'POST', {});
    expect(response.status).toBe(409);
    expect((await prisma.report.findUnique({ where: { id: item.id } }))!.status).toBe('CLOSED');
  });

  it('non-admins cannot remove or restore posts', async () => {
    const owner = await createIdentity();
    const other = await createIdentity();
    const admin = await createIdentity(Role.ADMIN);
    const item = await createReport(owner.id, 'FOUND');
    for (const actor of [owner, other]) {
      expect((await api(`/admin/reports/${item.id}/remove`, actor, 'POST', {})).status).toBe(403);
    }
    expect((await api(`/admin/reports/${item.id}/remove`, undefined, 'POST', {})).status).toBe(401);
    expect((await api(`/admin/reports/${item.id}/remove`, admin, 'POST', {})).status).toBe(200);
    expect((await api(`/admin/reports/${item.id}/restore`, owner, 'POST', {})).status).toBe(403);
    expect((await prisma.report.findUnique({ where: { id: item.id } }))!.status).toBe('REMOVED');
    expect((await api('/admin/reports/' + randomUUID() + '/remove', admin, 'POST', {})).status).toBe(404);
  });
});

describe('Issue 2: mark a LOST report as found / returned', () => {
  it('hides the LOST report from public views, lists it under Resolved, and shows the reporter the new status', async () => {
    const owner = await createIdentity();
    const admin = await createIdentity(Role.ADMIN);
    const lost = await createReport(owner.id, 'LOST');
    expect(await isPublic(lost)).toBe(true);

    const response = await api(`/admin/reports/${lost.id}/resolve`, admin, 'POST', { note: 'Returned to the owner at the security desk.' });
    expect(response.status).toBe(200);
    expect(await isPublic(lost)).toBe(false);

    const row = await prisma.report.findUnique({ where: { id: lost.id } });
    expect(row).toMatchObject({ status: 'CLOSED', resolvedById: admin.id, resolutionNote: 'Returned to the owner at the security desk.', matchedReportId: null });
    expect(row!.resolvedAt).toBeInstanceOf(Date);

    const resolved = await (await api(`/admin/items?type=lost&status=resolved&q=${encodeURIComponent(lost.title)}`, admin)).json();
    expect(resolved.data.items).toHaveLength(1);
    expect(resolved.data.items[0]).toMatchObject({ id: lost.id, reportType: 'LOST', state: 'resolved' });
    expect(resolved.data.counts).toMatchObject({ resolved: 1, active: 0 });
    const foundOnly = await (await api(`/admin/items?type=found&q=${encodeURIComponent(lost.title)}`, admin)).json();
    expect(foundOnly.data.items).toHaveLength(0);

    const detail = await (await api(`/admin/items/${lost.id}`, admin)).json();
    expect(detail.data.item).toMatchObject({ state: 'resolved', resolvedBy: { id: admin.id } });
    expect(detail.data.itemEvents.map((e: { action: string }) => e.action)).toContain('REPORT_RESOLVED');

    // The reporter sees the resolution on My Reports and on the report page.
    const mine = await (await api('/reports/mine', owner)).json();
    expect(mine.data.reports.find((r: { id: string }) => r.id === lost.id)).toMatchObject({ status: 'CLOSED', resolutionNote: 'Returned to the owner at the security desk.' });
    expect((await (await api(`/reports/${lost.id}`, owner)).json()).data.report.resolvedAt).toBeTruthy();

    // Already resolved -> 409.
    expect((await api(`/admin/reports/${lost.id}/resolve`, admin, 'POST', {})).status).toBe(409);
  });

  it('links to a FOUND report and closes both when requested, rejecting the FOUND report\'s active claims', async () => {
    const owner = await createIdentity();
    const finder = await createIdentity();
    const claimant = await createIdentity();
    const admin = await createIdentity(Role.ADMIN);
    const lost = await createReport(owner.id, 'LOST');
    const found = await createReport(finder.id, 'FOUND');
    const claimId = await seedClaim(claimant.id, found.id, 'PENDING');

    const response = await api(`/admin/reports/${lost.id}/resolve`, admin, 'POST', { note: 'Owner identified the bottle.', matchedReportId: found.id, closeMatched: true });
    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({ closedMatched: true, rejectedClaims: 1 });

    expect(await prisma.report.findUnique({ where: { id: lost.id } })).toMatchObject({ status: 'CLOSED', matchedReportId: found.id });
    expect(await prisma.report.findUnique({ where: { id: found.id } })).toMatchObject({ status: 'CLOSED', matchedReportId: lost.id, resolvedById: admin.id });
    expect(await prisma.claim.findUnique({ where: { id: claimId } })).toMatchObject({ status: 'REJECTED', rejectionReason: 'Item returned to its owner (matched lost report)' });
    expect(await isPublic(lost)).toBe(false);
    expect(await isPublic(found)).toBe(false);
    const foundEvents = await prisma.auditEvent.findMany({ where: { entityType: 'REPORT', entityId: found.id } });
    expect(foundEvents.map(e => e.action)).toEqual(['REPORT_RESOLVED']);
    const detail = await (await api(`/admin/items/${found.id}`, admin)).json();
    expect(detail.data.item.matchedReport).toMatchObject({ id: lost.id, reportType: 'LOST' });
  });

  it('links to a FOUND report without closing it when closeMatched is false', async () => {
    const owner = await createIdentity();
    const finder = await createIdentity();
    const admin = await createIdentity(Role.ADMIN);
    const lost = await createReport(owner.id, 'LOST');
    const found = await createReport(finder.id, 'FOUND');
    expect((await api(`/admin/reports/${lost.id}/resolve`, admin, 'POST', { matchedReportId: found.id })).status).toBe(200);
    expect(await prisma.report.findUnique({ where: { id: lost.id } })).toMatchObject({ status: 'CLOSED', matchedReportId: found.id, resolutionNote: null });
    expect(await prisma.report.findUnique({ where: { id: found.id } })).toMatchObject({ status: 'APPROVED', matchedReportId: null });
    expect(await isPublic(found)).toBe(true);
  });

  it('validates the request and is admin only', async () => {
    const owner = await createIdentity();
    const admin = await createIdentity(Role.ADMIN);
    const found = await createReport(owner.id, 'FOUND');
    const pendingLost = await createReport(owner.id, 'LOST', 'PENDING_REVIEW');
    const lost = await createReport(owner.id, 'LOST');
    const otherLost = await createReport(owner.id, 'LOST');
    const claimedFound = await createReport(owner.id, 'FOUND');
    await prisma.report.update({ where: { id: claimedFound.id }, data: { status: 'CLOSED' } });

    expect((await api(`/admin/reports/${found.id}/resolve`, admin, 'POST', {})).status).toBe(409);       // FOUND uses claims
    expect((await api(`/admin/reports/${pendingLost.id}/resolve`, admin, 'POST', {})).status).toBe(409); // not approved yet
    expect((await api(`/admin/reports/${lost.id}/resolve`, admin, 'POST', { matchedReportId: otherLost.id })).status).toBe(400); // must be FOUND
    expect((await api(`/admin/reports/${lost.id}/resolve`, admin, 'POST', { matchedReportId: claimedFound.id, closeMatched: true })).status).toBe(409);
    expect((await api(`/admin/reports/${lost.id}/resolve`, admin, 'POST', { note: 'x'.repeat(1001) })).status).toBe(400);
    expect((await api(`/admin/reports/${lost.id}/resolve`, owner, 'POST', {})).status).toBe(403);
    expect((await api(`/admin/reports/${lost.id}/resolve`, undefined, 'POST', {})).status).toBe(401);
    expect((await prisma.report.findUnique({ where: { id: lost.id } }))!.status).toBe('APPROVED'); // nothing changed
  });
});
