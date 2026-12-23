# 09 · User accounts: result

Built 2026-12-23 on branch `plan-09-user-accounts`. Built by agy (one session, steps 1–6), reviewed and
tested by Claude.

## What was built

- **Accounts:** Create account (name, email, password, confirm password), confirm the email from a link,
  Sign in, Forgot password, Reset password, Sign out, and an Account form (name, email, new password; the
  current password is needed for any change).
- **Maps per user:** every `/api/maps*` route needs a session, and a map that isn't yours answers 404, the
  same as a missing one. Image and font uploads check the owner too. `/api/public/:publishId` and
  `GET /api/images/:id` stay open, so visitors never sign in.
- **Settings per user:** the editor settings live in `user_settings` (one column per setting).
  localStorage stays as a fast cache. On an account's first sign in, this browser's settings are copied up.
- **Email:** nodemailer sends three emails (confirm, reset, password changed) through the SMTP settings
  in `poc/.env` (Mailpit in development). Links always use `APP_URL`, never the request's Host header.
- **Seed:** runs once, while `users` is empty. The demo account owns every map that existed before, and
  two made-up accounts each have their own settings and maps.

## Files

- `server/auth.ts`: password hash (scrypt), the password rule, users, sessions, one-time tokens,
  and settings.
- `server/guard.ts`: the session cookie, `requireUser`, the same-origin check, the client IP and the
  rate limits.
- `server/authRoutes.ts`: `/api/auth/*` and `/api/me*`.
- `server/mail.ts`, `server/env.ts`: the emails, and reading `.env`.
- `server/accountSeed.ts`, `server/accountMapsSeed.ts`: the seed accounts and their maps.
- `src/ui/authPages.ts`, `src/ui/accountMenu.ts`, `src/core/session.ts`; `src/core/settings.ts` syncs with
  the account.
- Checks: `npm run check:auth` (40), `check:api` (26), `check:seed` (12), and `check:mail`, which sends to
  Mailpit and reads the email back.

## Decisions (as built)

- **Sessions:** the cookie is `wf_session` (HttpOnly, Secure, SameSite=Lax, 30 days). Only the sha256
  of the token is stored. A password reset or change ends every session; a change made from the Account
  form then signs that browser back in.
- **Tokens:** a reset link works once and lasts 1 hour; a confirm link lasts 24 hours. A reset also
  confirms the email, because it proves the inbox.
- **Answers that don't give away accounts:** forgot and resend give the same answer whether or not an
  account exists. Sign up does say "That email already has an account." (409).
- **Origin check:** a write (POST, PUT, DELETE) whose `Origin` header isn't `APP_URL`'s origin gets a
  403. Requests with no Origin (curl, scripts) pass, because browsers always send one on writes.
- **Rate limits (in memory):**
  - login: 10 per 15 minutes per IP and per email;
  - forgot and resend: 5 per hour per email and 20 per hour per IP;
  - sign up: 10 per hour per IP;
  - reset: 20 per hour per IP;
  - Account form: 10 per 15 minutes per user.

  The IP is the last entry of `X-Forwarded-For`, the one the proxy adds.
- **Settings "saved":** `GET /api/me/settings` returns `{ settings, saved }`. `saved` stays false until the
  settings are first written, which is what triggers the first-sign-in copy.
- **Anyone can sign up**, but a new account can't sign in until its email is confirmed.

## Seed accounts (the demo for this plan)

The passwords are in `poc/.env` (`DEMO_PASSWORD`, `SEED_USER2_PASSWORD`, `SEED_USER3_PASSWORD`), never in git.

| Account | Maps | Settings |
|---|---|---|
| Demo · `demo@wayfinder.test` | every map from before plan 09 (40 here), including the published demos | unsaved: the first sign in copies that browser's settings |
| Noor Haddad · `noor@wayfinder.test` | Willow Clinic, Pebble Library | light look, feet, left drag orbits, no hints |
| Theo Lindqvist · `theo@wayfinder.test` | Harbor Lane Studios (2 floors) | defaults, Snap off |

No new published demo is needed: the published demos stay where they were, now owned by Demo.

## Checked

- All four check scripts, typecheck and build pass.
- On the public URL, through the API, with the emails read back from Mailpit:
  - sign up, a refused sign in before confirming, confirm, sign in, create a map;
  - forgot and reset: the old session ends, the old password is refused and the new one works;
  - a foreign Origin gets a 403.
- Each seed account sees only its own maps and settings.
- In the browser: the Sign in, Create account and confirm-error pages, and `/v/demo-office` still opens
  without signing in.
- Test account left in place: `plan09-check+…@wayfinder.test`, which owns the map
  "Test · Plan 09: user accounts".
- The signed-in editor was checked in the browser by the user.

## Fixed after the user's browser check

- The Maps page had no Sign out. It now has the same account button (initials → Account…, Sign out) next to
  New map (`src/ui/mapsPage.ts`).

## Before the change

The database as it was before plan 09 is in `poc/data/map-before-plan09.db` (git-ignored).
