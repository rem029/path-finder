/**
 * Loads `poc/.env` once (if present) and exposes the variables we use.
 * Values are read lazily so scripts can override `process.env` before calling in.
 * Never log these values.
 */
try {
  process.loadEnvFile('.env');
} catch {
  // Missing .env is fine (e.g. unit check scripts or host-provided env vars).
}

function str(key: string): string {
  return (process.env[key] ?? '').trim();
}

export const env = {
  /** Base URL for links in emails, with no trailing slash. */
  get APP_URL(): string {
    return str('APP_URL').replace(/\/+$/, '');
  },
  get SMTP_HOST(): string {
    return str('SMTP_HOST');
  },
  get SMTP_PORT(): number {
    const n = Number(process.env.SMTP_PORT);
    return Number.isFinite(n) && n > 0 ? n : 587;
  },
  get SMTP_USER(): string {
    return str('SMTP_USER');
  },
  get SMTP_PASS(): string {
    return process.env.SMTP_PASS ?? '';
  },
  get SMTP_FROM_ADDRESS(): string {
    return str('SMTP_FROM_ADDRESS');
  },
  get SMTP_FROM_NAME(): string {
    return str('SMTP_FROM_NAME');
  },
  /** Only the exact string 'false' disables TLS verification (for dev Mailpit only). */
  get NODE_MAILER_TLS_REJECT_UNAUTHORIZED(): boolean {
    return process.env.NODE_MAILER_TLS_REJECT_UNAUTHORIZED !== 'false';
  },
  get DEMO_PASSWORD(): string {
    return process.env.DEMO_PASSWORD ?? '';
  },
  get SEED_USER2_PASSWORD(): string {
    return process.env.SEED_USER2_PASSWORD ?? '';
  },
  get SEED_USER3_PASSWORD(): string {
    return process.env.SEED_USER3_PASSWORD ?? '';
  },
};
