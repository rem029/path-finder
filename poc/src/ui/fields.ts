import { FT_PER_M, getSettings } from '../core/settings.ts';
import { h, icon } from './dom.ts';

/** A value-bound form control: `refresh()` pulls the latest value unless the user is editing it. */
export interface Bound {
  el: HTMLElement;
  refresh: () => void;
}

export const SWATCHES = ['#6c8ebf', '#9a7fbf', '#bf6c7a', '#c98b6b', '#d1a54a', '#8fae6f', '#5fa8a0', '#7f9cb3', '#d9d4c7', '#4a4f57'];

export function row(label: string | HTMLElement, control: HTMLElement, hint?: string) {
  return h('div', { class: 'field' },
    typeof label === 'string' ? h('span', { class: 'field__label', text: label }) : label,
    h('div', { class: 'field__control' }, control),
    hint ? h('p', { class: 'field__hint', text: hint }) : null,
  );
}

export function section(title: string, ...children: (HTMLElement | null | false)[]) {
  return h('section', { class: 'insp-section' }, h('h3', { class: 'insp-section__title', text: title }), ...children);
}

export function textField(label: string, get: () => string, set: (v: string) => void, placeholder = ''): Bound {
  const input = h('input', { class: 'input', type: 'text', placeholder, spellcheck: false }) as HTMLInputElement;
  input.addEventListener('input', () => set(input.value));
  input.addEventListener('keydown', (e) => e.key === 'Enter' && input.blur());
  const refresh = () => { if (document.activeElement !== input) input.value = get(); };
  refresh();
  return { el: row(label, input), refresh };
}

/**
 * Numeric input. Dragging the label left/right scrubs the value, like Unity's inspector.
 */
export function numberField(
  label: string, get: () => number, set: (v: number) => void,
  opts: { min?: number; max?: number; step?: number; unit?: string } = {},
): Bound {
  const feet = opts.unit === 'm' && getSettings().units === 'ft';
  const round1 = (v: number) => Math.round(v * 10) / 10;
  const rawMin = opts.min ?? -Infinity;
  const rawMax = opts.max ?? Infinity;
  const rawStep = opts.step ?? 1;
  const min = feet && Number.isFinite(rawMin) ? round1(rawMin * FT_PER_M) : rawMin;
  const max = feet && Number.isFinite(rawMax) ? round1(rawMax * FT_PER_M) : rawMax;
  const step = feet ? Math.max(0.1, round1(rawStep * FT_PER_M)) : rawStep;
  const unit = feet ? 'ft' : opts.unit;

  const read = () => (feet ? round1(get() * FT_PER_M) : get());
  const clamp = (v: number) => feet
    ? Math.min(max, Math.max(min, round1(v)))
    : Math.min(max, Math.max(min, Math.round(v / step) * step));
  const write = (v: number) => {
    const c = clamp(v);
    set(feet ? Math.min(rawMax, Math.max(rawMin, Math.round((c / FT_PER_M) * 1000) / 1000)) : c);
  };
  const input = h('input', { class: 'input input--num', type: 'number', step: String(step) }) as HTMLInputElement;
  if (Number.isFinite(min)) input.min = String(min);
  if (Number.isFinite(max)) input.max = String(max);
  const commit = () => {
    const v = Number(input.value);
    if (Number.isFinite(v) && input.value !== '') write(v);
  };
  input.addEventListener('input', commit);
  input.addEventListener('blur', () => (input.value = fmt(read())));
  input.addEventListener('keydown', (e) => e.key === 'Enter' && input.blur());

  const lab = h('span', { class: 'field__label field__label--scrub', text: label, title: 'Drag to change' });
  lab.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const startX = e.clientX;
    const start = read();
    lab.setPointerCapture(e.pointerId);
    document.body.classList.add('is-scrubbing');
    const move = (ev: PointerEvent) => {
      const px = step < 1 ? 0.05 : 0.15;
      write(start + (ev.clientX - startX) * px * (ev.shiftKey ? 4 : 1));
      input.value = fmt(read());
    };
    const up = () => {
      lab.removeEventListener('pointermove', move);
      document.body.classList.remove('is-scrubbing');
    };
    lab.addEventListener('pointermove', move);
    lab.addEventListener('pointerup', up, { once: true });
  });

  const fmt = (v: number) => String(feet ? round1(v) : Math.round(v * 100) / 100);
  const refresh = () => {
    const v = read();
    if (document.activeElement !== input) input.value = fmt(v);
    up.disabled = v >= max;
    down.disabled = v <= min;
  };

  // Up and down buttons: click for one step, hold to keep stepping (Shift: 10 steps).
  const stepper = (dir: 1 | -1, label: string) => {
    const b = h('button', { class: 'num-step', type: 'button', tabindex: '-1', 'aria-label': `${label} ${dir > 0 ? 'up' : 'down'}`, title: dir > 0 ? 'Increase' : 'Decrease' },
      icon(dir > 0 ? 'up' : 'down')) as HTMLButtonElement;
    let timer = 0;
    const bump = (shift: boolean) => { write(read() + dir * step * (shift ? 10 : 1)); input.value = fmt(read()); refresh(); };
    const stop = () => { clearTimeout(timer); timer = 0; };
    b.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      bump(e.shiftKey);
      const repeat = (delay: number) => { timer = window.setTimeout(() => { bump(e.shiftKey); repeat(Math.max(40, delay * 0.85)); }, delay); };
      repeat(380);
    });
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel'] as const) b.addEventListener(ev, stop);
    return b;
  };
  const up = stepper(1, label), down = stepper(-1, label);
  input.addEventListener('keydown', (e) => {
    // Arrow keys already step a number input; Shift steps by ten.
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && e.shiftKey) {
      e.preventDefault();
      write(read() + (e.key === 'ArrowUp' ? 10 : -10) * step);
      input.value = fmt(read());
    }
  });
  refresh();
  const num = h('div', { class: 'num' }, input, h('div', { class: 'num__steps' }, up, down));
  const control = unit ? h('div', { class: 'input-unit' }, num, h('span', { text: unit })) : num;
  return { el: row(lab, control), refresh };
}

/** Two numbers side by side under one label (X/Y, W/H). */
export function pairField(label: string, a: Bound, b: Bound) {
  const wrap = h('div', { class: 'field field--pair' }, h('span', { class: 'field__label', text: label }),
    h('div', { class: 'pair' }, a.el, b.el));
  return { el: wrap, refresh: () => { a.refresh(); b.refresh(); } };
}

export function colorField(label: string, get: () => string, set: (v: string) => void): Bound {
  const input = h('input', { class: 'color-input', type: 'color', title: 'Custom colour' }) as HTMLInputElement;
  input.addEventListener('input', () => set(input.value));
  const swatches = SWATCHES.map((c) =>
    h('button', {
      class: 'swatch', type: 'button', title: c, style: `--c:${c}`,
      'aria-label': `Colour ${c}`, onclick: () => set(c),
    }),
  );
  const refresh = () => {
    const v = get().toLowerCase();
    if (document.activeElement !== input) input.value = v;
    swatches.forEach((s) => s.classList.toggle('is-active', s.title === v));
  };
  refresh();
  return { el: row(label, h('div', { class: 'swatches' }, input, ...swatches)), refresh };
}

export function selectField<T extends string>(
  label: string, options: { value: T; label: string }[], get: () => T, set: (v: T) => void,
): Bound {
  const select = h('select', { class: 'input' },
    ...options.map((o) => h('option', { value: o.value, text: o.label }))) as HTMLSelectElement;
  select.addEventListener('change', () => set(select.value as T));
  const refresh = () => { select.value = get(); };
  refresh();
  return { el: row(label, select), refresh };
}

export function segmented<T extends string>(
  label: string, options: { value: T; label: string; title?: string }[], get: () => T, set: (v: T) => void,
): Bound {
  const buttons = options.map((o) =>
    h('button', { class: 'seg__btn', type: 'button', text: o.label, title: o.title ?? o.label, onclick: () => set(o.value) }),
  );
  const refresh = () => buttons.forEach((b, i) => b.classList.toggle('is-active', options[i].value === get()));
  refresh();
  return { el: row(label, h('div', { class: 'seg' }, ...buttons)), refresh };
}
