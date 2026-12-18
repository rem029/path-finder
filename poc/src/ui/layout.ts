import { h, icon } from './dom.ts';

export type Side = 'left' | 'right';
export type LayoutMode = 'phone' | 'compact' | 'wide';

const PHONE = window.matchMedia('(max-width: 760px)');
const COMPACT = window.matchMedia('(max-width: 1100px)');
const COMPACT_BOTH = window.matchMedia('(min-width: 1000px)');
const STORE_KEY_WIDE = 'wayfinder:panels';
const STORE_KEY_COMPACT = 'wayfinder:panels:compact';

/**
 * Side panels at three sizes:
 *  wide    (>1100px)  docked; hiding one gives the scene its width (remembered)
 *  compact (761–1100) docked with narrower widths (remembered separately)
 *  phone   (≤760px)   left is a drawer, right is a bottom sheet
 */
export function layoutMode(): LayoutMode {
  return PHONE.matches ? 'phone' : COMPACT.matches ? 'compact' : 'wide';
}

const body = document.body.classList;
const storeKey = (mode: Exclude<LayoutMode, 'phone'>) => (mode === 'compact' ? STORE_KEY_COMPACT : STORE_KEY_WIDE);

export function isPanelVisible(side: Side) {
  if (layoutMode() === 'phone') return body.contains(side === 'left' ? 'drawer-open' : 'sheet-open');
  return !body.contains(side === 'left' ? 'hide-left' : 'hide-right');
}

export function togglePanel(side: Side, show = !isPanelVisible(side)) {
  const mode = layoutMode();
  if (mode === 'phone') {
    body.toggle(side === 'left' ? 'drawer-open' : 'sheet-open', show);
    return;
  }
  body.toggle(side === 'left' ? 'hide-left' : 'hide-right', !show);
  localStorage.setItem(storeKey(mode), JSON.stringify({ left: !body.contains('hide-left'), right: !body.contains('hide-right') }));
}

/** Closes the overlay drawer on phones after picking something in it. */
export function closeOverlays() {
  if (layoutMode() === 'phone') body.remove('drawer-open');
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

function applyDocked() {
  const mode = layoutMode();
  if (mode === 'phone') return;
  let stored: { left?: boolean; right?: boolean } | null = null;
  try {
    const raw = localStorage.getItem(storeKey(mode));
    if (raw) stored = JSON.parse(raw);
  } catch {
    /* ignore bad storage */
  }
  if (stored && typeof stored === 'object') {
    body.toggle('hide-left', stored.left === false);
    body.toggle('hide-right', stored.right === false);
  } else if (mode === 'compact') {
    // Default on compact: both shown at ≥1000px; narrower shows only the Inspector.
    body.toggle('hide-left', !COMPACT_BOTH.matches);
    body.remove('hide-right');
  } else {
    body.remove('hide-left', 'hide-right');
  }
}

/** Restores the docked panel state saved for the current size (wide or compact). */
export function restorePanels() {
  applyDocked();
  // Moving between sizes (folding/unfolding/resizing) closes the phone drawer and loads the size's docked state.
  const onSizeChange = () => {
    body.remove('drawer-open');
    applyDocked();
  };
  PHONE.addEventListener('change', onSizeChange);
  COMPACT.addEventListener('change', onSizeChange);
  COMPACT_BOTH.addEventListener('change', () => {
    if (layoutMode() !== 'compact') return;
    try {
      if (!localStorage.getItem(STORE_KEY_COMPACT)) applyDocked();
    } catch {
      applyDocked();
    }
  });
}
