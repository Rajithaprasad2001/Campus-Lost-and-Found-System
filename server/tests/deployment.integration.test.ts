/**
 * Requirement 4 integration tests: images stored in PostgreSQL, upload limits,
 * health endpoints and the origin allowlist. Uses the test PostgreSQL database.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { app } from '../src/app.js';
import { prisma } from '../src/lib/db.js';
import { signSession } from '../src/lib/auth.js';
import { allowedOrigins, env } from '../src/lib/env.js';
import { assertWithinStorageBudget } from '../src/services/imageStore.js';

let server: Server;
let baseUrl = '';
const userIds: string[] = [];
const reportIds: string[] = [];
let categoryId: number;
let locationId: number;

// Minimal byte sequence with a valid JPEG signature (server checks magic bytes).
const jpeg = (size: number) => {
  const bytes = Buffer.alloc(size, 7);
  bytes[0] = 0xff; bytes[1] = 0xd8; bytes[2] = 0xff;
  return bytes;
};

async function createUser() {
  const id = randomUUID();
  await prisma.user.create({ data: { id, fullName: 'Deploy Test User', email: `deploy-${id}@engug.ruh.ac.lk`, passwordHash: 'x', emailVerifiedAt: new Date() } });
  userIds.push(id);
  return { id, cookie: `clfr_session=${signSession(id, 0)}` };
}

async function createReport(ownerId: string, status: 'PENDING_REVIEW' | 'APPROVED' = 'PENDING_REVIEW') {
  const report = await prisma.report.create({
    data: { reporterId: ownerId, reportType: 'FOUND', categoryId, locationId, title: `Deploy Test ${randomUUID()}`, publicDescription: 'Deployment integration test item.', eventDate: new Date('2026-12-01T00:00:00.000Z'), status },
    select: { id: true }
  });
  reportIds.push(report.id);
  return report.id;
}

function upload(reportId: string, cookie: string, bytes: Buffer) {
  const form = new FormData();
  form.append('image', new Blob([bytes], { type: 'image/jpeg' }), 'photo.jpg');
  return fetch(`${baseUrl}/api/v1/reports/${reportId}/images`, { method: 'POST', headers: { Cookie: cookie }, body: form });
}

beforeAll(async () => {
  categoryId = (await prisma.itemCategory.create({ data: { name: `Deploy Category ${randomUUID()}` } })).id;
  locationId = (await prisma.campusLocation.create({ data: { name: `Deploy Location ${randomUUID()}` } })).id;
  await new Promise<void>(resolve => {
    server = app.listen(0, '127.0.0.1', () => { baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`; resolve(); });
  });
});

afterAll(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  await prisma.report.deleteMany({ where: { id: { in: reportIds } } }); // images cascade
  await prisma.auditEvent.deleteMany({ where: { actorId: { in: userIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.itemCategory.deleteMany({ where: { id: categoryId } });
  await prisma.campusLocation.deleteMany({ where: { id: locationId } });
  await prisma.$disconnect();
});

describe('Requirement 4: images stored in PostgreSQL', () => {
  it('stores uploaded bytes in the database and serves them to the owner and, once approved, publicly', async () => {
    const owner = await createUser();
    const reportId = await createReport(owner.id);
    const bytes = jpeg(2048);

    const response = await upload(reportId, owner.cookie, bytes);
    expect(response.status).toBe(201);
    const imageId = (await response.json()).data.image.id as string;
    const row = await prisma.reportImage.findUnique({ where: { id: imageId } });
    expect(row!.sizeBytes).toBe(2048);
    expect(Buffer.from(row!.data!).equals(bytes)).toBe(true);

    const own = await fetch(`${baseUrl}/api/v1/reports/${reportId}/images/${imageId}`, { headers: { Cookie: owner.cookie } });
    expect(own.status).toBe(200);
    expect(own.headers.get('content-type')).toBe('image/jpeg');
    expect(Buffer.from(await own.arrayBuffer()).equals(bytes)).toBe(true);

    // Not public while pending review.
    expect((await fetch(`${baseUrl}/api/v1/public/reports/${reportId}/images/${imageId}`)).status).toBe(404);
    await prisma.report.update({ where: { id: reportId }, data: { status: 'APPROVED' } });
    const publicResponse = await fetch(`${baseUrl}/api/v1/public/reports/${reportId}/images/${imageId}`);
    expect(publicResponse.status).toBe(200);
    expect(Buffer.from(await publicResponse.arrayBuffer()).equals(bytes)).toBe(true);
  });

  it('never returns image bytes in report listings', async () => {
    const owner = await createUser();
    const reportId = await createReport(owner.id);
    expect((await upload(reportId, owner.cookie, jpeg(512))).status).toBe(201);
    const mine = await (await fetch(`${baseUrl}/api/v1/reports/mine`, { headers: { Cookie: owner.cookie } })).json();
    const report = mine.data.reports.find((r: { id: string }) => r.id === reportId);
    expect(report.images).toHaveLength(1);
    expect(report.images[0]).not.toHaveProperty('data');
  });

  it('rejects images larger than MAX_IMAGE_BYTES (default 1 MB) and non-images', async () => {
    const owner = await createUser();
    const reportId = await createReport(owner.id);
    expect(env.MAX_IMAGE_BYTES).toBe(1024 * 1024);
    const tooBig = await upload(reportId, owner.cookie, jpeg(env.MAX_IMAGE_BYTES + 1));
    expect(tooBig.status).toBe(400);
    expect((await tooBig.json()).message).toBe('Image exceeds 1 MB.');
    const notImage = await upload(reportId, owner.cookie, Buffer.from('not an image at all'));
    expect(notImage.status).toBe(400);
    expect(await prisma.reportImage.count({ where: { reportId } })).toBe(0);
  });

  it('refuses uploads once the total image storage budget would be exceeded', async () => {
    await expect(assertWithinStorageBudget(1024)).resolves.toBeUndefined();
    await expect(assertWithinStorageBudget(env.IMAGE_STORAGE_BUDGET_MB * 1024 * 1024 + 1)).rejects.toMatchObject({ status: 507 });
  });
});

describe('Requirement 4: health and origin checks', () => {
  it('exposes liveness (no DB) and readiness (DB) health endpoints', async () => {
    for (const path of ['/api/v1/health', '/api/health']) {
      const body = await (await fetch(`${baseUrl}${path}`)).json();
      expect(body.data).toMatchObject({ status: 'ok', version: 'dev' });
    }
    const db = await fetch(`${baseUrl}/api/v1/health/db`);
    expect(db.status).toBe(200);
    expect((await db.json()).data).toMatchObject({ database: 'connected' });
  });

  it('allows CLIENT_URL (and localhost dev origins outside production) but rejects other origins', async () => {
    expect(allowedOrigins).toContain(env.CLIENT_URL);
    expect(allowedOrigins).toContain('http://localhost:5173');
    const preflight = await fetch(`${baseUrl}/api/v1/auth/login`, { method: 'OPTIONS', headers: { Origin: env.CLIENT_URL, 'Access-Control-Request-Method': 'POST' } });
    expect(preflight.headers.get('access-control-allow-origin')).toBe(env.CLIENT_URL);
    expect(preflight.headers.get('access-control-allow-credentials')).toBe('true');
    const evilPreflight = await fetch(`${baseUrl}/api/v1/auth/login`, { method: 'OPTIONS', headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' } });
    expect(evilPreflight.headers.get('access-control-allow-origin')).toBeNull();
    const evilWrite = await fetch(`${baseUrl}/api/v1/auth/login`, { method: 'POST', headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: '{}' });
    expect(evilWrite.status).toBe(403);
  });
});
