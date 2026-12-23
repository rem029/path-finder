# 09 · User accounts: sign in, forgot and reset password, settings per user, maps per user

Status: Planned (2026-12-23), questions answered 2026-12-23. Not started.

## Goal

The editor is public today: anyone with the link can change or archive any map. After this plan:

1. **Create account** (name, email, password, confirm password) and **Sign in** (email and password).
   A new account must **confirm its email** from a link before it can sign in.
2. **Forgot password** sends a reset link by email. **Reset password** sets a new one from that link.
3. **Each user has their own maps.** The Maps page lists only yours, and the API refuses other people's maps.
4. **Each user has their own settings**, saved with the account. These are the editor settings that sit in
   this browser's localStorage today (look, labels, snap, units…).
5. **Visitors are unchanged.** Published maps (`/v/<publishId>`) stay public with no sign in.
6. **Seed accounts:**
   - A **demo account** that owns every map we have today.
   - **Two more accounts**, each with different settings and their own maps.

## How it fits the model

### Database (add-only, `server/db.ts`)

Each table gets plain columns, so a later plan can add a column with `ALTER TABLE … ADD COLUMN`, as we
already do for maps and blocks.

- **`users`**
  - `id TEXT PK`
  - `email TEXT NOT NULL UNIQUE`, stored lower-case
  - `name TEXT NOT NULL`
  - `password_hash TEXT NOT NULL`
  - `email_verified_at TEXT`, empty until the email is confirmed
  - `created_at`, `updated_at`
- **`user_settings`**: one row per user.
  - `user_id TEXT PK REFERENCES users ON DELETE CASCADE`
  - One column per setting: `look`, `labels`, `hints`, `snap`, `rotate_snap`, `nudge`, `place_mode`,
    `left_drag`, `right_drag`, `units`
  - `updated_at`

  A new setting later is a new column with a default, so old rows keep working.
- **`sessions`**
  - `id`: the sha256 of the cookie token, so the token itself is never stored
  - `user_id`
  - `created_at`, `expires_at`
- **`password_resets`**
  - `token_hash`
  - `user_id`
  - `expires_at`
  - `used_at`
- **`email_verifications`**
  - `token_hash`
  - `user_id`
  - `expires_at` (24 hours)
  - `used_at`
- **`maps.owner_id TEXT`**: a new column. Existing maps get the demo account's id.

### Server (`server/auth.ts`, new, small)

- **Passwords** are hashed with `node:crypto` `scrypt`, with a salt per user, and compared in constant
  time. This needs no new package.
- **Sessions:**
  - A random 32-byte token goes in a cookie (`HttpOnly`, `Secure`, `SameSite=Lax`) that lasts 30 days.
  - Sign out deletes the session.
  - A password reset ends every session of that user.
- **Routes:**
  - `POST /api/auth/signup`: name, email and password. The client checks that the two passwords
    match, and the server checks the rule again. It sends the confirm email.
  - `POST /api/auth/verify` (token) and `POST /api/auth/resend`, which answers the same whether or not
    the account exists
  - `POST /api/auth/login`, which refuses an unconfirmed email and offers "Send the link again", `POST /api/auth/logout`, `GET /api/auth/me`
  - `POST /api/auth/forgot`, which always answers "If that email has an account, we sent a link", so it
    doesn't reveal who has an account
  - `POST /api/auth/reset`: the token works once and expires after 1 hour
  - `GET` / `PUT /api/me/settings`
  - `PUT /api/me`, to change your name, email or password (the current password is needed)
- **Guard:**
  - Every `/api/maps/*` route and image or font upload needs a session.
  - A map that isn't yours answers 404, so it doesn't reveal that the map exists.
  - These stay open: `/api/public/:publishId`, `GET /api/images/:id` (published maps show them) and
    `/api/auth/*`.
- **Limits:**
  - Login and forgot are rate-limited per IP and per email, in memory.
  - Every input goes through the same coerce-and-clamp style as `validate.ts`.
  - Mutating requests must come from our own origin (an `Origin` check).

### Email (`server/mail.ts`, new)

- Sent with **nodemailer** (new package), with the SMTP settings in `poc/.env`. In development that's
  Mailpit on this server, which catches every email; nothing reaches real inboxes.
- `NODE_MAILER_TLS_REJECT_UNAUTHORIZED=false` is for Mailpit only. Real mail later must check TLS.
- Links in emails use `APP_URL` from `.env`, never the request's Host header, so a forged Host can't
  send people to another site.
- There are three emails, each in plain words: confirm your email, reset your password, and "your
  password was changed".
- The server reads `.env` with Node's `process.loadEnvFile`, so no extra package is needed for it.

### Editor (`src/`)

- **A Create account page** (name, email, password, confirm password; it shows the password rule) and a
  **Sign in page** (email, password, "Forgot password?", "Create account").
- **A confirm page** at `/verify?token=…` that says the email is confirmed and opens Sign in.
- **A reset page** at `/reset?token=…` with the new password typed twice.
- **The account menu in the top bar** shows your name, Account (name, email, password) and Sign out.
- **`core/settings.ts`** loads the settings from the server after sign in and saves changes back.
  localStorage stays as a fast cache, and a user's first sign in copies the browser's current settings up.
- **The Maps page and `?map=`** only open your own maps. The editor keeps no data from another user.
- `/v/...` is untouched and never asks you to sign in.

## Build order

1. **DB:**
   - the new tables and columns;
   - `server/auth.ts` with the hash, the password rule, sessions, and reset and confirm tokens;
   - a check script `scripts/checkAuth.ts` covering hash and verify, the password rule, session expiry,
     tokens that work once and expire, a wrong password, and email case.
2. **Email:** `server/mail.ts` with nodemailer and the three emails. The check sends one to Mailpit and
   reads it back through Mailpit's API.
3. **API:** sign up, confirm, resend, login, logout, forgot, reset, me and settings. Then the guard on the
   map routes, owner checks and rate limits. The check script calls the routes through `app.fetch` and
   also tries to open another user's map.
4. **Editor pages:** Create account, Sign in, confirm, forgot and reset, the account menu and Sign out.
5. **Settings** saved to `user_settings`, with the first-sign-in copy from localStorage.
6. **Seed:**
   - the demo account gets every map we have today;
   - two more made-up accounts with different settings and maps;
   - all three are already confirmed, and the seed only runs once.
7. **Browser check** on the public URL:
   - create an account, confirm it from Mailpit, sign in, forgot and reset;
   - each seed account sees only its own maps and settings.

   Then `result.md`, the README row, and CLAUDE.md (security notes, how to sign in for testing, the
   "put the user's value back" rule also covering the session).

## Answers (2026-12-23)

1. **Email:** nodemailer with the dev SMTP (Mailpit on this server). The settings are in `poc/.env`, which
   is not in git.
2. **Sign-up:** yes. A Create account page with "confirm password", and the email must be confirmed before
   signing in.
3. **Seed passwords:** one simple password, `marytest@00`, for all three seed accounts. It meets the rule in
   answer 5, and it sits in `poc/.env`, not in the seed code, because the repo is public and these accounts
   own every map.
4. **Extra accounts:** as suggested.
   - Two made-up people. One uses a light look, feet, orbit with the left drag and no hints; the other
     uses the defaults with Snap off.
   - Each gets 1–2 small new made-up maps.
5. **Password rule:** at least 10 characters, with at least 1 number and 1 special character.

## Open questions (as first asked)

1. **How do reset emails get sent?** We have no mail service yet.
   - **a)** A mail provider's HTTP API (for example Resend or Postmark) called with `fetch`, so no new
     package. The key goes in `.env`.
   - **b)** SMTP through `nodemailer` (a new package).
   - **c)** For now, write the reset link to the server log (tmux `wayfinder`, not public) and add real
     email later.

   *Suggested:* c now, plus a) once you pick a provider.
2. **Can anyone sign up?** The server is public.
   *Suggested:* no sign-up page for now. Accounts are made by the seed or a small script
   (`node scripts/addUser.ts`). An open sign-up can come later with email checks.
3. **Where do the seed passwords come from?** They must not be in git.
   *Suggested:* `.env` (`DEMO_PASSWORD`, …). If one is missing, the seed makes a random password and
   prints it once in the server log.
4. **What do the two extra accounts get?**
   *Suggested:*
   - Two made-up people. One uses a light look, feet, orbit with the left drag and no hints; the other
     uses the defaults with Snap off.
   - Each gets 1–2 small new made-up maps, so their Maps pages differ from the demo account's.
5. **What happens to the published demos?** They stay published and owned by the demo account; links
   don't change.
6. **Password rules.**
   *Suggested:* at least 10 characters, nothing else. Show a plain message when it's too short.
