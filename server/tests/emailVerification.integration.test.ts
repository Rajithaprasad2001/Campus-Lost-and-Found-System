/**
 * Registration and resend-verification with EMAIL_PROVIDER=brevo. Brevo's HTTP
 * API is mocked; everything else (routes, database, tokens) is real.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Must run before the app (and its env module) is imported.
vi.hoisted(() => {
  process.env.EMAIL_PROVIDER = 'brevo';
  process.env.BREVO_API_KEY = 'xkeysib-integration-test-key';
  process.env.EMAIL_FROM_ADDRESS = 'noreply@example.org';
  process.env.EMAIL_TIMEOUT_MS = '1000';
});

import { createHash, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { app } from '../src/app.js';
import { prisma } from '../src/lib/db.js';
import { BREVO_SEND_URL } from '../src/services/email.js';

let server: Server;
let baseUrl = '';
const realFetch = globalThis.fetch;
const brevo = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const accepted = () => Promise.resolve(new Response(JSON.stringify({ messageId: '<test@brevo>' }), { status: 201 }));
const rejected = () => Promise.resolve(new Response(JSON.stringify({ code: 'invalid_parameter', message: 'sender not valid' }), { status: 400 }));
const hangs = (_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
  init.signal!.addEventListener('abort', () => reject(init.signal!.reason));
});

const newEmail = () => `brevo-${randomUUID()}@engug.ruh.ac.lk`;
const post = (path: string, body: unknown) =>
  fetch(`${baseUrl}/api/v1/auth${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const register = (email: string) => post('/register', { fullName: 'Brevo Test Student', email, password: 'Correct-Horse-2026' });
const tokenFromLastEmail = () => {
  const body = JSON.parse(String(brevo.mock.calls.at(-1)![1].body)) as { textContent: string };
  return body.textContent.match(/token=([0-9a-f]{64})/)![1];
};
// Moves the account's tokens out of the resend cooldown window.
const backdateTokens = (email: string) =>
  prisma.emailVerificationToken.updateMany({ where: { user: { email } }, data: { createdAt: new Date(Date.now() - 5 * 60 * 1000) } });

beforeAll(async () => {
  vi.stubGlobal('fetch', (url: string | URL, init?: RequestInit) =>
    String(url) === BREVO_SEND_URL ? brevo(String(url), init!) : realFetch(url, init));
  await new Promise<void>(resolve => {
    server = app.listen(0, '127.0.0.1', () => { baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`; resolve(); });
  });
});

beforeEach(() => { brevo.mockReset(); brevo.mockImplementation(accepted); });

afterAll(async () => {
  vi.unstubAllGlobals();
  if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  await prisma.user.deleteMany({ where: { email: { startsWith: 'brevo-' } } });
  await prisma.$disconnect();
});

describe('registration with the Brevo provider', () => {
  it('sends the verification email through Brevo; the link verifies the account', async () => {
    const email = newEmail();
    const response = await register(email);
    expect(response.status).toBe(201);
    // The local-development hint only applies when the link is printed instead of sent.
    const { message } = await response.json() as { message: string };
    expect(message).toMatch(/^Account created\. Check your university email/);
    expect(message).not.toMatch(/backend terminal/);

    expect(brevo).toHaveBeenCalledTimes(1);
    const [, init] = brevo.mock.calls[0];
    expect((init.headers as Record<string, string>)['api-key']).toBe('xkeysib-integration-test-key');
    const sent = JSON.parse(String(init.body));
    expect(sent.to).toEqual([{ email }]);
    expect(sent.sender.email).toBe('noreply@example.org');

    // Unverified: login is refused with a code the client uses to offer "resend".
    const login = await post('/login', { email, password: 'Correct-Horse-2026' });
    expect(login.status).toBe(403);
    expect((await login.json()).code).toBe('EMAIL_NOT_VERIFIED');

    expect((await post('/verify', { token: tokenFromLastEmail() })).status).toBe(200);
    expect((await post('/login', { email, password: 'Correct-Horse-2026' })).status).toBe(200);
  });

  it('returns 502 and leaves no account behind when Brevo rejects the message (4xx)', async () => {
    brevo.mockImplementation(rejected);
    const email = newEmail();
    const response = await register(email);
    expect(response.status).toBe(502);
    const body = await response.json();
    expect(body.code).toBe('EMAIL_DELIVERY_FAILED');
    expect(body.message).toMatch(/account was not created/);
    expect(await prisma.user.findUnique({ where: { email } })).toBeNull();

    // The same address can register again once delivery works.
    brevo.mockImplementation(accepted);
    expect((await register(email)).status).toBe(201);
  });

  it('returns 502 and leaves no account behind when Brevo times out', async () => {
    brevo.mockImplementation(hangs);
    const email = newEmail();
    const response = await register(email);
    expect(response.status).toBe(502);
    expect((await response.json()).code).toBe('EMAIL_DELIVERY_FAILED');
    expect(await prisma.user.findUnique({ where: { email } })).toBeNull();
    expect(await prisma.emailVerificationToken.count({ where: { user: { email } } })).toBe(0);
  });

  it('points an unverified duplicate registration to "resend verification"', async () => {
    const email = newEmail();
    expect((await register(email)).status).toBe(201);
    const again = await register(email);
    expect(again.status).toBe(409);
    expect((await again.json()).code).toBe('EMAIL_NOT_VERIFIED');
  });
});

describe('resend verification', () => {
  it('sends a new link that replaces the old one, with a one-minute cooldown', async () => {
    const email = newEmail();
    expect((await register(email)).status).toBe(201);
    const firstToken = tokenFromLastEmail();

    // Within the cooldown: generic 200, nothing sent.
    brevo.mockClear();
    expect((await post('/resend-verification', { email })).status).toBe(200);
    expect(brevo).not.toHaveBeenCalled();

    await backdateTokens(email);
    expect((await post('/resend-verification', { email })).status).toBe(200);
    expect(brevo).toHaveBeenCalledTimes(1);
    const secondToken = tokenFromLastEmail();
    expect(secondToken).not.toBe(firstToken);

    expect((await post('/verify', { token: firstToken })).status).toBe(400);
    expect((await post('/verify', { token: secondToken })).status).toBe(200);

    // Verified accounts get the same generic answer and no email.
    brevo.mockClear();
    expect((await post('/resend-verification', { email })).status).toBe(200);
    expect(brevo).not.toHaveBeenCalled();
  });

  it('returns 502 when Brevo fails, and keeps the previous link working', async () => {
    const email = newEmail();
    expect((await register(email)).status).toBe(201);
    const firstToken = tokenFromLastEmail();
    await backdateTokens(email);

    brevo.mockImplementation(rejected);
    const response = await post('/resend-verification', { email });
    expect(response.status).toBe(502);
    expect((await response.json()).code).toBe('EMAIL_DELIVERY_FAILED');
    const tokens = await prisma.emailVerificationToken.findMany({ where: { user: { email } } });
    expect(tokens.map(token => token.tokenHash)).toEqual([createHash('sha256').update(firstToken).digest('hex')]);

    // Failed sends don't start the cooldown: the next try sends immediately.
    brevo.mockImplementation(accepted);
    expect((await post('/resend-verification', { email })).status).toBe(200);
    expect(brevo).toHaveBeenCalledTimes(3); // registration, failed resend, successful resend
    expect((await post('/verify', { token: firstToken })).status).toBe(400);
    expect((await post('/verify', { token: tokenFromLastEmail() })).status).toBe(200);
  });

  it('answers unknown addresses with the same generic message and sends nothing', async () => {
    const response = await post('/resend-verification', { email: newEmail() });
    expect(response.status).toBe(200);
    expect(brevo).not.toHaveBeenCalled();
  });
});
