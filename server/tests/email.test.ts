/**
 * Email provider unit tests. The Brevo HTTP call is mocked: no network access.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BREVO_SEND_URL, EmailDeliveryError, sendEmail, type EmailConfig } from '../src/services/email.js';

const API_KEY = 'xkeysib-test-key-never-log-me';
const brevo: EmailConfig = { provider: 'brevo', brevoApiKey: API_KEY, fromAddress: 'noreply@example.org', fromName: 'Campus Lost & Found', timeoutMs: 1000 };
const message = { to: 'student@engug.ruh.ac.lk', subject: 'Verify your email', text: 'Secret link https://example.org/verify?token=abc123' };

const jsonResponse = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const logged = (spy: ReturnType<typeof vi.spyOn>) => spy.mock.calls.flat().map(String).join('\n');

afterEach(() => vi.restoreAllMocks());

describe('sendEmail via Brevo', () => {
  it('posts the message to the Brevo API with the api-key header', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(201, { messageId: '<id@smtp-relay.brevo.com>' }));
    await sendEmail(message, brevo, fetchMock as unknown as typeof fetch);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(BREVO_SEND_URL);
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['api-key']).toBe(API_KEY);
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(init.body))).toEqual({
      sender: { email: 'noreply@example.org', name: 'Campus Lost & Found' },
      to: [{ email: message.to }],
      subject: message.subject,
      textContent: message.text
    });
  });

  it('throws on a 4xx response and logs only the status and Brevo error code', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fetchMock = vi.fn(async () => jsonResponse(401, { code: 'unauthorized', message: `Key not found: ${API_KEY}` }));

    const failure = await sendEmail(message, brevo, fetchMock as unknown as typeof fetch).catch(error => error);
    expect(failure).toBeInstanceOf(EmailDeliveryError);
    expect(failure).toMatchObject({ provider: 'brevo', reason: 'rejected', status: 401 });

    const output = logged(errors);
    expect(output).toContain('status=401');
    expect(output).toContain('code=unauthorized');
    for (const secret of [API_KEY, message.to, message.text, 'abc123']) expect(output).not.toContain(secret);
    expect(failure.message).not.toContain(API_KEY);
  });

  it('times out when Brevo does not answer', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // Never resolves on its own; only the abort signal ends it.
    const fetchMock = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init.signal!.addEventListener('abort', () => reject(init.signal!.reason));
    }));

    const started = Date.now();
    const failure = await sendEmail(message, { ...brevo, timeoutMs: 100 }, fetchMock as unknown as typeof fetch).catch(error => error);
    expect(failure).toMatchObject({ provider: 'brevo', reason: 'timeout' });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(logged(errors)).toContain('timeout');
    expect(logged(errors)).not.toContain(API_KEY);
  });

  it('reports a network error without leaking details', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fetchMock = vi.fn(async () => { throw new TypeError(`fetch failed for ${API_KEY}`); });
    await expect(sendEmail(message, brevo, fetchMock as unknown as typeof fetch)).rejects.toMatchObject({ reason: 'network' });
    expect(logged(errors)).not.toContain(API_KEY);
  });

  it('refuses to send without an API key or sender, and without a provider', async () => {
    const fetchMock = vi.fn();
    await expect(sendEmail(message, { ...brevo, brevoApiKey: undefined }, fetchMock as unknown as typeof fetch)).rejects.toMatchObject({ reason: 'not_configured' });
    await expect(sendEmail(message, { ...brevo, fromAddress: undefined }, fetchMock as unknown as typeof fetch)).rejects.toMatchObject({ reason: 'not_configured' });
    await expect(sendEmail(message, { ...brevo, provider: 'none' }, fetchMock as unknown as typeof fetch)).rejects.toMatchObject({ provider: 'none', reason: 'not_configured' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
