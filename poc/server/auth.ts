/**
 * User accounts (plan 09): passwords, users, sessions, one-time tokens and per-user settings.
 * Pure helpers over SQLite; the HTTP routes live elsewhere. Timestamps are ISO strings, compared as strings.
 */
import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { HttpError, db, tx } from './db.ts';
import { DEFAULT_EDITOR_SETTINGS } from '../src/core/settings.ts';
import type { EditorSettings } from '../src/core/settings.ts';

// ── Small helpers ──────────────────────────────────────────
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

function nowIso(): string {
  return new Date().toISOString();
}

function inMs(ms: number): string {
  return new Date(Date.now() + ms).toISOString();
}

export function normEmail(s: string): string {
  return s.trim().toLowerCase();
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_EMAIL = 200;
const MAX_NAME = 80;

function checkEmail(raw: string): string {
  const email = normEmail(raw);
  if (email.length > MAX_EMAIL || !EMAIL_RE.test(email)) throw new HttpError(400, 'Enter a valid email address.');
  return email;
}

function checkName(raw: string): string {
  const name = raw.trim();
  if (!name || name.length > MAX_NAME) throw new HttpError(400, `Enter a name (up to ${MAX_NAME} characters).`);
  return name;
}

// ── Passwords ──────────────────────────────────────────────
export const PASSWORD_RULE = 'At least 10 characters, with a number and a symbol.';

/** null when the password meets the rule, otherwise the rule text. */
export function passwordProblem(pw: string): string | null {
  const ok = pw.length >= 10 && pw.length <= 200 && /\d/.test(pw) && /[^A-Za-z0-9\s]/.test(pw);
  return ok ? null : PASSWORD_RULE;
}

const SCRYPT = { N: 16384, r: 8, p: 1 };
const KEY_LEN = 64;

/** Format: `scrypt$<saltHex>$<hashHex>`. */
export function hashPassword(pw: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(pw, salt, KEY_LEN, SCRYPT);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

/** Never throws: false on a wrong password or a malformed stored value. */
export function verifyPassword(pw: string, stored: string): boolean {
  try {
    if (typeof pw !== 'string' || typeof stored !== 'string') return false;
    const parts = stored.split('$');
    if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
    const [, saltHex, hashHex] = parts;
    if (!/^[0-9a-f]{32}$/.test(saltHex) || !/^[0-9a-f]{128}$/.test(hashHex)) return false;
    const expected = Buffer.from(hashHex, 'hex');
    const actual = scryptSync(pw, Buffer.from(saltHex, 'hex'), KEY_LEN, SCRYPT);
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/** Used when the email is unknown, so a login takes about as long either way. */
const DUMMY_HASH = hashPassword('dummy-password-1!');

// ── Tokens ─────────────────────────────────────────────────
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** A random token for a cookie or a link, and the hash we store instead of it. */
export function newToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashToken(token) };
}

// ── Users ──────────────────────────────────────────────────
/** A user as the rest of the app sees it: never includes the password hash. */
export interface User {
  id: string;
  email: string;
  name: string;
  emailVerifiedAt: string | null;
  createdAt: string;
}

interface UserRow {
  id: string;
  email: string;
  name: string;
  email_verified_at: string | null;
  created_at: string;
}

const USER_COLS = 'id, email, name, email_verified_at, created_at';

export function readUser(row: UserRow): User {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    emailVerifiedAt: row.email_verified_at,
    createdAt: row.created_at,
  };
}

export function getUser(id: string): User | null {
  const row = db.prepare(`SELECT ${USER_COLS} FROM users WHERE id = ?`).get(id) as UserRow | undefined;
  return row ? readUser(row) : null;
}

export function findUserByEmail(email: string): User | null {
  const row = db.prepare(`SELECT ${USER_COLS} FROM users WHERE email = ?`).get(normEmail(email)) as UserRow | undefined;
  return row ? readUser(row) : null;
}

function emailTaken(email: string, exceptUserId = ''): boolean {
  return !!db.prepare('SELECT 1 FROM users WHERE email = ? AND id != ?').get(email, exceptUserId);
}

export function createUser(input: { name: string; email: string; password: string; verified?: boolean }): User {
  const name = checkName(input.name);
  const email = checkEmail(input.email);
  const problem = passwordProblem(input.password);
  if (problem) throw new HttpError(400, problem);
  const hash = hashPassword(input.password);
  const id = randomUUID();
  const now = nowIso();
  tx(() => {
    if (emailTaken(email)) throw new HttpError(409, 'That email already has an account.');
    db.prepare(
      'INSERT INTO users (id, email, name, password_hash, email_verified_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(id, email, name, hash, input.verified ? now : null, now, now);
    db.prepare('INSERT INTO user_settings (user_id, updated_at) VALUES (?, ?)').run(id, now);
  });
  return getUser(id)!;
}

/** The user when the email and password match, otherwise null. */
export function checkLogin(email: string, password: string): User | null {
  const row = db.prepare('SELECT id, password_hash FROM users WHERE email = ?').get(normEmail(email)) as
    | { id: string; password_hash: string }
    | undefined;
  if (!row) {
    verifyPassword(password, DUMMY_HASH);
    return null;
  }
  return verifyPassword(password, row.password_hash) ? getUser(row.id) : null;
}

/** Sets a new password and signs the user out everywhere. */
export function setPassword(userId: string, pw: string): void {
  const problem = passwordProblem(pw);
  if (problem) throw new HttpError(400, problem);
  const hash = hashPassword(pw);
  tx(() => {
    db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(hash, nowIso(), userId);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  });
}

/** Changes the name and/or email. The email keeps its confirmed state. */
export function updateUser(userId: string, patch: { name?: string; email?: string }): User {
  const user = getUser(userId);
  if (!user) throw new HttpError(404, 'Account not found.');
  const name = patch.name === undefined ? user.name : checkName(patch.name);
  const email = patch.email === undefined ? user.email : checkEmail(patch.email);
  tx(() => {
    if (emailTaken(email, userId)) throw new HttpError(409, 'That email already has an account.');
    db.prepare('UPDATE users SET name = ?, email = ?, updated_at = ? WHERE id = ?').run(name, email, nowIso(), userId);
  });
  return getUser(userId)!;
}

// ── Sessions ───────────────────────────────────────────────
export const SESSION_DAYS = 30;

/** Returns the raw token for the cookie; only its hash is stored. */
export function createSession(userId: string): string {
  const { token, hash } = newToken();
  db.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(
    hash,
    userId,
    nowIso(),
    inMs(SESSION_DAYS * DAY_MS),
  );
  return token;
}

/** The signed-in user for a cookie token, or null. Expired sessions are deleted. */
export function sessionUser(token: string | undefined): User | null {
  if (!token) return null;
  const id = hashToken(token);
  const row = db.prepare('SELECT user_id, expires_at FROM sessions WHERE id = ?').get(id) as
    | { user_id: string; expires_at: string }
    | undefined;
  if (!row) return null;
  if (row.expires_at <= nowIso()) {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
    return null;
  }
  return getUser(row.user_id);
}

export function endSession(token: string): void {
  db.prepare('DELETE FROM sessions WHERE id = ?').run(hashToken(token));
}

export function endAllSessions(userId: string): void {
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}

// ── One-time tokens (password reset, email confirm) ────────
export function createResetToken(userId: string): string {
  const { token, hash } = newToken();
  db.prepare('INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(hash, userId, inMs(HOUR_MS));
  return token;
}

/** The user id when the token is unused and not expired; marks it used. Works once. */
export function useResetToken(token: string): string | null {
  const now = nowIso();
  const row = db
    .prepare('UPDATE password_resets SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ? RETURNING user_id')
    .get(now, hashToken(token), now) as { user_id: string } | undefined;
  return row ? row.user_id : null;
}

export function createVerifyToken(userId: string): string {
  const { token, hash } = newToken();
  db.prepare('INSERT INTO email_verifications (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(hash, userId, inMs(DAY_MS));
  return token;
}

/** Marks a user's email as confirmed (idempotent). */
export function markVerified(userId: string): void {
  const now = nowIso();
  db.prepare('UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?), updated_at = ? WHERE id = ?').run(
    now,
    now,
    userId,
  );
}

/** Like useResetToken, and also marks the user's email as confirmed. */
export function useVerifyToken(token: string): string | null {
  const now = nowIso();
  return tx(() => {
    const row = db
      .prepare(
        'UPDATE email_verifications SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ? RETURNING user_id',
      )
      .get(now, hashToken(token), now) as { user_id: string } | undefined;
    if (!row) return null;
    markVerified(row.user_id);
    return row.user_id;
  });
}

// ── Settings ───────────────────────────────────────────────
interface SettingsRow {
  look: string;
  labels: string;
  hints: number;
  snap: number;
  rotate_snap: number;
  nudge: number;
  place_mode: string;
  left_drag: string;
  right_drag: string;
  units: string;
}

function oneOf<T>(v: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(v as T) ? (v as T) : fallback;
}

function bool(v: unknown, fallback: boolean): boolean {
  if (typeof v === 'boolean') return v;
  if (v === 0 || v === 1) return v === 1;
  return fallback;
}

/** Keeps only allowed values; anything else falls back to the default. */
export function cleanSettings(raw: unknown): EditorSettings {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const d = DEFAULT_EDITOR_SETTINGS;
  return {
    look: oneOf(o.look, ['dark', 'light'] as const, d.look),
    labels: oneOf(o.labels, ['floor', 'all', 'off'] as const, d.labels),
    hints: bool(o.hints, d.hints),
    snap: bool(o.snap, d.snap),
    rotateSnap: bool(o.rotateSnap, d.rotateSnap),
    nudge: oneOf(o.nudge, [1, 2, 5] as const, d.nudge),
    placeMode: oneOf(o.placeMode, ['draw', 'drag'] as const, d.placeMode),
    leftDrag: oneOf(o.leftDrag, ['pan', 'orbit'] as const, d.leftDrag),
    rightDrag: oneOf(o.rightDrag, ['look', 'orbit', 'pan'] as const, d.rightDrag),
    units: oneOf(o.units, ['m', 'ft'] as const, d.units),
  };
}

export function getUserSettings(userId: string): EditorSettings {
  const row = db
    .prepare('SELECT look, labels, hints, snap, rotate_snap, nudge, place_mode, left_drag, right_drag, units FROM user_settings WHERE user_id = ?')
    .get(userId) as SettingsRow | undefined;
  if (!row) return { ...DEFAULT_EDITOR_SETTINGS };
  return cleanSettings({
    look: row.look,
    labels: row.labels,
    hints: row.hints,
    snap: row.snap,
    rotateSnap: row.rotate_snap,
    nudge: row.nudge,
    placeMode: row.place_mode,
    leftDrag: row.left_drag,
    rightDrag: row.right_drag,
    units: row.units,
  });
}

/** False while user_settings has never been saved since the account was created. */
export function settingsSaved(userId: string): boolean {
  const row = db
    .prepare(
      'SELECT u.created_at AS created_at, s.updated_at AS updated_at FROM users u LEFT JOIN user_settings s ON s.user_id = u.id WHERE u.id = ?',
    )
    .get(userId) as { created_at: string; updated_at: string | null } | undefined;
  if (!row || !row.updated_at) return false;
  return row.updated_at !== row.created_at;
}

export function saveUserSettings(userId: string, s: EditorSettings): void {
  const c = cleanSettings(s as unknown as Record<string, unknown>);
  const created = (db.prepare('SELECT created_at FROM users WHERE id = ?').get(userId) as { created_at: string } | undefined)?.created_at;
  let now = nowIso();
  if (created && now === created) now = new Date(Date.now() + 1).toISOString();
  db.prepare(
    `INSERT INTO user_settings (user_id, look, labels, hints, snap, rotate_snap, nudge, place_mode, left_drag, right_drag, units, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       look = excluded.look, labels = excluded.labels, hints = excluded.hints, snap = excluded.snap,
       rotate_snap = excluded.rotate_snap, nudge = excluded.nudge, place_mode = excluded.place_mode,
       left_drag = excluded.left_drag, right_drag = excluded.right_drag, units = excluded.units,
       updated_at = excluded.updated_at`,
  ).run(
    userId,
    c.look,
    c.labels,
    c.hints ? 1 : 0,
    c.snap ? 1 : 0,
    c.rotateSnap ? 1 : 0,
    c.nudge,
    c.placeMode,
    c.leftDrag,
    c.rightDrag,
    c.units,
    now,
  );
}
