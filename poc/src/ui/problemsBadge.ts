import { findProblems, type Problem } from '../core/checks.ts';
import { store } from '../core/store.ts';
import { h, icon } from './dom.ts';

/**
 * Bottom-bar warning badge ("2 problems") and popover list for unreachable floors and places.
 * Editor only; hidden in Play mode and when there are no problems.
 */
export class ProblemsBadge {
  readonly el: HTMLElement;
  private btn: HTMLButtonElement;
  private list: HTMLElement;
  private problems: Problem[] = [];
  private stale = true;
  private timer = 0;

  constructor() {
    this.btn = h('button', {
      class: 'problems-badge',
      type: 'button',
      'aria-haspopup': 'dialog',
      'aria-expanded': 'false',
      onclick: () => (this.list.hidden ? this.open() : this.close()),
    }) as HTMLButtonElement;
    this.list = h('div', {
      class: 'problems-list',
      role: 'dialog',
      'aria-label': 'Problems',
      hidden: true,
    });
    this.el = h('div', { class: 'problems-anchor', hidden: true }, this.list, this.btn);

    store.on('map', () => {
      this.stale = true;
      this.schedule();
    });
    store.on('mode', () => {
      if (store.mode !== 'edit') {
        this.close();
        this.el.hidden = true;
        return;
      }
      this.schedule();
    });

    document.addEventListener('pointerdown', (e) => {
      if (!this.list.hidden && !this.el.contains(e.target as Node)) this.close();
    });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !this.list.hidden) {
        e.stopPropagation();
        this.close();
        this.btn.focus();
      }
    }, true);

    this.schedule();
  }

  /** Latest list of problems (recomputed immediately if stale). */
  getProblems(): Problem[] {
    if (this.stale) this.compute();
    return this.problems;
  }

  /** Opens the problems list above the badge (recomputing if stale). */
  open() {
    if (store.mode !== 'edit' || !store.map) return;
    this.refresh();
    if (!this.problems.length) return;
    this.renderList();
    this.list.hidden = false;
    this.btn.setAttribute('aria-expanded', 'true');
  }

  /** Closes the problems list. */
  close() {
    if (this.list.hidden) return;
    this.list.hidden = true;
    this.btn.setAttribute('aria-expanded', 'false');
  }

  /** Counts again shortly after map changes (dragging a block fires many). */
  private schedule() {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.refresh(), 400);
  }

  private compute() {
    this.problems = store.map ? findProblems(store.map) : [];
    this.stale = false;
  }

  private refresh() {
    clearTimeout(this.timer);
    if (store.mode !== 'edit' || !store.map) {
      this.close();
      this.el.hidden = true;
      return;
    }
    this.compute();
    const n = this.problems.length;
    this.el.hidden = n === 0;
    if (!n) {
      this.close();
      return;
    }
    const label = `${n} ${n === 1 ? 'problem' : 'problems'}`;
    this.btn.replaceChildren(
      icon('alert'),
      h('span', { class: 'problems-badge__label' },
        h('span', { text: String(n) }),
        h('span', { class: 'problems-badge__word', text: n === 1 ? ' problem' : ' problems' }),
      ),
    );
    this.btn.title = label;
    this.btn.setAttribute('aria-label', label);
    if (!this.list.hidden) this.renderList();
  }

  private renderList() {
    const n = this.problems.length;
    const head = h('div', { class: 'problems-list__head' },
      h('span', { class: 'problems-list__title', text: `${n} ${n === 1 ? 'problem' : 'problems'}` }),
      h('button', {
        class: 'problems-list__close',
        type: 'button',
        title: 'Close',
        'aria-label': 'Close problems',
        onclick: () => this.close(),
      }, icon('x', 'icon icon--sm')),
    );
    const items = h('div', { class: 'problems-list__items' },
      ...this.problems.map((p) => h('button', {
        class: 'problems-list__item',
        type: 'button',
        onclick: () => this.pick(p),
      },
        icon(p.target.kind === 'floor' ? 'layers' : 'alert', 'icon icon--sm'),
        h('span', { text: p.text }),
      )),
    );
    this.list.replaceChildren(head, items);
  }

  private pick(p: Problem) {
    if (p.target.kind === 'block') {
      store.select(store.selectionFor([p.target.id]));
      store.focus('block', p.target.id);
    } else {
      store.select({ kind: 'floor', id: p.target.id });
      store.focus('floor', p.target.id);
    }
  }
}
