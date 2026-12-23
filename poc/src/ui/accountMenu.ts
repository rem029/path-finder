/**
 * Account avatar button and popover in the editor top bar (plan 09, step 4).
 * Lets the signed-in user edit their name, email or password, or sign out.
 */
import { api } from '../core/api.ts';
import { currentUser, onCurrentUser, setCurrentUser } from '../core/session.ts';
import { PASSWORD_RULE, passwordProblem } from './authPages.ts';
import { h, icon, toast } from './dom.ts';

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export class AccountMenu {
  readonly el: HTMLElement;
  private btn: HTMLButtonElement;
  private menu: HTMLElement;
  private mode: 'menu' | 'edit' = 'menu';

  constructor() {
    this.btn = h('button', {
      class: 'account-btn',
      type: 'button',
      title: 'Account',
      'aria-label': 'Account',
      'aria-haspopup': 'dialog',
      'aria-expanded': 'false',
      text: '?',
      onclick: () => (this.menu.hidden ? this.open() : this.close()),
    }) as HTMLButtonElement;

    this.menu = h('div', {
      class: 'menu menu--right menu--account',
      hidden: true,
      role: 'dialog',
      'aria-label': 'Account',
    });

    this.el = h('div', { class: 'menu-anchor' }, this.btn, this.menu);

    document.addEventListener('pointerdown', (e) => {
      if (!this.menu.hidden && !this.el.contains(e.target as Node)) this.close();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !this.menu.hidden) {
        e.stopPropagation();
        this.close(true);
      }
    });

    onCurrentUser(() => this.refresh());
    this.refresh();
  }

  private refresh(): void {
    const user = currentUser();
    this.btn.textContent = user ? initials(user.name) : '?';
    this.btn.title = user ? `${user.name} (${user.email})` : 'Account';
    if (!this.menu.hidden && this.mode === 'menu') this.renderMenu();
  }

  private open(): void {
    this.mode = 'menu';
    this.renderMenu();
    this.menu.hidden = false;
    this.btn.setAttribute('aria-expanded', 'true');
  }

  private close(refocus = false): void {
    if (this.menu.hidden) return;
    this.menu.hidden = true;
    this.btn.setAttribute('aria-expanded', 'false');
    if (refocus) this.btn.focus();
  }

  private renderMenu(): void {
    const user = currentUser();
    this.menu.classList.remove('menu--account-edit');
    this.menu.replaceChildren(
      h(
        'div',
        { class: 'account-head' },
        h('div', { class: 'account-head__name', text: user?.name ?? '' }),
        h('div', { class: 'account-head__email muted', text: user?.email ?? '' }),
      ),
      h('div', { class: 'menu__sep' }),
      h('button', {
        class: 'menu__item',
        type: 'button',
        text: 'Account…',
        onclick: () => {
          this.mode = 'edit';
          this.renderEdit();
        },
      }),
      h('button', {
        class: 'menu__item',
        type: 'button',
        text: 'Sign out',
        onclick: async () => {
          await api.logout().catch(() => {});
          try {
            localStorage.removeItem('wayfinder:map');
          } catch {
            /* ignore */
          }
          location.assign('/signin');
        },
      }),
    );
  }

  private renderEdit(): void {
    const user = currentUser();
    if (!user) return;
    this.menu.classList.add('menu--account-edit');

    const mkField = (id: string, label: string, props: Record<string, unknown>, hint?: string) => {
      const input = h('input', { class: 'input', id, ...props }) as HTMLInputElement;
      const wrap = h(
        'div',
        { class: 'auth-field' },
        h('label', { class: 'auth-label', for: id, text: label }),
        input,
        hint ? h('p', { class: 'auth-rule', text: hint }) : null,
      );
      return { wrap, input };
    };

    const name = mkField('acct-name', 'Name', {
      type: 'text',
      autocomplete: 'name',
      required: true,
      maxlength: '80',
      value: user.name,
    });
    const email = mkField('acct-email', 'Email', {
      type: 'email',
      autocomplete: 'email',
      required: true,
      value: user.email,
    });
    const newPw = mkField(
      'acct-new-pw',
      'New password (optional)',
      { type: 'password', autocomplete: 'new-password' },
      PASSWORD_RULE,
    );
    const curPw = mkField('acct-cur-pw', 'Current password', {
      type: 'password',
      autocomplete: 'current-password',
      required: true,
    });
    const live = h('div', { class: 'auth-live', 'aria-live': 'polite' });
    const saveBtn = h('button', { class: 'btn btn--primary', type: 'submit', text: 'Save' }) as HTMLButtonElement;
    const cancelBtn = h('button', {
      class: 'btn',
      type: 'button',
      text: 'Cancel',
      onclick: () => this.close(true),
    });

    const showErr = (text: string) => {
      if (!text) {
        live.replaceChildren();
        return;
      }
      live.replaceChildren(h('div', { class: 'callout callout--warn auth-callout' }, icon('alert'), h('p', { text })));
    };

    const form = h(
      'form',
      {
        class: 'account-form',
        onsubmit: async (e: Event) => {
          e.preventDefault();
          showErr('');
          const pw = newPw.input.value;
          if (pw) {
            const problem = passwordProblem(pw);
            if (problem) {
              showErr(problem);
              newPw.input.focus();
              return;
            }
          }
          saveBtn.disabled = true;
          try {
            const res = await api.updateMe({
              name: name.input.value.trim(),
              email: email.input.value.trim(),
              ...(pw ? { password: pw } : {}),
              currentPassword: curPw.input.value,
            });
            setCurrentUser(res.user);
            toast('Saved');
            this.close();
          } catch (err) {
            showErr(err instanceof Error && err.message ? err.message : 'Could not save changes.');
            saveBtn.disabled = false;
          }
        },
      },
      h('h3', { class: 'settings__title', text: 'Account' }),
      name.wrap,
      email.wrap,
      newPw.wrap,
      curPw.wrap,
      live,
      h('div', { class: 'account-form__actions' }, cancelBtn, saveBtn),
    );

    this.menu.replaceChildren(form);
    name.input.focus();
  }
}
