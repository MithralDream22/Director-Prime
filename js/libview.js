// The project view (after AI Atelier): sources from the Inbox and other folders, what has been exported,
// projects, and which sources were already used — so the same base clip isn't captioned twice by accident.

import { h, toast, prompt, confirm, modal, fmtDate, lsGet, lsSet, debounce } from './util.js';
import { lib, thumbUrl, forgetThumb, KIND_LABEL, PROJECT_COLORS } from './library.js';
import { events, state, setSettings } from './state.js';
import { isNative, pickFiles, shareFile } from './platform.js';
import { fmtTime } from './timeline.js';
import { linkDialog } from './linkdialog.js';
import { canDownload, firstUrl } from './downloader.js';

const D = window.desktop || null;
const fmtSize = (n) => (n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');

export function libraryView({ open }) {
  const V = Object.assign({ section: 'sources', status: 'unused', kind: 'all', project: 'any', folder: null, sort: 'new', q: '', sel: null }, lsGet('dprime.libview', {}));
  const keep = () => lsSet('dprime.libview', { section: V.section, status: V.status, kind: V.kind, project: V.project, sort: V.sort });
  const root = h('div.libview');
  const sideL = h('div.lib-side.scroll'), main = h('div.lib-main'), info = h('div.lib-info.scroll');
  const bar = h('div.lib-bar'), grid = h('div.lib-grid.scroll'), foot = h('div.lib-foot.small.muted');
  main.append(bar, grid, foot);
  root.append(sideL, main, info);
  const compact = matchMedia('(max-width: 1000px)');
  const setCompact = () => root.classList.toggle('compact', compact.matches);
  setCompact(); compact.addEventListener?.('change', setCompact);

  // ------------------------------------------------------------------ filtering
  const usedOf = (s) => lib.isUsed(s.id);
  function visible() {
    if (V.section === 'exports') {
      let list = [...lib.exports];
      if (V.project !== 'any') list = list.filter((e) => (lib.exportRecord(e.id)?.project || 'none') === V.project || (V.project === 'none' && !lib.exportRecord(e.id)?.project));
      if (V.kind !== 'all') list = list.filter((e) => e.kind === V.kind);
      if (V.q) list = list.filter((e) => (e.name + ' ' + (lib.exportRecord(e.id)?.sourceName || '')).toLowerCase().includes(V.q.toLowerCase()));
      return sortList(list);
    }
    let list = [...lib.sources];
    if (V.status === 'unused') list = list.filter((s) => !usedOf(s));
    else if (V.status === 'used') list = list.filter(usedOf);
    else if (V.status === 'drafts') list = list.filter((s) => lib.draft(s.id));
    if (V.kind !== 'all') list = list.filter((s) => s.kind === V.kind);
    if (V.project === 'none') list = list.filter((s) => !lib.projectOf(s.id));
    else if (V.project !== 'any') list = list.filter((s) => lib.projectOf(s.id) === V.project);
    if (V.folder) list = list.filter((s) => s.folder === V.folder);
    if (V.q) list = list.filter((s) => (s.name + ' ' + (s.rel || '')).toLowerCase().includes(V.q.toLowerCase()));
    return sortList(list);
  }
  function sortList(list) {
    const by = { new: (a, b) => b.mtime - a.mtime, old: (a, b) => a.mtime - b.mtime, name: (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }), size: (a, b) => b.size - a.size }[V.sort];
    return list.sort(by);
  }

  // ------------------------------------------------------------------ left side
  function sideRow(label, count, on, click, { dot, extra } = {}) {
    return h('button.lib-row' + (on ? '.on' : ''), { on: { click } }, dot ? h('span.dot', { style: { background: dot } }) : null, h('span.grow', label), count != null ? h('span.count', String(count)) : null, extra || null);
  }
  function drawSide() {
    const S = lib.sources, used = S.filter(usedOf).length, drafts = S.filter((s) => lib.draft(s.id)).length;
    const parts = [];
    parts.push(h('div.lib-h', 'Sources'));
    const src = V.section === 'sources';
    parts.push(sideRow('Unused', S.length - used, src && V.status === 'unused', () => set({ section: 'sources', status: 'unused' }), { dot: '#7fe3a2' }));
    parts.push(sideRow('Used', used, src && V.status === 'used', () => set({ section: 'sources', status: 'used' }), { dot: '#8a8aa0' }));
    parts.push(sideRow('With a draft', drafts, src && V.status === 'drafts', () => set({ section: 'sources', status: 'drafts' }), { dot: '#ffd479' }));
    parts.push(sideRow('All sources', S.length, src && V.status === 'all', () => set({ section: 'sources', status: 'all' }), { dot: 'var(--accent)' }));
    parts.push(h('div.lib-h', 'Exported'));
    parts.push(sideRow('Exports', lib.exports.length, V.section === 'exports', () => set({ section: 'exports' }), { dot: '#ffb0d8' }));
    parts.push(h('div.lib-h', 'Type'));
    parts.push(h('div.seg.block.kind-seg', [['all', 'All'], ['video', 'Videos'], ['gif', 'GIFs'], ['image', 'Images']].map(([id, l]) => h('button' + (V.kind === id ? '.on' : ''), { on: { click: () => set({ kind: id }) } }, l))));
    parts.push(h('div.lib-h', 'Projects', h('button.icon-btn.sm', { title: 'New project', on: { click: newProject } }, '＋')));
    parts.push(sideRow('Any project', null, V.project === 'any', () => set({ project: 'any' }), { dot: 'transparent' }));
    parts.push(sideRow('No project', S.filter((s) => !lib.projectOf(s.id)).length, V.project === 'none', () => set({ project: 'none' }), { dot: 'var(--line)' }));
    for (const p of lib.projects) {
      parts.push(sideRow(p.name, S.filter((s) => lib.projectOf(s.id) === p.id).length, V.project === p.id, () => set({ project: p.id }), {
        dot: p.color,
        extra: h('span.row-menu', h('span.icon-btn.sm', { title: 'Rename', on: { click: async (e) => { e.stopPropagation(); const n = await prompt('Rename project', p.name); if (n) lib.renameProject(p, n); } } }, '✎'),
          h('span.icon-btn.sm', { title: 'Delete project (the files stay)', on: { click: async (e) => { e.stopPropagation(); if (await confirm('Delete project?', `“${p.name}” is removed; its files stay in the library.`)) { lib.deleteProject(p); if (V.project === p.id) set({ project: 'any' }); } } } }, '✕')),
      }));
    }
    parts.push(h('div.lib-h', 'Folders', h('button.icon-btn.sm', { title: 'Look for new files', on: { click: () => { lib.refresh(); toast('Looking for new files…'); } } }, '⟳')));
    const folders = [...new Set(S.map((s) => s.folder))];
    if (!folders.includes('Inbox')) folders.unshift('Inbox');
    for (const f of folders) parts.push(sideRow(f, S.filter((s) => s.folder === f).length, V.folder === f, () => set({ folder: V.folder === f ? null : f }), { dot: 'var(--muted)' }));
    if (D) parts.push(h('div.row.wrap.side-btns',
      h('button.btn.small', { on: { click: () => D.open('inbox') } }, '📂 Inbox'),
      h('button.btn.small', { on: { click: () => D.open('exports') } }, '📂 Exports'),
      h('button.btn.small', { title: 'Add another folder to take sources from', on: { click: async () => { if (await D.choose('extra')) { lib.info = await D.info(); lib.refresh(); } } } }, '＋ Folder')));
    else if (lib.where === 'android') parts.push(h('div.row.wrap.side-btns', h('button.btn.small', { on: { click: () => lib.pickAndroidExtra().catch(() => {}) } }, '＋ Source folder')));
    sideL.replaceChildren(...parts);
  }
  async function newProject() {
    const n = await prompt('New project', '', 'Name');
    if (!n) return;
    const p = lib.addProject(n);
    if (V.sel && V.section === 'sources' && !lib.projectOf(V.sel)) lib.setProject(V.sel, p.id);
  }

  // ------------------------------------------------------------------ top bar of the grid
  const search = h('input.input.search', { type: 'search', placeholder: 'Search file names…', value: V.q });
  search.addEventListener('input', debounce(() => { V.q = search.value.trim(); drawGrid(); }, 150));
  function drawBar() {
    const sortSel = h('select.input.sort', { title: 'Sort' }, [['new', 'Newest first'], ['old', 'Oldest first'], ['name', 'Name'], ['size', 'Largest first']].map(([id, l]) => h('option', { value: id, selected: V.sort === id }, l)));
    sortSel.addEventListener('change', () => set({ sort: sortSel.value }));
    const size = h('input', { type: 'range', min: 110, max: 320, step: 10, value: state.settings.thumbSize, title: 'Thumbnail size' });
    size.addEventListener('input', () => { setSettings({ thumbSize: +size.value }); grid.style.setProperty('--tile', size.value + 'px'); });
    bar.replaceChildren(search, sortSel, h('span.size-range', size), h('span.spacer'),
      canDownload() ? h('button.btn', { title: 'Download the video, GIF or pictures of a post (X, Bluesky…) into the Inbox. You can also paste a link anywhere here.', on: { click: () => linkDialog('', { onDone: showItems }) } }, '🔗 Link') : null,
      h('button.btn.primary', { title: 'Copy files into the Inbox (or drop them onto this window)', on: { click: importFiles } }, '⇩ Import'));
    grid.style.setProperty('--tile', state.settings.thumbSize + 'px');
  }
  async function importFiles() {
    if (lib.where === 'desktop') { const r = await D.importPick(); if (r?.length) { await lib.refresh(); toast(`${r.length} file${r.length > 1 ? 's' : ''} added to the Inbox`); set({ section: 'sources', status: 'unused' }); } return; }
    const files = await pickFiles({ accept: 'image/*,video/*,.gif,.mkv,.mov', multiple: true });
    if (!files.length) return;
    toast('Importing…', 8000);
    const n = await lib.importBlobs(files.map((f) => ({ name: f.name, blob: f }))).catch((e) => { toast('Import failed: ' + e.message, 6000); return 0; });
    if (n) { toast(`${n} file${n > 1 ? 's' : ''} added`); set({ section: 'sources', status: 'unused' }); }
  }

  // ------------------------------------------------------------------ grid
  let shown = [];
  function tile(it) {
    const isExport = V.section === 'exports';
    const used = !isExport && usedOf(it), draft = !isExport && lib.draft(it.id);
    const pr = lib.projects.find((p) => p.id === (isExport ? lib.exportRecord(it.id)?.project : lib.projectOf(it.id)));
    const img = h('img', { alt: '', loading: 'lazy', draggable: false });
    thumbUrl(it).then((u) => { if (u) img.src = u; else img.replaceWith(h('span.no-thumb', KIND_LABEL[it.kind] || '?')); });
    const t = h('div.ltile' + (V.sel === it.id ? '.sel' : '') + (used ? '.used' : ''), { tabindex: 0, dataset: { id: it.id },
      on: {
        click: () => select(it.id),
        dblclick: () => (isExport ? null : open(it)),
        keydown: (e) => { if (e.key === 'Enter' && !isExport) open(it); },
      } },
    h('div.lthumb', img,
      h('span.kind.k-' + it.kind, it.kind === 'video' ? '▶ Video' : it.kind === 'gif' ? 'GIF' : 'IMG'),
      used ? h('span.used-badge', { title: 'Already captioned and exported' }, '✓ Used') : null,
      draft ? h('span.draft-badge', { title: 'An unfinished edit is saved' }, '✎') : null),
    h('div.lname', { title: it.name }, pr ? h('span.dot', { style: { background: pr.color } }) : null, h('span.grow', it.name)));
    return t;
  }
  function drawGrid() {
    shown = visible();
    if (!lib.loaded) { grid.replaceChildren(h('div.empty', 'Loading the library…')); return; }
    if (!shown.length) {
      const msg = V.section === 'exports' ? 'Nothing exported yet. Open a source, caption it and export it — it shows up here.'
        : lib.sources.length ? (V.status === 'unused' ? 'Every source here is used. Drop new files in the Inbox, or show used ones too.' : 'Nothing matches.')
          : (lib.where === 'desktop' ? `Your Inbox is empty. Put videos, GIFs and images into\n${lib.info?.inbox || 'the Inbox folder'}\nor press ⇩ Import.` : 'Your Inbox is empty. Press ⇩ Import to add videos, GIFs and images.');
      grid.replaceChildren(h('div.empty.pre', msg, lib.where === 'desktop' && !lib.sources.length ? h('div', h('button.btn', { on: { click: () => D.open('inbox') } }, '📂 Open the Inbox folder')) : null));
    } else grid.replaceChildren(...shown.map(tile));
    const total = V.section === 'exports' ? lib.exports.length : lib.sources.length;
    foot.textContent = `${shown.length} of ${total} ${V.section === 'exports' ? 'exports' : 'sources'}` + (lib.where === 'desktop' && lib.info ? ` · ${lib.info.root}` : lib.where === 'android' ? ` · ${lib.androidFolders.rootName}` : lib.where === 'web' ? ' · stored in this app' : '');
  }

  // ------------------------------------------------------------------ info panel
  function select(id) {
    V.sel = id;
    grid.querySelectorAll('.ltile').forEach((t) => t.classList.toggle('sel', t.dataset.id === id));
    drawInfo();
    if (root.classList.contains('compact')) root.classList.add('show-info');
  }
  async function drawInfo() {
    const isExport = V.section === 'exports';
    const it = (isExport ? lib.exports : lib.sources).find((x) => x.id === V.sel);
    if (!it) {
      info.replaceChildren(h('div.lib-h', 'Details'), h('div.small.muted.pad', V.section === 'exports' ? 'Select an export to see where it came from.' : 'Select a source. Double-click (or ✎ Caption) opens it in the editor.'), setupCard() || '');
      return;
    }
    const prev = h('div.info-prev');
    const url = await thumbUrl(it);
    if (it.kind === 'gif' || it.kind === 'video') {
      // play the real thing in the preview
      lib.url(it).then((u) => {
        if (V.sel !== it.id || !u) return;
        prev.replaceChildren(it.kind === 'video' ? h('video', { src: u, muted: true, autoplay: true, loop: true, playsInline: true, controls: true }) : h('img', { src: u, alt: '' }));
      }).catch(() => {});
    }
    if (url) prev.append(h('img', { src: url, alt: '' }));
    const rows = [prev, h('div.info-name', it.name)];
    const facts = [KIND_LABEL[it.kind], fmtSize(it.size), fmtDate(it.mtime || Date.now())];
    rows.push(h('div.small.muted', facts.join(' · ') + (it.rel ? ` · ${it.folder}/${it.rel}` : ` · ${it.folder}`)));
    if (isExport) {
      const rec = lib.exportRecord(it.id);
      const srcItem = rec && lib.sources.find((s) => s.id === rec.source);
      rows.push(h('div.section', h('div.label', 'Made from'),
        rec ? h('div.row', h('span.grow', rec.sourceName || 'unknown source'), srcItem ? h('button.btn.small', { on: { click: () => { set({ section: 'sources', status: 'all' }); select(srcItem.id); } } }, 'Show') : h('span.small.muted', 'not in the Inbox anymore'))
          : h('div.small.muted', 'Not made in Director Prime (or before it kept records).'),
        rec ? h('div.small.muted', 'Exported ' + fmtDate(rec.created)) : null));
      rows.push(projectPicker(rec?.project, (pid) => { if (rec) { rec.project = pid; rec.t = Date.now(); lib.save(); drawAll(); } }));
      rows.push(h('div.col.info-btns',
        D ? h('button.btn.block', { on: { click: () => D.show(it.path) } }, '📂 Show in folder') : null,
        isNative || !D ? h('button.btn.block', { on: { click: async () => { const b = await lib.blob(it); if (isNative) shareFile(it.name, b); else { const a = h('a', { href: URL.createObjectURL(b), download: it.name }); a.click(); } } } }, isNative ? '⇪ Share' : '⤓ Download') : null,
        h('button.btn.block.danger', { on: { click: () => removeItem(it) } }, D ? '🗑 Move to trash' : '🗑 Delete')));
    } else {
      const used = usedOf(it), meta = lib.item(it.id), exps = lib.exportsOf(it.id);
      rows.push(h('button.btn.primary.block.big', { on: { click: () => open(it) } }, lib.draft(it.id) ? '✎ Continue editing' : '✎ Caption this'));
      rows.push(h('div.section' + (used ? '.used-box' : ''),
        h('div.row', h('span.status-dot', { style: { background: used ? '#8a8aa0' : '#7fe3a2' } }), h('b.grow', used ? 'Used' : 'Not used yet'),
          h('button.btn.small', { title: used ? 'Make it available again' : 'Mark it as used without exporting', on: { click: () => { lib.setUsed(it.id, !used); } } }, used ? 'Mark unused' : 'Mark used')),
        used && meta?.usedAt ? h('div.small.muted', 'Since ' + fmtDate(meta.usedAt) + (meta.exports ? ` · exported ${meta.exports}×` : '')) : null,
        h('div.small.muted', 'A source is marked used when you export from it. It\'s recognised by its content, so copies and renamed files count too.')));
      if (meta?.link) rows.push(h('div.section', h('div.label', 'Downloaded from'), h('a.small.link-url', { href: meta.link, target: '_blank', rel: 'noopener' }, meta.link)));
      rows.push(projectPicker(lib.projectOf(it.id), (pid) => lib.setProject(it.id, pid)));
      if (exps.length) {
        const list = h('div.exp-list');
        for (const e of exps) {
          const im = h('img', { alt: '' }); thumbUrl(e).then((u) => { if (u) im.src = u; });
          list.append(h('button.exp-item', { title: e.name, on: { click: () => { set({ section: 'exports' }); select(e.id); } } }, im, h('span', e.name)));
        }
        rows.push(h('div.section', h('div.label', `Exported · ${exps.length}`), list));
      }
      if (lib.draft(it.id)) rows.push(h('button.btn.small', { on: { click: async () => { if (await confirm('Discard the draft?', 'The unfinished edit of this file is thrown away.', 'Discard')) { lib.clearDraft(it.id); drawAll(); } } } }, 'Discard draft'));
      rows.push(h('div.row.wrap.info-btns',
        D ? h('button.btn.small', { on: { click: () => D.show(it.path) } }, '📂 Show in folder') : null,
        h('button.btn.small.danger', { on: { click: () => removeItem(it) } }, D ? '🗑 Trash' : '🗑 Delete')));
    }
    if (root.classList.contains('compact')) rows.unshift(h('button.btn.small.close-info', { on: { click: () => root.classList.remove('show-info') } }, '✕ Close'));
    info.replaceChildren(...rows);
  }
  function projectPicker(value, onPick) {
    const sel = h('select.input', [h('option', { value: '' }, 'No project'), ...lib.projects.map((p) => h('option', { value: p.id, selected: p.id === value }, p.name)), h('option', { value: '__new' }, '＋ New project…')]);
    sel.addEventListener('change', async () => {
      if (sel.value === '__new') { const n = await prompt('New project', '', 'Name'); if (n) onPick(lib.addProject(n).id); else sel.value = value || ''; return; }
      onPick(sel.value || null);
    });
    return h('div.section', h('div.label', 'Project'), sel);
  }
  async function removeItem(it) {
    if (!(await confirm(D ? 'Move to trash?' : 'Delete?', `${it.name} ${D ? 'goes to your desktop\'s trash' : 'is deleted'}. What Director Prime knows about it (used, project) is kept.`, D ? 'Move to trash' : 'Delete'))) return;
    const ok = await lib.remove(it);
    if (!ok) toast('It could not be removed');
    forgetThumb(it.id); V.sel = null;
  }
  function setupCard() {
    if (lib.where === 'web' && lib.canPickFolder) {
      return h('div.section.setup', h('div.label', 'Folders on this phone'),
        h('div.small', 'Pick a folder for Director Prime, for example Movies/Director Prime. It gets an Inbox (put clips there) and an Exports folder, plus library.json. Sync that folder with your PC and the "used" marks travel along.'),
        h('button.btn.primary.block', { on: { click: async () => { try { const r = await lib.pickAndroidRoot(); toast('Using ' + r.name); drawAll(); } catch (e) { if (!/cancel/i.test(String(e?.message))) toast(String(e?.message || e)); } } } }, '📂 Choose a folder'));
    }
    if (lib.where === 'android') {
      const c = lib.androidFolders;
      return h('div.section', h('div.label', 'Folders'), h('div.small.muted', `${c.rootName}: Inbox, Exports, library.json`),
        ...c.extra.map((x) => h('div.row', h('span.grow.small', x.name), h('button.icon-btn.sm', { title: 'Stop using this folder', on: { click: () => lib.removeAndroidExtra(x.uri) } }, '✕'))),
        h('div.row.wrap', h('button.btn.small', { on: { click: () => lib.pickAndroidExtra().catch(() => {}) } }, '＋ Source folder'), h('button.btn.small', { on: { click: () => lib.pickAndroidRoot().then(drawAll).catch(() => {}) } }, 'Change main folder')));
    }
    return null;
  }

  // ------------------------------------------------------------------ drop & paste to import
  root.addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { e.preventDefault(); root.classList.add('drop'); } });
  root.addEventListener('dragleave', (e) => { if (e.target === root || !root.contains(e.relatedTarget)) root.classList.remove('drop'); });
  root.addEventListener('drop', async (e) => {
    e.preventDefault(); root.classList.remove('drop');
    const files = [...(e.dataTransfer?.files || [])];
    if (!files.length) return;
    toast('Importing…', 8000);
    const n = await lib.importBlobs(files.map((f) => ({ name: f.name, blob: f }))).catch((err) => { toast('Import failed: ' + err.message, 6000); return 0; });
    toast(n ? `${n} file${n > 1 ? 's' : ''} added to the Inbox` : 'Those aren\'t images, GIFs or videos');
    if (n) set({ section: 'sources', status: 'unused' });
  });
  const onPaste = async (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || document.querySelector('.modal-back')) return;
    const files = [...(e.clipboardData?.files || [])];
    if (!files.length) {
      const url = firstUrl(e.clipboardData?.getData('text'));
      if (url && canDownload()) { e.preventDefault(); linkDialog(url, { onDone: showItems }); }
      return;
    }
    const n = await lib.importBlobs(files.map((f, i) => ({ name: f.name && f.name !== 'image.png' ? f.name : `pasted-${Date.now()}-${i}.${(f.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`, blob: f })));
    if (n) toast(`${n} pasted file${n > 1 ? 's' : ''} added`);
  };
  addEventListener('paste', onPaste);
  const onKey = (e) => {
    if (document.querySelector('.modal-back') || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key) || !shown.length) return;
    const i = Math.max(0, shown.findIndex((s) => s.id === V.sel));
    const per = Math.max(1, Math.floor(grid.clientWidth / (state.settings.thumbSize + 12)));
    const d = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -per, ArrowDown: per }[e.key];
    const n = shown[Math.max(0, Math.min(shown.length - 1, i + d))];
    if (n) { e.preventDefault(); select(n.id); grid.querySelector(`[data-id="${CSS.escape(n.id)}"]`)?.scrollIntoView({ block: 'nearest' }); grid.querySelector(`[data-id="${CSS.escape(n.id)}"]`)?.focus(); }
  };
  addEventListener('keydown', onKey);

  /** After a download: show the new files. */
  function showItems(items) {
    if (!items?.length) return;
    const allUsed = items.every((it) => usedOf(it));
    Object.assign(V, { section: 'sources', status: allUsed ? 'all' : 'unused', kind: 'all', project: 'any', folder: null, q: '' });
    search.value = ''; keep(); drawAll(); select(items[0].id);
    grid.querySelector(`[data-id="${CSS.escape(items[0].id)}"]`)?.scrollIntoView({ block: 'nearest' });
  }
  const offShow = events.on('show-items', showItems);
  function set(patch) { Object.assign(V, patch); if ('section' in patch) V.sel = null; keep(); drawAll(); }
  function drawAll() { drawSide(); drawBar(); drawGrid(); drawInfo(); }
  const off = events.on('library', () => { drawSide(); drawGrid(); drawInfo(); });
  drawAll();
  return { el: root, destroy() { off(); offShow(); removeEventListener('paste', onPaste); removeEventListener('keydown', onKey); compact.removeEventListener?.('change', setCompact); } };
}
void modal; void fmtTime; void PROJECT_COLORS;
