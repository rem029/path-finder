/**
 * Full-screen account pages (plan 09, step 4): sign in, create account, confirm email,
 * forgot password and reset password.
 */
import { api } from '../core/api.ts';
import type { ApiError } from '../core/api.ts';
import { h, icon } from './dom.ts';

export const PASSWORD_RULE = 'At least 10 characters, with a number and a symbol.';

/** null when the password meets the rule, otherwise the rule text. */
export function passwordProblem(pw: string): string | null {
  const ok = pw.length >= 10 && pw.length <= 200 && /\d/.test(pw) && /[^A-Za-z0-9\s]/.test(pw);
  return ok ? null : PASSWORD_RULE;
}

const AUTH_PATHS = new Set(['/signin', '/signup', '/verify', '/forgot', '/reset']);

export function isAuthPath(pathname: string): boolean {
  const p = pathname.replace(/\/+$/, '') || '/';
  return AUTH_PATHS.has(p);
}

function errorMessage(err: unknown): string {
  return err instanceof Error && err.message ? err.message : 'Something went wrong. Try again.';
}

function isUnconfirmedError(err: unknown): boolean {
  const e = err as ApiError | undefined;
  return e?.status === 403 && e?.body?.unconfirmed === true;
}

function field(
  id: string,
  labelText: string,
  inputProps: Record<string, unknown>,
  hintText?: string,
): { wrap: HTMLElement; input: HTMLInputElement } {
  const input = h('input', { class: 'input auth-input', id, ...inputProps }) as HTMLInputElement;
  const wrap = h(
    'div',
    { class: 'auth-field' },
    h('label', { class: 'auth-label', for: id, text: labelText }),
    input,
    hintText ? h('p', { class: 'auth-rule', text: hintText }) : null,
  );
  return { wrap, input };
}

function makeResendButton(getEmail: () => string, statusEl: HTMLElement): HTMLButtonElement {
  const btn = h('button', {
    class: 'btn',
    type: 'button',
    text: 'Send the link again',
    onclick: async () => {
      const email = getEmail().trim();
      if (!email) return;
      btn.disabled = true;
      try {
        await api.resend(email);
        statusEl.textContent = 'Sent. Check your inbox.';
      } catch (err) {
        statusEl.textContent = errorMessage(err);
      } finally {
        btn.disabled = false;
      }
    },
  }) as HTMLButtonElement;
  return btn;
}

function showCallout(box: HTMLElement, text: string, extra?: HTMLElement | null): void {
  if (!text) {
    box.replaceChildren();
    return;
  }
  box.replaceChildren(
    h(
      'div',
      { class: 'callout callout--warn auth-callout' },
      icon('alert'),
      h('div', { class: 'auth-callout__body' }, h('p', { text }), extra ?? null),
    ),
  );
}

function renderSignIn(body: HTMLElement): void {
  document.title = 'Sign in · Wayfinder';
  const email = field('auth-email', 'Email', { type: 'email', autocomplete: 'email', required: true });
  const password = field('auth-password', 'Password', {
    type: 'password',
    autocomplete: 'current-password',
    required: true,
  });
  const live = h('div', { class: 'auth-live', 'aria-live': 'polite' });
  const submit = h('button', { class: 'btn btn--primary auth-submit', type: 'submit', text: 'Sign in' }) as HTMLButtonElement;

  const form = h(
    'form',
    {
      class: 'auth-form',
      onsubmit: async (e: Event) => {
        e.preventDefault();
        showCallout(live, '');
        submit.disabled = true;
        try {
          await api.login({ email: email.input.value.trim(), password: password.input.value });
          location.assign('/');
        } catch (err) {
          if (isUnconfirmedError(err)) {
            const note = h('p', { class: 'auth-resend-note', 'aria-live': 'polite' });
            const resendBtn = makeResendButton(() => email.input.value, note);
            showCallout(
              live,
              'Confirm your email first. Check your inbox.',
              h('div', { class: 'auth-callout__extra' }, resendBtn, note),
            );
          } else {
            showCallout(live, errorMessage(err));
          }
          submit.disabled = false;
        }
      },
    },
    email.wrap,
    password.wrap,
    live,
    submit,
  );

  body.replaceChildren(
    h('h1', { class: 'auth-title', text: 'Sign in' }),
    form,
    h(
      'div',
      { class: 'auth-links' },
      h('a', { class: 'auth-link', href: '/forgot', text: 'Forgot password?' }),
      h('a', { class: 'auth-link', href: '/signup', text: 'Create account' }),
    ),
  );
  email.input.focus();
}

function renderSignUp(body: HTMLElement): void {
  document.title = 'Create account · Wayfinder';
  const name = field('auth-name', 'Name', { type: 'text', autocomplete: 'name', required: true, maxlength: '80' });
  const email = field('auth-email', 'Email', { type: 'email', autocomplete: 'email', required: true });
  const password = field(
    'auth-password',
    'Password',
    { type: 'password', autocomplete: 'new-password', required: true },
    PASSWORD_RULE,
  );
  const confirm = field('auth-confirm', 'Confirm password', {
    type: 'password',
    autocomplete: 'new-password',
    required: true,
  });
  const live = h('div', { class: 'auth-live', 'aria-live': 'polite' });
  const submit = h('button', {
    class: 'btn btn--primary auth-submit',
    type: 'submit',
    text: 'Create account',
  }) as HTMLButtonElement;

  const form = h(
    'form',
    {
      class: 'auth-form',
      onsubmit: async (e: Event) => {
        e.preventDefault();
        showCallout(live, '');
        const pw = password.input.value;
        const problem = passwordProblem(pw);
        if (problem) {
          showCallout(live, problem);
          password.input.focus();
          return;
        }
        if (pw !== confirm.input.value) {
          showCallout(live, "The two passwords don't match.");
          confirm.input.focus();
          return;
        }
        const addr = email.input.value.trim();
        submit.disabled = true;
        try {
          await api.signup({ name: name.input.value.trim(), email: addr, password: pw });
          const note = h('p', { class: 'auth-resend-note', 'aria-live': 'polite' });
          body.replaceChildren(
            h('h1', { class: 'auth-title', text: 'Check your inbox' }),
            h('p', {
              class: 'auth-msg',
              text: `Check your inbox. We sent a link to ${addr}. Open it to confirm your email.`,
            }),
            h('div', { class: 'auth-actions' }, makeResendButton(() => addr, note)),
            note,
            h('div', { class: 'auth-links' }, h('a', { class: 'auth-link', href: '/signin', text: 'Back to sign in' })),
          );
        } catch (err) {
          showCallout(live, errorMessage(err));
          submit.disabled = false;
        }
      },
    },
    name.wrap,
    email.wrap,
    password.wrap,
    confirm.wrap,
    live,
    submit,
  );

  body.replaceChildren(
    h('h1', { class: 'auth-title', text: 'Create account' }),
    form,
    h('div', { class: 'auth-links' }, h('a', { class: 'auth-link', href: '/signin', text: 'Back to sign in' })),
  );
  name.input.focus();
}

function renderVerify(body: HTMLElement): void {
  document.title = 'Confirm email · Wayfinder';
  const token = new URLSearchParams(location.search).get('token') ?? '';
  if (location.search) history.replaceState(null, '', '/verify');

  const live = h('div', { class: 'auth-live', 'aria-live': 'polite' });
  body.replaceChildren(
    h('h1', { class: 'auth-title', text: 'Confirm email' }),
    h('p', { class: 'auth-msg muted', text: 'Checking your link…' }),
    live,
  );

  const showError = (msg: string) => {
    body.replaceChildren(
      h('h1', { class: 'auth-title', text: 'Confirm email' }),
      live,
      h('div', { class: 'auth-links' }, h('a', { class: 'auth-link', href: '/signin', text: 'Back to sign in' })),
    );
    showCallout(live, msg);
  };

  if (!token) {
    showError('This link has expired or was already used.');
    return;
  }

  api
    .verify(token)
    .then(() => {
      body.replaceChildren(
        h('h1', { class: 'auth-title', text: 'Email confirmed' }),
        h('p', { class: 'auth-msg', text: 'Email confirmed. You can sign in now.' }),
        h('div', { class: 'auth-actions' }, h('a', { class: 'btn btn--primary auth-submit', href: '/signin', text: 'Sign in' })),
      );
    })
    .catch((err) => showError(errorMessage(err)));
}

function renderForgot(body: HTMLElement): void {
  document.title = 'Forgot password · Wayfinder';
  const email = field('auth-email', 'Email', { type: 'email', autocomplete: 'email', required: true });
  const live = h('div', { class: 'auth-live', 'aria-live': 'polite' });
  const submit = h('button', {
    class: 'btn btn--primary auth-submit',
    type: 'submit',
    text: 'Send reset link',
  }) as HTMLButtonElement;

  const form = h(
    'form',
    {
      class: 'auth-form',
      onsubmit: async (e: Event) => {
        e.preventDefault();
        showCallout(live, '');
        submit.disabled = true;
        try {
          await api.forgot(email.input.value.trim());
          body.replaceChildren(
            h('h1', { class: 'auth-title', text: 'Check your inbox' }),
            h('p', {
              class: 'auth-msg',
              text: 'If that email has an account, we sent a link to reset the password.',
            }),
            h('div', { class: 'auth-links' }, h('a', { class: 'auth-link', href: '/signin', text: 'Back to sign in' })),
          );
        } catch (err) {
          showCallout(live, errorMessage(err));
          submit.disabled = false;
        }
      },
    },
    email.wrap,
    live,
    submit,
  );

  body.replaceChildren(
    h('h1', { class: 'auth-title', text: 'Forgot password' }),
    h('p', { class: 'auth-msg muted', text: 'Enter your email and we will send a link to set a new password.' }),
    form,
    h('div', { class: 'auth-links' }, h('a', { class: 'auth-link', href: '/signin', text: 'Back to sign in' })),
  );
  email.input.focus();
}

function renderReset(body: HTMLElement): void {
  document.title = 'Reset password · Wayfinder';
  const token = new URLSearchParams(location.search).get('token') ?? '';
  if (location.search) history.replaceState(null, '', '/reset');

  const password = field(
    'auth-password',
    'New password',
    { type: 'password', autocomplete: 'new-password', required: true },
    PASSWORD_RULE,
  );
  const confirm = field('auth-confirm', 'Confirm new password', {
    type: 'password',
    autocomplete: 'new-password',
    required: true,
  });
  const live = h('div', { class: 'auth-live', 'aria-live': 'polite' });
  const submit = h('button', {
    class: 'btn btn--primary auth-submit',
    type: 'submit',
    text: 'Save new password',
  }) as HTMLButtonElement;

  const form = h(
    'form',
    {
      class: 'auth-form',
      onsubmit: async (e: Event) => {
        e.preventDefault();
        showCallout(live, '');
        const pw = password.input.value;
        const problem = passwordProblem(pw);
        if (problem) {
          showCallout(live, problem);
          password.input.focus();
          return;
        }
        if (pw !== confirm.input.value) {
          showCallout(live, "The two passwords don't match.");
          confirm.input.focus();
          return;
        }
        if (!token) {
          showCallout(live, 'This link has expired or was already used.');
          return;
        }
        submit.disabled = true;
        try {
          await api.reset({ token, password: pw });
          body.replaceChildren(
            h('h1', { class: 'auth-title', text: 'Password changed' }),
            h('p', { class: 'auth-msg', text: 'Password changed. Sign in with your new password.' }),
            h('div', { class: 'auth-actions' }, h('a', { class: 'btn btn--primary auth-submit', href: '/signin', text: 'Sign in' })),
          );
        } catch (err) {
          showCallout(live, errorMessage(err));
          submit.disabled = false;
        }
      },
    },
    password.wrap,
    confirm.wrap,
    live,
    submit,
  );

  body.replaceChildren(
    h('h1', { class: 'auth-title', text: 'Reset password' }),
    form,
    h('div', { class: 'auth-links' }, h('a', { class: 'auth-link', href: '/signin', text: 'Back to sign in' })),
  );
  if (!token) showCallout(live, 'This link has expired or was already used.');
  password.input.focus();
}

/** Renders the matching full-screen auth page into `document.body`. */
export function renderAuthPage(pathname: string): void {
  const path = pathname.replace(/\/+$/, '') || '/signin';
  const body = h('div', { class: 'auth-card__body' });
  const card = h(
    'main',
    { class: 'auth-card' },
    h('div', { class: 'brand auth-brand' }, h('span', { class: 'brand__mark', 'aria-hidden': 'true' }), h('span', { text: 'Wayfinder' })),
    body,
  );
  const page = h('div', { class: 'auth-page' }, card);
  document.body.append(page);

  if (path === '/signup') renderSignUp(body);
  else if (path === '/verify') renderVerify(body);
  else if (path === '/forgot') renderForgot(body);
  else if (path === '/reset') renderReset(body);
  else renderSignIn(body);
}
