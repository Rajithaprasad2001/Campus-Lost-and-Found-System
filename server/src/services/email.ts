import nodemailer from 'nodemailer';
import { emailProvider, env } from '../lib/env.js';

/**
 * Outgoing email. Production uses the Brevo HTTPS API, because Render Free blocks
 * outbound SMTP (ports 25/465/587). Local development and tests keep the SMTP path,
 * or no provider at all (the verification link is then printed to the terminal).
 *
 * Failures are logged with the provider, HTTP status and provider error code only:
 * never the API key, the recipient or the message body (it contains the token).
 */
export type EmailProvider = 'brevo' | 'smtp' | 'none';
export type EmailMessage = { to: string; subject: string; text: string };
export type EmailConfig = {
  provider: EmailProvider;
  brevoApiKey?: string;
  fromAddress?: string;
  fromName: string;
  timeoutMs: number;
  smtp?: { host: string; port: number; secure: boolean; user?: string; pass?: string; from?: string };
};

export const BREVO_SEND_URL = 'https://api.brevo.com/v3/smtp/email';

export class EmailDeliveryError extends Error {
  constructor(public provider: EmailProvider, public reason: 'timeout' | 'rejected' | 'network' | 'not_configured', public status?: number) {
    super(`Email delivery via ${provider} failed (${reason}${status ? ` ${status}` : ''}).`);
  }
}

async function sendWithBrevo(config: EmailConfig, message: EmailMessage, fetchImpl: typeof fetch) {
  if (!config.brevoApiKey || !config.fromAddress) throw new EmailDeliveryError('brevo', 'not_configured');
  let response: Response;
  try {
    response = await fetchImpl(BREVO_SEND_URL, {
      method: 'POST',
      headers: { 'api-key': config.brevoApiKey, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        sender: { email: config.fromAddress, name: config.fromName },
        to: [{ email: message.to }],
        subject: message.subject,
        textContent: message.text
      }),
      signal: AbortSignal.timeout(config.timeoutMs)
    });
  } catch (error) {
    const name = (error as Error)?.name;
    const reason = name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network';
    console.error(`[email] brevo request failed: ${reason}`);
    throw new EmailDeliveryError('brevo', reason);
  }
  if (!response.ok) {
    // Brevo error bodies look like {"code":"unauthorized","message":"..."}; log the code only.
    let code = 'unknown';
    try { code = String(((await response.json()) as { code?: unknown }).code ?? 'unknown').slice(0, 60); } catch { /* not JSON */ }
    console.error(`[email] brevo rejected the message: status=${response.status} code=${code}`);
    throw new EmailDeliveryError('brevo', 'rejected', response.status);
  }
}

async function sendWithSmtp(config: EmailConfig, message: EmailMessage) {
  const smtp = config.smtp;
  if (!smtp) throw new EmailDeliveryError('smtp', 'not_configured');
  const transport = nodemailer.createTransport({
    host: smtp.host, port: smtp.port, secure: smtp.secure,
    connectionTimeout: config.timeoutMs, greetingTimeout: config.timeoutMs, socketTimeout: config.timeoutMs,
    auth: smtp.user ? { user: smtp.user, pass: smtp.pass ?? '' } : undefined
  });
  const from = smtp.from || (config.fromAddress ? `${config.fromName} <${config.fromAddress}>` : 'noreply@example.org');
  try {
    await transport.sendMail({ from, to: message.to, subject: message.subject, text: message.text });
  } catch (error) {
    console.error(`[email] smtp send failed: ${(error as { code?: string }).code ?? 'error'}`);
    throw new EmailDeliveryError('smtp', 'network');
  }
}

/** Sends one email. Throws EmailDeliveryError when the provider fails or isn't configured. */
export async function sendEmail(message: EmailMessage, config: EmailConfig = emailConfigFromEnv(), fetchImpl: typeof fetch = fetch): Promise<void> {
  if (config.provider === 'brevo') return sendWithBrevo(config, message, fetchImpl);
  if (config.provider === 'smtp') return sendWithSmtp(config, message);
  throw new EmailDeliveryError('none', 'not_configured');
}

export function emailConfigFromEnv(): EmailConfig {
  return {
    provider: emailProvider,
    brevoApiKey: env.BREVO_API_KEY,
    fromAddress: env.EMAIL_FROM_ADDRESS,
    fromName: env.EMAIL_FROM_NAME,
    timeoutMs: env.EMAIL_TIMEOUT_MS,
    smtp: env.SMTP_HOST
      ? { host: env.SMTP_HOST, port: env.SMTP_PORT ?? 587, secure: env.SMTP_SECURE === 'true', user: env.SMTP_USER, pass: env.SMTP_PASS, from: env.SMTP_FROM }
      : undefined
  };
}
