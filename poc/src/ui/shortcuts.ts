import { store } from '../core/store.ts';
import { BLOCK_TYPES } from '../core/types.ts';
import type { Viewport } from '../scene/viewport.ts';
import { isTyping } from './dom.ts';
import type { Toolbar } from './toolbar.ts';
import { togglePanel } from './layout.ts';

/** Unity-like keyboard shortcuts. */
export function bindShortcuts(vp: Viewport, toolbar: Toolbar) {
  window.addEventListener('keydown', (e) => {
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
    if (ctrl && key === 'd') {
      e.preventDefault();
      const b = store.selectedBlock();
      if (b) store.duplicateBlock(b.id);
      return;
    }
    if (ctrl || e.altKey) return;

    if (key === 'q') store.setTool('hand');
    else if (key === 'w') store.setTool('move');
    else if (key === 'r') store.setTool('scale');
    else if (/^[1-6]$/.test(e.key)) store.setTool('draw', BLOCK_TYPES[Number(e.key) - 1]);
    else if (e.key === 'Escape') {
      if (store.tool === 'draw') store.setTool('move');
      else store.select(null);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      const b = store.selectedBlock();
      if (b) { e.preventDefault(); store.deleteBlock(b.id); }
    }
  });
}
