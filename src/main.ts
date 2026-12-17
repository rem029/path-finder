import './style.css';
import { api } from './core/api.ts';
import { store } from './core/store.ts';
import { Viewport } from './scene/viewport.ts';
import { Hierarchy } from './ui/hierarchy.ts';
import { Inspector } from './ui/inspector.ts';
import { Palette } from './ui/palette.ts';
import { PlayPanel } from './ui/playPanel.ts';
import { bindShortcuts } from './ui/shortcuts.ts';
import { Toolbar } from './ui/toolbar.ts';

const $ = (id: string) => document.getElementById(id)!;

const viewport = new Viewport($('viewport'));
new Hierarchy($('hierarchy'));
const inspector = new Inspector($('inspector'));
const play = new PlayPanel($('inspector'));
new Palette($('palette'), $('hint'));
viewport.tools.onPlayPick = (id) => play.pick(id);

store.on('mode', (mode) => {
  document.body.classList.toggle('is-playing', mode === 'play');
  if (mode === 'edit') inspector.render();
});

async function loadMap(id: string) {
  if (store.saveStatus !== 'saved') await store.save();
  const map = await api.getMap(id);
  store.setMode('edit');
  store.load(map);
  localStorage.setItem('wayfinder:map', id);
  history.replaceState(null, '', `?map=${id}`);
  document.title = `${map.name} · Wayfinder`;
  viewport.frameAll();
}

const toolbar = new Toolbar($('topbar'), viewport, loadMap);
bindShortcuts(viewport, toolbar);

window.addEventListener('beforeunload', (e) => {
  if (store.saveStatus === 'dirty' || store.saveStatus === 'saving') {
    store.save();
    e.preventDefault();
  }
});

(async () => {
  try {
    const maps = await api.listMaps();
    const wanted = new URLSearchParams(location.search).get('map') ?? localStorage.getItem('wayfinder:map');
    const id = maps.find((m) => m.id === wanted)?.id ?? maps[0]?.id ?? (await api.createMap('Untitled map')).id;
    await loadMap(id);
    $('loading').remove();
  } catch (err) {
    $('loading').textContent = `Could not load the map: ${(err as Error).message}`;
  }
})();
