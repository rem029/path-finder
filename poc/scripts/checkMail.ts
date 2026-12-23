/**
 * Live mail check (plan 09, step 2): sends a verify email through `sendVerifyEmail`,
 * then polls Mailpit's API and verifies the subject and confirmation link prefix.
 *
 * Usage: npm run check:mail
 */
import { randomBytes } from 'node:crypto';
import { env } from '../server/env.ts';
import { sendVerifyEmail } from '../server/mail.ts';

const MAILPIT = 'https://mailpit.app.rem029.com';
const EXPECTED_SUBJECT = 'Confirm your email for Wayfinder';
const TIMEOUT_MS = 10_000;
const POLL_MS = 500;

let failed = false;

function check(label: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && detail ? `\n      ${detail}` : ''}`);
  if (!ok) failed = true;
}

function authHeader(): Record<string, string> {
  const creds = Buffer.from(`${env.SMTP_USER}:${env.SMTP_PASS}`).toString('base64');
  return { Authorization: `Basic ${creds}` };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function findMessageId(address: string): Promise<string | null> {
  const url = `${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${address}"`)}`;
  const deadline = Date.now() + TIMEOUT_MS;
  while (Date.now() < deadline) {
    const res = await fetch(url, { headers: authHeader() });
    if (!res.ok) throw new Error(`Mailpit search returned HTTP ${res.status}`);
    const data = (await res.json()) as { messages?: Array<{ ID?: string }> };
    const id = data.messages?.[0]?.ID;
    if (id) return id;
    await sleep(POLL_MS);
  }
  return null;
}

try {
  const tag = randomBytes(6).toString('hex');
  const address = `mail-check+${tag}@example.test`;
  const token = randomBytes(24).toString('base64url');

  await sendVerifyEmail(address, 'Mail Check', token);
  check('sendVerifyEmail resolved', true);

  const id = await findMessageId(address);
  check('Mailpit received the message', !!id, id ? '' : 'Timed out after 10 s');

  if (id) {
    const res = await fetch(`${MAILPIT}/api/v1/message/${encodeURIComponent(id)}`, {
      headers: authHeader(),
    });
    if (!res.ok) throw new Error(`Mailpit message fetch returned HTTP ${res.status}`);
    const msg = (await res.json()) as { Subject?: string; Text?: string };
    check('subject matches', msg.Subject === EXPECTED_SUBJECT);
    const expectedPrefix = `${env.APP_URL}/verify?token=`;
    check(
      'text contains confirm link prefix',
      typeof msg.Text === 'string' && msg.Text.includes(expectedPrefix),
    );
  }
} catch (err) {
  check('no unexpected error', false, err instanceof Error ? err.message : 'Unknown error');
}

console.log(failed ? '\nFAILED' : '\nAll mail checks passed.');
process.exit(failed ? 1 : 0);
