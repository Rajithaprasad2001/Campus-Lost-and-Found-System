/**
 * Registration without an email provider (local development): the verification
 * link is printed to the backend terminal, and the success message says so.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// Must run before the app (and its env module) is imported.
vi.hoisted(() => {
  process.env.EMAIL_PROVIDER = 'none';
  delete process.env.SMTP_HOST;
});

import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { app } from '../src/app.js';
import { prisma } from '../src/lib/db.js';

let server: Server;
let baseUrl = '';

beforeAll(async () => {
  await new Promise<void>(resolve => {
    server = app.listen(0, '127.0.0.1', () => { baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`; resolve(); });
  });
});

afterAll(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  await prisma.user.deleteMany({ where: { email: { startsWith: 'devhint-' } } });
  await prisma.$disconnect();
});

describe('registration without an email provider (development)', () => {
  it('mentions that the verification link is printed in the backend terminal', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const email = `devhint-${randomUUID()}@engug.ruh.ac.lk`;
    const response = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'Dev Hint Student', email, password: 'Correct-Horse-2026' })
    });
    expect(response.status).toBe(201);
    const { message } = await response.json() as { message: string };
    expect(message).toMatch(/printed in the backend terminal/);
    expect(log.mock.calls.some(([line]) => String(line).includes('/verify?token='))).toBe(true);
    log.mockRestore();
  });
});
