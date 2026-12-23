/**
 * Outbound account emails (plan 09, step 2): verify address, reset password, password changed.
 */
import nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';
import { env } from './env.ts';

let transport: Transporter | null = null;

function getTransport(): Transporter {
  if (transport) return transport;
  const port = env.SMTP_PORT;
  transport = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port,
    secure: port === 465,
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
    // `false` is only for the dev Mailpit server. Real mail in production must check TLS.
    tls: { rejectUnauthorized: env.NODE_MAILER_TLS_REJECT_UNAUTHORIZED },
  });
  return transport;
}

/**
 * Builds an absolute app link from APP_URL.
 * Links are ALWAYS built from APP_URL and never from a request's Host header,
 * so a forged Host header cannot send confirm or password-reset links to another site.
 */
function link(path: string): string {
  const base = env.APP_URL;
  if (!base) throw new Error('APP_URL is not set.');
  return base + path;
}

function fromAddress(): string {
  const name = env.SMTP_FROM_NAME.replace(/["\r\n]/g, '').trim();
  const address = env.SMTP_FROM_ADDRESS;
  return name ? `"${name}" <${address}>` : address;
}

function esc(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function cleanName(name: string): string {
  return name.replace(/[\r\n]+/g, ' ').trim();
}

/** Captured emails when MAIL_CAPTURE=1 (for automated checks). */
export const outbox: Array<{ to: string; subject: string; text: string }> = [];

async function send(to: string, subject: string, text: string, html: string): Promise<void> {
  if (process.env.MAIL_CAPTURE === '1') {
    outbox.push({ to, subject, text });
    return;
  }
  await getTransport().sendMail({
    from: fromAddress(),
    to,
    subject,
    text,
    html,
  });
}

export function sendVerifyEmail(to: string, name: string, token: string): Promise<void> {
  const who = cleanName(name);
  const url = link(`/verify?token=${encodeURIComponent(token)}`);
  const text = [
    `Hi ${who},`,
    '',
    'Confirm your email address for Wayfinder by opening this link:',
    url,
    '',
    'This link works for 24 hours.',
  ].join('\n');
  const html = [
    `<p>Hi ${esc(who)},</p>`,
    '<p>Confirm your email address for Wayfinder:</p>',
    `<p><a href="${esc(url)}">Confirm email</a></p>`,
    '<p>This link works for 24 hours.</p>',
  ].join('');
  return send(to, 'Confirm your email for Wayfinder', text, html);
}

export function sendResetEmail(to: string, name: string, token: string): Promise<void> {
  const who = cleanName(name);
  const url = link(`/reset?token=${encodeURIComponent(token)}`);
  const text = [
    `Hi ${who},`,
    '',
    'Reset your Wayfinder password by opening this link:',
    url,
    '',
    'This link works once and expires in 1 hour.',
    "If you didn't ask for this, you can ignore this email.",
  ].join('\n');
  const html = [
    `<p>Hi ${esc(who)},</p>`,
    '<p>Reset your Wayfinder password:</p>',
    `<p><a href="${esc(url)}">Reset password</a></p>`,
    '<p>This link works once and expires in 1 hour.</p>',
    "<p>If you didn't ask for this, you can ignore this email.</p>",
  ].join('');
  return send(to, 'Reset your Wayfinder password', text, html);
}

export function sendPasswordChangedEmail(to: string, name: string): Promise<void> {
  const who = cleanName(name);
  const url = link('/forgot');
  const text = [
    `Hi ${who},`,
    '',
    'Your Wayfinder password was changed.',
    `If this wasn't you, reset your password now: ${url}`,
  ].join('\n');
  const html = [
    `<p>Hi ${esc(who)},</p>`,
    '<p>Your Wayfinder password was changed.</p>',
    `<p>If this wasn't you, <a href="${esc(url)}">reset your password now</a>.</p>`,
  ].join('');
  return send(to, 'Your Wayfinder password was changed', text, html);
}

/** Fire-and-forget helper: logs only the error message, never addresses or tokens. */
export function trySend(p: Promise<unknown>): void {
  p.catch((err: unknown) => {
    const message = err instanceof Error ? err.message : 'Unknown mail error';
    console.error('Mail send failed:', message);
  });
}
