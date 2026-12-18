import { getSettings } from '../core/settings.ts';
import { SHOW_TYPES, store } from '../core/store.ts';
import { BLOCK_TYPES } from '../core/types.ts';
import type { Viewport } from '../scene/viewport.ts';
import { isTyping, toast } from './dom.ts';
import type { Toolbar } from './toolbar.ts';
import { togglePanel } from './layout.ts';
import { runTidy } from './tidyBadge.ts';
import { runMerge } from './mergeAction.ts';

/** Unity-like keyboard shortcuts. */
export function bindShortcuts(vp: Viewport, toolbar: Toolbar, isBlocked?: () => boolean) {
  window.addEventListener('keydown', (e) => {
    if (isBlocked?.()) return;
    if (isTyping(e)) {
      if (e.key === 'Escape') (e.target as HTMLElement).blur();
      return;
    }
    const ctrl = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (!ctrl && !e.altKey && (e.key === '[' || e.key === ']')) {
      togglePanel(e.key === '[' ? 'left' : 'right');
      return;
    }
    if (!ctrl && !e.altKey && key === 'l') { e.preventDefault(); vp.toggleLabels(); return; }
    if (store.readOnly) {
      if (key === 'f') { e.preventDefault(); vp.frameAll(true); }
      return;
    }

    // While flying (right mouse held), WASD/QE move the camera instead.
    if (vp.cam.flying && !ctrl && ['w', 'a', 's', 'd', 'q', 'e'].includes(key)) return;

    if (ctrl && key === 'p') { e.preventDefault(); store.setMode(store.mode === 'play' ? 'edit' : 'play'); return; }
    if (ctrl && key === 's') { e.preventDefault(); store.save(); return; }
    if (ctrl && key === 'z') { e.preventDefault(); e.shiftKey ? store.redo() : store.undo(); return; }
    if (ctrl && key === 'y') { e.preventDefault(); store.redo(); return; }
    if (e.altKey && /^[1-9]$/.test(e.key)) {
      const v = store.map?.settings.views[Number(e.key) - 1];
      if (v) { e.preventDefault(); vp.cam.setView(v); vp.cube.syncLabel(); }
      return;
    }
    if (ctrl && e.altKey && key === 'v') { e.preventDefault(); toolbar.saveView(); return; }
    if (key === 'f') { e.preventDefault(); e.shiftKey ? vp.frameAll(true) : vp.focusSelection(); return; }
    if (e.key === 'PageUp') { e.preventDefault(); store.stepFloor(1); return; }
    if (e.key === 'PageDown') { e.preventDefault(); store.stepFloor(-1); return; }

    if (store.mode !== 'edit') {
      if (e.key === 'Escape') store.setMode('edit');
      return;
    }
    const ids = store.selectedIds();
    const sel = store.selection;
    const name = () => {
      if (sel?.kind === 'group') return store.group(sel.id)?.name ?? 'group';
      if (ids.length > 1) return `${ids.length} blocks`;
      return store.block(ids[0])?.label || 'block';
    };
    if (ctrl && key === 'a') { e.preventDefault(); store.selectAll(); return; }
    if (ctrl && key === 'd') { e.preventDefault(); store.duplicateBlocks(ids); return; }
    if (ctrl && key === 'm') { e.preventDefault(); runMerge(ids, 'Press Ctrl+M again.'); return; }
    if (ctrl && key === 'g') {
      e.preventDefault();
      if (e.shiftKey) {
        if (sel?.kind === 'group') { const n = name(); store.ungroup(sel.id); toast(`Ungrouped ${n}`); }
        else if (ids.some((id) => store.block(id)?.groupId)) {
          store.removeFromGroup(ids);
          const parents = new Set(ids.map((id) => store.block(id)?.groupId ?? null));
          const only = parents.size === 1 ? store.group([...parents][0]) : null;
          toast(only ? `Moved to ${only.name}` : parents.size === 1 && parents.has(null) ? 'Removed from the group' : 'Moved up one level');
        }
      } else if (ids.length && sel?.kind !== 'group') {
        const g = store.groupSelection(ids);
        if (g) toast(`Grouped ${ids.length} block${ids.length > 1 ? 's' : ''} as “${g.name}”`);
      }
      return;
    }
    if (ctrl && (key === 'c' || key === 'v') && !e.altKey) {
      // Leave text selections and the browser's own copy alone unless a block is involved.
      if (window.getSelection()?.toString()) return;
      e.preventDefault();
      if (key === 'c' && ids.length) {
        if (e.shiftKey) {
          const b = store.block(ids[0])!;
          store.copyProps(b.id);
          toast(`Copied the properties of ${b.label || 'this block'}`);
        } else { store.copyBlocks(ids); toast(`Copied ${name()}`); }
      } else if (key === 'v') {
        if (e.shiftKey) {
          if (!ids.length) toast('Select blocks to paste properties onto');
          else if (!store.propsClip) toast('Nothing copied yet: Ctrl Shift C copies a block\'s properties');
          else { const n = store.pasteProps(ids); toast(n ? `Pasted properties onto ${n} block${n > 1 ? 's' : ''}` : 'Already the same'); }
        } else {
          const pasted = store.pasteBlocks();
          const what = pasted.length === 1 ? pasted[0].label || 'block' : `${pasted.length} blocks`;
          toast(pasted.length ? `Pasted ${what} on ${store.activeFloor()?.name ?? 'this floor'}` : 'Nothing copied yet: Ctrl C copies the selected blocks');
        }
      }
      return;
    }
    // Arrow keys nudge the selection by the configured step (Shift: 5×).
    if (!ctrl && !e.altKey && ids.length && e.key.startsWith('Arrow')) {
      e.preventDefault();
      const step = getSettings().nudge * (e.shiftKey ? 5 : 1);
      const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key as 'ArrowLeft'];
      if (d) store.moveBlocks(ids, d[0], d[1], 'nudge');
      return;
    }
    if (ctrl || e.altKey) return;

    // Shift 1–7: show or hide a block type while editing (the Show menu).
    const digit = /^Digit([1-9])$/.exec(e.code)?.[1];
    if (e.shiftKey && digit && SHOW_TYPES[Number(digit) - 1]) {
      e.preventDefault();
      const t = SHOW_TYPES[Number(digit) - 1];
      store.toggleShow(t.key);
      toast(`${t.label} ${t.types.every((x) => store.hiddenTypes.has(x)) ? 'hidden' : 'shown'}`);
      return;
    }
    if (key === 't') { e.preventDefault(); runTidy(store.activeFloorId); return; }

    if (store.tool === 'place') {
      if (key === 'r') { e.preventDefault(); store.turnPlace(); return; }
      if (e.key === '-' || e.key === '_') { e.preventDefault(); store.scalePlace(-1); return; }
      if (e.key === '=' || e.key === '+') { e.preventDefault(); store.scalePlace(1); return; }
    }

    if (key === 'q') store.setTool('hand');
    else if (key === 'w') store.setTool('move');
    else if (key === 'r') store.setTool('scale');
    else if (key === 'e') store.setTool('rotate');
    else if (/^[1-9]$/.test(e.key) && BLOCK_TYPES[Number(e.key) - 1]) store.pickBlock(BLOCK_TYPES[Number(e.key) - 1]);
    else if (e.key === '0' && BLOCK_TYPES[9]) store.pickBlock(BLOCK_TYPES[9]);
    else if (e.key === 'Escape') {
      if (vp.tools.cancelDrag()) return;
      if (store.tool === 'draw' || store.tool === 'place') store.setTool('move');
      else if (store.multiSelect) store.setMultiSelect(false);
      else store.select(null);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      if (ids.length) { e.preventDefault(); store.deleteBlocks(ids); }
    }
  });
}
