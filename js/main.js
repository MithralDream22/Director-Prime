// Director Prime — app shell: top bar, the library (project view) and the editor.

import { h, toast, modal, switchEl, lsGet, lsSet } from './util.js';
import { applyTheme, THEMES, activeTheme, pickTheme, drawBackdrop } from './themes.js';
import { state, setSettings } from './state.js';
import { lib } from './library.js';
import { libraryView } from './libview.js';
import { editorView } from './editor.js';
import { isNative, plugin } from './platform.js';
import { linkDialog } from './linkdialog.js';
import { firstUrl } from './downloader.js';
import { events } from './state.js';

const D = window.desktop || null;
const root = document.getElementById('app');
const top = h('div.topbar');
const main = h('div', { style: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' } });
root.append(top, main);

let current = null, view = 'library', editing = null;

function crumb(label, onClick, cur = false) { return h('button' + (cur ? '.cur' : ''), { title: label, on: { click: onClick } }, label); }
function refreshTop() {
  const logo = h('div.logo', h('img', { src: 'icons/icon.svg', alt: '' }), 'Director Prime');
  const crumbs = h('div.crumbs');
  const items = [logo, crumbs];
  if (view === 'editor' && editing) {
    crumbs.append(crumb('Library', () => go('library')), h('span.sep', '›'), crumb(editing.name, () => {}, true));
    const E = current?.E;
    if (E) {
      const tab = (m, l, tip) => h('button' + (E.mode === m ? '.on' : ''), { role: 'tab', title: tip, on: { click: () => E.setMode(m) } }, l);
      const tabs = h('div.mode-tabs', { role: 'tablist' }, tab('crop', 'Crop', 'Crop, turn and flip (C)'), tab('caption', 'Caption', 'Bands, text and bubbles'), E.doc.src.kind !== 'image' ? tab('subs', 'Subtitles', 'Timed subtitles') : null);
      E.onMode = () => refreshTop();
      items.push(h('div.spacer'), tabs, h('div.spacer'), h('button.btn.primary', { title: 'Export (Ctrl E)', on: { click: () => E.doExport() } }, '⤓ Export'));
    } else items.push(h('div.spacer'));
  } else {
    items.push(h('div.spacer'));
  }
  items.push(h('button.icon-btn', { title: 'Settings & shortcuts', on: { click: appSettings } }, '☰'));
  top.replaceChildren(...items);
}

async function go(v, item = null) {
  current?.destroy?.();
  current = null;
  view = v; editing = item;
  lsSet('dprime.last', v === 'editor' && item ? { view: v, id: item.id } : { view: 'library' });
  if (v === 'editor' && item) {
    main.replaceChildren(h('div.empty', 'Opening…'));
    refreshTop();
    current = await editorView(item, { onExit: () => go('library') });
    if (!current.E) current.el.append(h('div', { style: { textAlign: 'center' } }, h('button.btn', { on: { click: () => go('library') } }, '← Back to the library')));
  } else {
    current = libraryView({ open: (it) => go('editor', it) });
  }
  main.replaceChildren(current.el);
  refreshTop();
}

// ------------------------------------------------------------------ settings

async function appSettings() {
  const grid = h('div.theme-grid');
  const draw = () => {
    grid.replaceChildren(...THEMES.map((t) => {
      const cv = h('canvas', { style: { position: 'absolute', inset: 0, width: '100%', height: '100%', borderRadius: '8px' } });
      const sw = h('div.theme-sw' + (activeTheme().id === t.id ? '.on' : ''), { style: { position: 'relative', overflow: 'hidden' }, on: { click: () => { pickTheme(t); draw(); } } }, cv, h('span', { style: { position: 'relative' } }, t.name));
      requestAnimationFrame(() => drawBackdrop(cv, t, true));
      return sw;
    }));
  };
  draw();
  const folders = h('div.col');
  const drawFolders = async () => {
    if (lib.where === 'desktop') {
      const i = await D.info();
      folders.replaceChildren(
        h('div.form-grid',
          h('span.lbl', 'Main folder'), h('div.row', h('code.grow.path', i.root), h('button.btn.small', { on: { click: async () => { if (await D.choose('root')) { await lib.load(); drawFolders(); } } } }, 'Change…')),
          h('span.lbl', 'Inbox'), h('code.path', i.inbox),
          h('span.lbl', 'Exports'), h('div.row', h('code.grow.path', i.exports), h('button.btn.small', { on: { click: async () => { if (await D.choose('exports')) { await lib.refresh(); drawFolders(); } } } }, 'Change…'), h('button.btn.small', { title: 'Back to Exports inside the main folder', on: { click: async () => { await D.resetExports(); await lib.refresh(); drawFolders(); } } }, 'Reset')),
          h('span.lbl', 'More sources'), h('div.col', ...i.extra.map((d) => h('div.row', h('code.grow.path', d), h('button.icon-btn.sm', { title: 'Stop using this folder', on: { click: async () => { await D.removeExtra(d); await lib.refresh(); drawFolders(); } } }, '✕'))),
            h('button.btn.small', { on: { click: async () => { if (await D.choose('extra')) { await lib.refresh(); drawFolders(); } } } }, '＋ Add a source folder'))),
        h('div.small.muted', 'library.json in the main folder remembers which sources are used, projects and drafts. Sync the main folder (Syncthing, Nextcloud…) with your phone and both share it.'));
    } else if (lib.where === 'android') {
      const c = lib.androidFolders;
      folders.replaceChildren(h('div.small', `Main folder: ${c.rootName} (Inbox, Exports, library.json)`), h('button.btn.small', { on: { click: () => lib.pickAndroidRoot().then(drawFolders).catch(() => {}) } }, 'Change main folder'));
    } else if (lib.canPickFolder) {
      folders.replaceChildren(h('div.small', 'Files are kept inside the app. Pick a folder to use real Inbox and Exports folders instead.'), h('button.btn.small', { on: { click: () => lib.pickAndroidRoot().then(drawFolders).catch(() => {}) } }, '📂 Choose a folder'));
    } else folders.replaceChildren(h('div.small.muted', 'In the browser, files are kept in the browser\'s own storage.'));
  };
  drawFolders();
  await modal('Settings', [
    h('div.label', 'Theme'), grid,
    switchEl('Follow the system\'s light / dark setting', state.settings.followSystem, (v) => { setSettings({ followSystem: v }); pickTheme(activeTheme()); draw(); }),
    h('div.label', 'Folders'), folders,
    D ? h('div.label', 'Input') : null,
    D ? switchEl('Block middle-click paste (Linux pastes the last highlighted text into text boxes on a middle click)', state.settings.blockMiddlePaste, (v) => setSettings({ blockMiddlePaste: v })) : null,
    h('div.label', 'Keyboard (editor)'),
    h('div.keys',
      h('kbd', 'Space'), 'Play / pause the trimmed part', h('kbd', 'I / O'), 'Start / end the clip at the playhead', h('kbd', '← →'), 'One frame back / on (Shift: 1 s)',
      h('kbd', 'C'), 'Crop mode', h('kbd', 'T'), 'Add text', h('kbd', 'B'), 'Add a speech bubble', h('kbd', 'S'), 'Subtitle at the playhead (Enter in a subtitle: next one)',
      h('kbd', 'Ctrl B / I / U'), 'Bold / italic / underline the selected words', h('kbd', 'Del'), 'Delete the selected text', h('kbd', 'Ctrl D'), 'Duplicate',
      h('kbd', 'Ctrl Z / Ctrl Shift Z'), 'Undo / redo', h('kbd', 'Ctrl E'), 'Export', h('kbd', 'Wheel / pinch'), 'Zoom', h('kbd', 'Right or middle drag'), 'Pan', h('kbd', 'Alt'), 'No snapping / free crop ratio while dragging'),
  ], [{ label: 'Close', primary: true, value: true }], { wide: true });
}

// ------------------------------------------------------------------ start

applyTheme();
refreshTop();

if (isNative) {
  document.documentElement.classList.add('android');
  const App = plugin('App');
  App?.addListener('backButton', () => {
    if (document.querySelector('.modal-back')) { dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return; }
    if (document.activeElement instanceof HTMLTextAreaElement || document.activeElement instanceof HTMLInputElement) { document.activeElement.blur(); return; }
    const info = document.querySelector('.libview.show-info');
    if (info) { info.classList.remove('show-info'); return; }
    if (view === 'editor') go('library'); else App.exitApp();
  });
  App?.addListener('pause', () => { lib.saveSoon?.flush?.(); });
  App?.addListener('resume', () => { if (view === 'library') lib.refresh(); });
}
if (D) {
  D.onFlush(async () => { try { current?.destroy?.(); current = null; await lib.save(); } finally { D.flushed(); } });
  // middle-click paste guard (Linux primary selection)
  let midAt = -1e9;
  const on = () => state.settings.blockMiddlePaste;
  const editable = (t) => t?.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"]');
  addEventListener('mousedown', (e) => { if (e.button !== 1 || !on()) return; midAt = performance.now(); if (editable(e.target)) { e.preventDefault(); try { D.clearSelection(); } catch { /* ignore */ } } }, true);
  addEventListener('paste', (e) => { if (on() && performance.now() - midAt < 800) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);
}
window.addEventListener('error', (e) => D?.log?.(e.message + ' ' + (e.filename || '') + ':' + (e.lineno || '')));
window.addEventListener('unhandledrejection', (e) => { console.error(e.reason); D?.log?.('unhandled: ' + (e.reason?.stack || e.reason)); });

// "Share → Director Prime" (Android): download the shared post into the Inbox
async function sharedLink(text) {
  const url = firstUrl(text);
  if (!url) { if (text) toast('No link in what was shared'); return; }
  if (view !== 'library') await go('library');
  linkDialog(url, { autoStart: true, onDone: (items) => events.emit('show-items', items) });
}

(async () => {
  go('library');
  await lib.load();
  if (isNative) {
    const FA = plugin('FolderAccess');
    FA?.addListener('shared', () => FA.takeShared().then((r) => r?.text && sharedLink(r.text)));
    const r = await FA?.takeShared().catch(() => null);
    if (r?.text) return sharedLink(r.text);
  }
  const last = lsGet('dprime.last', null);
  if (last?.view === 'editor') { const it = lib.sources.find((s) => s.id === last.id); if (it) go('editor', it); }
})().catch((e) => { console.error(e); toast('Something went wrong: ' + e.message, 6000); });
