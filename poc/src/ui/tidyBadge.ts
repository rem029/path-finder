import { store } from '../core/store.ts';
import type { WalkwayCheck } from '../core/walkways.ts';
import type { MapView } from '../scene/mapView.ts';
import { h, icon, toast } from './dom.ts';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Tidy walkways on a floor (button, badge or T), then says what changed. */
export function runTidy(floorId: string | null) {
  if (!floorId) return;
  const r = store.tidyWalkways(floorId);
  if (!r) return;
  const parts: string[] = [];
  if (r.filled) parts.push(`Filled ${plural(r.filled, 'cell')}`);
  if (r.cut) parts.push(`trimmed ${plural(r.cut, 'overlapping walkway')}`);
  if (r.merged) parts.push(`merged into ${plural(r.merged, 'walkway')}`);
  if (r.skipped.length) parts.push(`left ${r.skipped.map((b) => b.label || 'a shaped walkway').join(', ')} as drawn (shaped)`);
  if (r.unreachable.length) {
    const names = r.unreachable.slice(0, 3).map((b) => b.label || 'Unnamed').join(', ');
    const more = r.unreachable.length > 3 ? ` and ${r.unreachable.length - 3} more` : '';
    parts.push(`${plural(r.unreachable.length, 'place')} still can't be reached: ${names}${more} (selected)`);
    store.select(store.selectionFor(r.unreachable.map((b) => b.id)));
  }
  const text = parts.join(' · ') || 'Walkways are already tidy';
  toast(text[0].toUpperCase() + text.slice(1), parts.length > 1 || r.unreachable.length ? 5000 : undefined);
}

/**
 * Bottom bar badge: "12 gaps · 3 overlaps · Tidy" for the active floor, shown only when there is
 * something to tidy. Hovering it marks those cells in the scene.
 */
export class TidyBadge {
  readonly el: HTMLButtonElement;
  private check: WalkwayCheck | null = null;
  private timer = 0;
  private hovering = false;
  private view: MapView;

  constructor(view: MapView) {
    this.view = view;
    this.el = h('button', {
      class: 'tidy-badge', type: 'button', hidden: true,
      onclick: () => { this.preview(false); runTidy(store.activeFloorId); },
      onpointerenter: () => this.preview(true),
      onpointerleave: () => this.preview(false),
      onfocus: () => this.preview(true),
      onblur: () => this.preview(false),
    }) as HTMLButtonElement;
    for (const ev of ['map', 'activeFloor', 'mode'] as const) store.on(ev, () => this.schedule());
    this.schedule();
  }

  /** Counts again shortly after changes (dragging a block fires many). */
  private schedule() {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.refresh(), 250);
  }

  private refresh() {
    const id = store.activeFloorId;
    this.check = store.mode === 'edit' && id ? store.walkwayCheck(id) : null;
    const c = this.check;
    const show = !!c && (c.gaps > 0 || c.overlaps > 0);
    this.el.hidden = !show;
    if (!show) { this.preview(false); return; }
    const parts = [c.gaps ? `${c.gaps} bare cells` : '', c.overlaps ? `${c.overlaps} overlapping` : ''].filter(Boolean);
    this.el.replaceChildren(icon('walk'), h('span', { text: parts.join(' · ') }), h('strong', { text: 'Tidy' }), h('kbd', { text: 'T' }));
    this.el.title = 'Tidy walkways: fill bare floor with walkway and trim walkway that overlaps rooms, obstacles, stairs, escalators or other walkway (T)';
    this.el.setAttribute('aria-label', `Tidy walkways: ${parts.join(', ')} cells`);
    if (this.hovering) this.view.showWalkwayPreview(id, c);
  }

  private preview(on: boolean) {
    this.hovering = on;
    this.view.showWalkwayPreview(on ? store.activeFloorId : null, on ? this.check : null);
  }
}
