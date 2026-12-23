import './style.css';
import { api } from './core/api.ts';
import { setCurrentUser } from './core/session.ts';
import { getSettings, onSettings, syncSettingsWithAccount } from './core/settings.ts';
import { store } from './core/store.ts';
import { Viewport } from './scene/viewport.ts';
import { Hierarchy } from './ui/hierarchy.ts';
import { Inspector } from './ui/inspector.ts';
import { Palette } from './ui/palette.ts';
import { PlayPanel } from './ui/playPanel.ts';
import { h } from './ui/dom.ts';
import { FloorToggle } from './ui/floorToggle.ts';
import { bindShortcuts } from './ui/shortcuts.ts';
import { Toolbar } from './ui/toolbar.ts';
import { MapsPage } from './ui/mapsPage.ts';
import { TidyBadge } from './ui/tidyBadge.ts';
import { ProblemsBadge } from './ui/problemsBadge.ts';
import { QuickBar } from './ui/quickBar.ts';
import type { VisitorCamera } from './core/types.ts';
import { applyTheme, themeOf } from './core/theme.ts';
import { closeOverlays, restorePanels } from './ui/layout.ts';
import { isAuthPath, renderAuthPage } from './ui/authPages.ts';
import { applyEditorLook } from './ui/settingsPanel.ts';

const $ = (id: string) => document.getElementById(id)!;
const isPhone = () => window.matchMedia('(max-width: 760px)').matches;

/** /v/<publishId> is the read-only visitor view of a published map. */
const publishId = location.pathname.match(/^\/v\/([A-Za-z0-9-]+)(?:\/[^/]+)?\/?$/)?.[1] ?? null;
store.readOnly = !!publishId;
document.body.classList.toggle('is-visitor', store.readOnly);
if (!store.readOnly) {
  restorePanels();
  const initSettings = getSettings();
  applyEditorLook(initSettings.look);
  document.body.classList.toggle('hide-hints', !initSettings.hints);
}

const viewport = new Viewport($('viewport'));
if (!store.readOnly) {
  let lastLook = getSettings().look;
  onSettings((s) => {
    if (s.look !== lastLook) {
      lastLook = s.look;
      applyEditorLook(s.look);
      viewport.cube.retheme();
    }
    document.body.classList.toggle('hide-hints', !s.hints);
    if (store.snap !== s.snap) store.setSnap(s.snap);
    if (store.rotateSnap !== s.rotateSnap) store.setRotateSnap(s.rotateSnap);
    if (store.placeMode !== s.placeMode) store.setPlaceMode(s.placeMode);
    if (viewport.mapView.labelMode !== s.labels) viewport.setLabelMode(s.labels);
  });
}
// Visitors get a bottom "Where to?" sheet over the scene; editors use the right panel.
const where = h('section', { class: 'where', id: 'where', 'aria-label': 'Find your way' });
if (store.readOnly) {
  $('viewport').append(where);
}
const play = new PlayPanel(store.readOnly ? where : $('inspector'));
const palette = store.readOnly ? null : new Palette($('palette'), $('hint'), viewport.tools);
const floorToggle = new FloorToggle($('viewport'), palette?.floorMenu);
if (store.readOnly) {
  // Keep the building framed beside the panel as it opens, closes or changes size:
  // a bottom sheet on phones and tablets, a left side panel (like a maps app) on wide screens.
  viewport.mountLabels(floorToggle.foot);
  // Wider than a phone, the panel sits in the bottom-left corner; the building is framed to its right.
  const wide = window.matchMedia('(min-width: 761px)');
  const sync = () => {
    const side = wide.matches;
    const open = !where.classList.contains('is-collapsed');
    const bottom = side ? 0 : where.offsetHeight;
    viewport.setInsets(bottom, side && open ? where.offsetLeft + where.offsetWidth : 0);
    document.body.style.setProperty('--sheet-inset', `${bottom}px`);
  };
  new ResizeObserver(sync).observe(where);
  new MutationObserver(sync).observe(where, { attributes: true, attributeFilter: ['class'] });
  wide.addEventListener('change', sync);
}
viewport.tools.onPlayPick = (id) => play.pick(id);
const inspector = store.readOnly ? null : new Inspector($('inspector'));
let problemsBadge: ProblemsBadge | null = null;
if (!store.readOnly) {
  new Hierarchy($('hierarchy'));
  problemsBadge = new ProblemsBadge();
  $('viewport-stack').prepend(h('div', { class: 'badge-row' }, problemsBadge.el, new TidyBadge(viewport.mapView).el));
  $('viewport').append(new QuickBar(viewport).el);
} else {
  const coarse = window.matchMedia('(pointer: coarse)').matches;
  $('hint').textContent = coarse
    ? 'Drag to look around · pinch to zoom · tap a place for details'
    : 'Drag to move · right-drag to turn · scroll to zoom · click a place for details';
  // The hint has done its job once the visitor has moved the map.
  $('viewport').addEventListener('pointerdown', () => $('hint').classList.add('is-done'), { once: true });
}

store.on('mode', (mode) => {
  document.body.classList.toggle('is-playing', mode === 'play');
  if (mode === 'edit') inspector?.render();
  document.body.classList.toggle('sheet-open', mode === 'play');
});

// Phone layout: the hierarchy is a drawer and the inspector a bottom sheet.
const scrim = $('scrim');
const syncScrim = () => (scrim.hidden = !document.body.classList.contains('drawer-open'));
new MutationObserver(syncScrim).observe(document.body, { attributes: true, attributeFilter: ['class'] });
// Once a route is found, drop the sheet to its peek row so the route is visible.
store.on('route', (route) => {
  if (route?.found && isPhone()) document.body.classList.remove('sheet-open');
});
scrim.addEventListener('click', closeOverlays);
$('inspector').addEventListener('click', (e) => {
  const head = (e.target as HTMLElement).closest('.panel__head');
  if (head && isPhone()) document.body.classList.toggle('sheet-open');
});
// Phones in Play mode: keep the floor pill row sitting just above the bottom sheet.
if (!store.readOnly) {
  const inspectorEl = $('inspector');
  const phoneMq = window.matchMedia('(max-width: 760px)');
  const syncSheetInset = () => {
    if (!phoneMq.matches || !document.body.classList.contains('is-playing')) {
      document.body.style.setProperty('--sheet-inset', '0px');
      return;
    }
    const open = document.body.classList.contains('sheet-open');
    const safeBottom = parseFloat(getComputedStyle(inspectorEl).paddingBottom) || 0;
    const visible = open ? inspectorEl.offsetHeight : 52 + safeBottom;
    document.body.style.setProperty('--sheet-inset', `${visible}px`);
  };
  new ResizeObserver(syncSheetInset).observe(inspectorEl);
  new MutationObserver(syncSheetInset).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  phoneMq.addEventListener('change', syncSheetInset);
  syncSheetInset();
}

const mapsPage = store.readOnly ? null : new MapsPage(loadMap);
const toolbar = new Toolbar($('topbar'), viewport, () => mapsPage?.open(), problemsBadge ? () => problemsBadge.open() : undefined);
bindShortcuts(viewport, toolbar, () => !!mapsPage?.isOpen || !!$('app').hidden);

async function loadMap(id: string) {
  if (store.saveStatus !== 'saved') await store.save();
  const map = await api.getMap(id);
  store.setMode('edit');
  store.load(map);
  localStorage.setItem('wayfinder:map', id);
  history.replaceState(null, '', `?map=${id}`);
  document.title = `${map.name} · Wayfinder`;
  viewport.frameAll();
  toolbar.refreshPublish();
}

async function loadVisitor(id: string) {
  const map = await api.getPublic(id);
  // "Show only when needed" floors start hidden; the play panel reveals them for a screen or route.
  // The play panel then shows only the floor that matters (see PlayPanel.syncFloors).
  map.floors.forEach((f) => f.onDemand && (f.visible = false));
  applyTheme(themeOf(map.settings.theme), { ui: true, target: document.body });
  store.load(map);
  store.setMode('play');
  document.title = `${map.name} · Find your way`;
  const vs = map.settings.visitor ?? { camera: 'free', start: null };
  setupVisitorCamera(vs.camera);
  viewport.frameAll();
  play.start();
  // start() may have narrowed the visible floors; reframe unless it already focused a screen or a route.
  if (!store.route?.found && !play.lockedFrom) {
    const startView = vs.start !== null ? map.settings.views[vs.start] : null;
    if (startView) viewport.cam.setView(startView);
    else viewport.frameAll();
  }
}

/** Applies the camera the editor chose when publishing, and the view buttons it offered. */
function setupVisitorCamera(camera: VisitorCamera) {
  viewport.cam.lock = camera;
  document.body.dataset.camera = camera;
  if (camera === 'top') viewport.cam.setOrtho(true);
  viewport.cube.syncLabel();
  const coarse = window.matchMedia('(pointer: coarse)').matches;
  if (camera !== 'free') {
    $('hint').textContent = coarse
      ? 'Drag to move · pinch to zoom · tap a place for details'
      : 'Drag to move · scroll to zoom · click a place for details';
  }
  const views = (store.map?.settings.views ?? []).filter((v) => v.visitor);
  if (!views.length) return;
  $('viewport').append(h('div', { class: 'visitor-views', role: 'group', 'aria-label': 'Views' },
    ...views.map((v) => h('button', { class: 'chip', onclick: () => { viewport.cam.setView(v); viewport.cube.syncLabel(); } }, v.name))));
}

window.addEventListener('beforeunload', (e) => {
  if (store.saveStatus === 'dirty' || store.saveStatus === 'saving') {
    store.save();
    e.preventDefault();
  }
});

(async () => {
  try {
    if (publishId) {
      await loadVisitor(publishId);
    } else {
      const { user } = await api.me();
      const path = location.pathname.replace(/\/+$/, '') || '/';
      const authPage = isAuthPath(path);
      if (user && authPage && path !== '/verify' && path !== '/reset') {
        location.assign('/');
        return;
      }
      if (authPage || !user) {
        $('app').hidden = true;
        $('loading').remove();
        renderAuthPage(authPage ? path : '/signin');
        return;
      }
      setCurrentUser(user);
      await syncSettingsWithAccount().catch(() => {});
      const maps = (await api.listMaps()).filter((m) => !m.archivedAt);
      const wanted = new URLSearchParams(location.search).get('map') ?? localStorage.getItem('wayfinder:map');
      const id = maps.find((m) => m.id === wanted)?.id ?? maps[0]?.id ?? (await api.createMap('Untitled map')).id;
      await loadMap(id);
    }
    $('loading').remove();
  } catch (err) {
    $('loading').replaceChildren(h('div', { class: 'load-error' },
      h('p', { text: publishId
        ? 'This map isn’t available. The link may be mistyped, or the map was unpublished.'
        : `Could not load the map: ${(err as Error).message}` }),
      h('button', { class: 'btn', onclick: () => location.reload() }, 'Try again')));
  }
})();
