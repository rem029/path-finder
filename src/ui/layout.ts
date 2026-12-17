import { h, icon } from './dom.ts';

export type Side = 'left' | 'right';
export type LayoutMode = 'phone' | 'compact' | 'wide';

const PHONE = window.matchMedia('(max-width: 760px)');
const COMPACT = window.matchMedia('(max-width: 1100px)');
const STORE_KEY = 'wayfinder:panels';

/**
 * Side panels at three sizes:
 *  wide    (>1100px)  docked; hiding one gives the scene its width (remembered)
 *  compact (761–1100) slide over the scene, closed by default (unfolded foldables, tablets)
 *  phone   (≤760px)   left is a drawer, right is a bottom sheet
 */
export function layoutMode(): LayoutMode {
  return PHONE.matches ? 'phone' : COMPACT.matches ? 'compact' : 'wide';
}

const body = document.body.classList;
const openClass = (side: Side, mode: LayoutMode) =>
  side === 'left' ? 'drawer-open' : mode === 'phone' ? 'sheet-open' : 'panel-open';

export function isPanelVisible(side: Side) {
  const mode = layoutMode();
  if (mode === 'wide') return !body.contains(side === 'left' ? 'hide-left' : 'hide-right');
  return body.contains(openClass(side, mode));
}

export function togglePanel(side: Side, show = !isPanelVisible(side)) {
  const mode = layoutMode();
  if (mode === 'wide') {
    body.toggle(side === 'left' ? 'hide-left' : 'hide-right', !show);
    localStorage.setItem(STORE_KEY, JSON.stringify({ left: !body.contains('hide-left'), right: !body.contains('hide-right') }));
  } else {
    body.toggle(openClass(side, mode), show);
    // Overlays: only one at a time so they never stack on a small screen.
    if (show && mode === 'compact') body.remove(openClass(side === 'left' ? 'right' : 'left', mode));
  }
}

/** Closes overlay panels (compact/phone drawer) after picking something in them. */
export function closeOverlays() {
  if (layoutMode() !== 'wide') body.remove('drawer-open', 'panel-open');
}

/** A top-bar button that shows/hides one side panel and reflects its state. */
export function panelToggle(side: Side, label: string) {
  const btn = h('button', {
    class: `btn btn--icon panel-toggle panel-toggle--${side}`,
    title: `${label} (${side === 'left' ? '[' : ']'})`,
    onclick: () => togglePanel(side),
  }, icon(side === 'left' ? 'panelLeft' : 'panelRight')) as HTMLButtonElement;
  const sync = () => {
    const on = isPanelVisible(side);
    btn.classList.toggle('is-active', on);
    btn.setAttribute('aria-pressed', String(on));
    btn.setAttribute('aria-label', `${on ? 'Hide' : 'Show'} ${label.toLowerCase()}`);
  };
  new MutationObserver(sync).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  PHONE.addEventListener('change', sync);
  COMPACT.addEventListener('change', sync);
  sync();
  return btn;
}

/** Restores the docked panel state saved on wide screens. */
export function restorePanels() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}');
    body.toggle('hide-left', s.left === false);
    body.toggle('hide-right', s.right === false);
  } catch {
    /* ignore bad storage */
  }
  // Moving between sizes (folding/unfolding) starts overlays closed.
  const reset = () => body.remove('drawer-open', 'panel-open');
  PHONE.addEventListener('change', reset);
  COMPACT.addEventListener('change', reset);
}
