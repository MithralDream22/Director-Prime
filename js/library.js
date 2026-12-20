// The library: source files (Inbox and other source folders), exported files, and what Director Prime knows
// about them — which sources were already used, projects, export records and unfinished edits (drafts).
//
// Three places it can live:
//  • desktop  — real folders (window.desktop, Electron): <root>/Inbox, <root>/Exports, <root>/library.json
//  • android  — folders picked with Android's folder picker (FolderAccess plugin), same layout as the desktop
//  • web      — the browser's own storage (IndexedDB); also Android until a folder has been picked
//
// Every file is known by a fingerprint (sha1 of its size and its first and last 64 KB), so a source stays
// "used" when it is copied, renamed or turns up in another folder — or on another device sharing the folder.

import { uid, debounce, lsGet, lsSet, blobToImage, makeCanvas, canvasBlob } from './util.js';
import { events } from './state.js';
import { isNative, plugin } from './platform.js';

const D = window.desktop || null;
const FA = isNative ? plugin('FolderAccess') : null;

export const KIND_LABEL = { image: 'Image', gif: 'GIF', video: 'Video' };
export const kindOf = (name) => (/\.gif$/i.test(name) ? 'gif' : /\.(mp4|m4v|webm|mov|mkv)$/i.test(name) ? 'video' : 'image');
export const isMediaName = (name) => /\.(png|jpe?g|webp|bmp|avif|gif|mp4|m4v|webm|mov|mkv)$/i.test(name || '');
export const mimeOf = (name) => ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', bmp: 'image/bmp', avif: 'image/avif', gif: 'image/gif', mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska', srt: 'application/x-subrip' })[String(name).split('.').pop().toLowerCase()] || 'application/octet-stream';
const extOf = (name) => String(name).split('.').pop().toLowerCase();

// ------------------------------------------------------------------ fingerprint (web side; the desktop and the Android plugin use the same recipe)

const FP_CHUNK = 65536;
export async function fingerprintBlob(blob) {
  const head = new Uint8Array(await blob.slice(0, FP_CHUNK).arrayBuffer());
  const parts = [new TextEncoder().encode(blob.size + ':'), head];
  if (blob.size > FP_CHUNK) { const n = Math.min(FP_CHUNK, blob.size - FP_CHUNK); parts.push(new Uint8Array(await blob.slice(blob.size - n).arrayBuffer())); }
  const all = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0; for (const p of parts) { all.set(p, o); o += p.length; }
  const dig = new Uint8Array(await crypto.subtle.digest('SHA-1', all));
  return [...dig].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 20);
}

// ------------------------------------------------------------------ IndexedDB (web storage + thumbnail cache everywhere)

let dbp = null;
function db() {
  if (dbp) return dbp;
  dbp = new Promise((res, rej) => {
    const r = indexedDB.open('director-prime', 1);
    r.onupgradeneeded = () => { const d = r.result; for (const s of ['files', 'exports', 'kv', 'thumbs']) d.createObjectStore(s); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function idb(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode), s = t.objectStore(store);
    const r = fn(s);
    t.oncomplete = () => res(r?.result); t.onerror = () => rej(t.error);
  });
}
const idbGet = (store, key) => idb(store, 'readonly', (s) => s.get(key));
const idbPut = (store, key, val) => idb(store, 'readwrite', (s) => s.put(val, key));
const idbDel = (store, key) => idb(store, 'readwrite', (s) => s.delete(key));
const idbAll = (store) => idb(store, 'readonly', (s) => s.getAll());

// ------------------------------------------------------------------ metadata

function emptyMeta() { return { format: 'director-prime-library', version: 1, items: {}, exports: {}, projects: [], links: {} }; }
function normMeta(m) {
  const e = emptyMeta();
  if (!m || m.format !== e.format) return e;
  m.items ||= {}; m.exports ||= {}; m.projects ||= []; m.links ||= {};
  return m;
}
/** Two copies of library.json (this device and the folder, maybe written by another device): newest entry wins. */
function mergeMeta(mine, theirs) {
  const out = normMeta(JSON.parse(JSON.stringify(mine)));
  theirs = normMeta(theirs);
  for (const [k, v] of Object.entries(theirs.items)) if (!out.items[k] || (v.t || 0) > (out.items[k].t || 0)) out.items[k] = v;
  for (const [k, v] of Object.entries(theirs.exports)) if (!out.exports[k] || (v.t || 0) > (out.exports[k].t || 0)) out.exports[k] = v;
  const byId = new Map(out.projects.map((p) => [p.id, p]));
  for (const p of theirs.projects) { const o = byId.get(p.id); if (!o || (p.t || 0) > (o.t || 0)) byId.set(p.id, p); }
  out.projects = [...byId.values()];
  out.links ||= {};
  for (const [k, v] of Object.entries(theirs.links || {})) if (!out.links[k] || (v.t || 0) > (out.links[k].t || 0)) out.links[k] = v;
  return out;
}

// ------------------------------------------------------------------ backends

const webBackend = {
  name: 'web',
  async scan() {
    const files = (await idbAll('files')) || [], exps = (await idbAll('exports')) || [];
    const wrap = (f, folder) => ({ id: f.id, name: f.name, kind: kindOf(f.name), size: f.size, mtime: f.added, folder, rel: '', key: f.id });
    return { sources: files.map((f) => wrap(f, 'Inbox')), exports: exps.map((f) => wrap(f, 'Exports')) };
  },
  async readMeta() { return (await idbGet('kv', 'library')) || null; },
  async writeMeta(text) { await idbPut('kv', 'library', text); },
  async importBlobs(list) {
    for (const { name, blob } of list) {
      const id = await fingerprintBlob(blob);
      await idbPut('files', id, { id, name, size: blob.size, added: Date.now(), blob });
    }
  },
  async writeExport(name, blob) {
    const id = await fingerprintBlob(blob);
    await idbPut('exports', id, { id, name, size: blob.size, added: Date.now(), blob });
    return { id, name, kind: kindOf(name), size: blob.size, mtime: Date.now(), folder: 'Exports', rel: '', key: id };
  },
  async blob(item) { const rec = await idbGet(item.folder === 'Exports' ? 'exports' : 'files', item.key); return rec?.blob || null; },
  async url(item) { const b = await this.blob(item); return b ? URL.createObjectURL(b) : null; },
  async remove(item) { await idbDel(item.folder === 'Exports' ? 'exports' : 'files', item.key); return true; },
};

const desktopBackend = {
  name: 'desktop',
  async scan() {
    const r = await D.scan();
    const wrap = (f) => ({ ...f, key: f.path });
    return { sources: r.sources.map(wrap), exports: r.exports.map(wrap) };
  },
  async readMeta() { return D.readMeta(); },
  async writeMeta(text) {
    // merge with what is on disk (another device may have written it through a synced folder)
    let disk = null; try { disk = JSON.parse((await D.readMeta()) || 'null'); } catch { /* broken file: overwrite */ }
    const merged = disk ? mergeMeta(JSON.parse(text), disk) : JSON.parse(text);
    await D.writeMeta(JSON.stringify(merged, null, 1));
    return merged;
  },
  async importBlobs(list) { await D.importFiles(await Promise.all(list.map(async ({ name, blob }) => ({ name, data: new Uint8Array(await blob.arrayBuffer()) })))); },
  async writeExport(name, blob) { const d = await D.writeExport(name, new Uint8Array(await blob.arrayBuffer())); return { ...d, key: d.path }; },
  async blob(item) { const bytes = await D.read(item.path); return new Blob([bytes], { type: mimeOf(item.name) }); },
  async url(item) { return item.url; },
  async remove(item) { return D.trash(item.path); },
};

// Android with picked folders
const AK = 'dprime.android.v1';
const andCfg = () => lsGet(AK, { root: null, rootName: '', inbox: null, exports: null, extra: [] });
const fpCacheKey = 'dprime.android.fp';
const androidBackend = {
  name: 'android',
  async scan() {
    const c = andCfg(), fpc = lsGet(fpCacheKey, {}), seen = {};
    const one = async (f, folder) => {
      const ck = f.uri, hit = fpc[ck];
      let id;
      if (hit && hit[0] === f.size && hit[1] === f.mtime) id = hit[2];
      else { id = (await FA.fingerprint({ uri: f.uri })).fp; }
      seen[ck] = [f.size, f.mtime, id];
      return { id, name: f.name, kind: kindOf(f.name), size: f.size, mtime: f.mtime, folder, rel: f.rel || '', key: f.uri, uri: f.uri };
    };
    const sources = [], exports = [];
    for (const [uri, label] of [[c.inbox, 'Inbox'], ...c.extra.map((x) => [x.uri, x.name])]) {
      if (!uri) continue;
      try {
        const { files } = await FA.list({ uri, recursive: true, skip: c.exports || '' });
        for (const f of files) sources.push(await one(f, label));
      } catch (e) { console.warn('folder unreadable', label, e); }
    }
    if (c.exports) {
      try { const { files } = await FA.list({ uri: c.exports, recursive: false }); for (const f of files) exports.push(await one(f, 'Exports')); } catch (e) { console.warn(e); }
    }
    lsSet(fpCacheKey, seen);
    return { sources, exports };
  },
  async readMeta() { const c = andCfg(); return (await FA.readText({ uri: c.root, name: 'library.json' })).text; },
  async writeMeta(text) {
    const c = andCfg();
    let disk = null; try { disk = JSON.parse((await FA.readText({ uri: c.root, name: 'library.json' })).text || 'null'); } catch { /* overwrite */ }
    const merged = disk ? mergeMeta(JSON.parse(text), disk) : JSON.parse(text);
    await FA.writeText({ uri: c.root, name: 'library.json', text: JSON.stringify(merged, null, 1) });
    return merged;
  },
  async importBlobs(list) { const c = andCfg(); for (const { name, blob } of list) await copyBlobInto(c.inbox, name, blob); },
  async writeExport(name, blob) {
    const c = andCfg();
    const r = await copyBlobInto(c.exports, name, blob);
    const id = (await FA.fingerprint({ uri: r.uri })).fp;
    return { id, name: r.name, kind: kindOf(r.name), size: blob.size, mtime: Date.now(), folder: 'Exports', rel: '', key: r.uri, uri: r.uri };
  },
  async cachePath(item) { return (await FA.toCache({ uri: item.uri, name: item.id + '.' + extOf(item.name) })).path; },
  async blob(item) { const r = await fetch(window.Capacitor.convertFileSrc('file://' + (await this.cachePath(item)))); return r.blob(); },
  async url(item) { return window.Capacitor.convertFileSrc('file://' + (await this.cachePath(item))); },
  async remove(item) { return (await FA.delete({ uri: item.uri })).ok; },
};
/** Android: a Blob → the app cache (in pieces, base64 over the bridge) → copied into a picked folder. */
async function copyBlobInto(dirUri, name, blob) {
  const Filesystem = plugin('Filesystem');
  const path = 'out/' + uid('x') + '.' + extOf(name);
  const CH = 3 * 1024 * 1024;
  for (let o = 0; o < blob.size || o === 0; o += CH) {
    const data = await b64(blob.slice(o, o + CH));
    if (o === 0) await Filesystem.writeFile({ path, data, directory: 'CACHE', recursive: true });
    else await Filesystem.appendFile({ path, data, directory: 'CACHE' });
    if (!blob.size) break;
  }
  const { uri } = await Filesystem.getUri({ path, directory: 'CACHE' });
  try { return await FA.copyIn({ uri: dirUri, name, mime: blob.type || mimeOf(name), path: uri }); }
  finally { Filesystem.deleteFile({ path, directory: 'CACHE' }).catch(() => {}); }
}
function b64(blob) { return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = rej; r.readAsDataURL(blob); }); }

// ------------------------------------------------------------------ the library object

export const lib = {
  backend: D ? desktopBackend : (FA && andCfg().root) ? androidBackend : webBackend,
  sources: [], exports: [], meta: emptyMeta(), info: null, loaded: false, scanning: false,

  get where() { return this.backend.name; },
  /** Android: a folder can be picked (and is not yet). */
  get canPickFolder() { return !!FA; },
  get androidFolders() { return andCfg(); },

  async load() {
    try { this.meta = normMeta(JSON.parse((await this.backend.readMeta()) || 'null')); } catch { this.meta = emptyMeta(); }
    if (D) this.info = await D.info();
    await this.refresh();
    this.loaded = true;
    events.emit('library');
  },
  async refresh() {
    if (this.scanning) return this._pending = true;
    this.scanning = true;
    try {
      const r = await this.backend.scan();
      // the same file in two places counts once (first one wins)
      const seen = new Set();
      this.sources = r.sources.filter((s) => (seen.has(s.id) ? false : seen.add(s.id)));
      const exportIds = new Set(r.exports.map((e) => e.id));
      this.sources = this.sources.filter((s) => !exportIds.has(s.id) || this.meta.items[s.id]?.used === false);
      this.exports = r.exports;
      // remember names, so a used file can be named even after it is gone
      for (const s of this.sources) { const it = this.meta.items[s.id]; if (it && it.name !== s.name) it.name = s.name; }
    } finally { this.scanning = false; }
    events.emit('library');
    if (this._pending) { this._pending = false; return this.refresh(); }
  },

  item(id) { return this.meta.items[id] || null; },
  touch(id) { const it = (this.meta.items[id] ||= { used: false, project: null, name: this.sources.find((s) => s.id === id)?.name || '' }); it.t = Date.now(); return it; },
  isUsed(id) { return !!this.meta.items[id]?.used; },
  setUsed(id, used) { const it = this.touch(id); it.used = !!used; it.usedAt = used ? Date.now() : null; this.save(); events.emit('library'); },
  projectOf(id) { return this.meta.items[id]?.project || null; },
  setProject(id, pid) { this.touch(id).project = pid || null; this.save(); events.emit('library'); },
  draft(id) { return this.meta.items[id]?.draft || null; },
  setDraft(id, draft) { const it = this.touch(id); it.draft = draft; it.draftAt = Date.now(); this.saveSoon(); },
  clearDraft(id) { const it = this.meta.items[id]; if (it) { delete it.draft; it.t = Date.now(); this.save(); } },
  exportRecord(id) { return this.meta.exports[id] || null; },
  exportsOf(sourceId) { return this.exports.filter((e) => this.meta.exports[e.id]?.source === sourceId); },

  // projects
  get projects() { return this.meta.projects.filter((p) => !p.deleted); },
  addProject(name, color) { const p = { id: uid('pj'), name, color: color || PROJECT_COLORS[this.meta.projects.length % PROJECT_COLORS.length], created: Date.now(), t: Date.now() }; this.meta.projects.push(p); this.save(); events.emit('library'); return p; },
  renameProject(p, name) { p.name = name; p.t = Date.now(); this.save(); events.emit('library'); },
  deleteProject(p) { p.deleted = true; p.t = Date.now(); for (const it of Object.values(this.meta.items)) if (it.project === p.id) { it.project = null; it.t = Date.now(); } this.save(); events.emit('library'); },

  async importBlobs(list) {
    list = list.filter((x) => isMediaName(x.name));
    if (!list.length) return 0;
    await this.backend.importBlobs(list);
    await this.refresh();
    return list.length;
  },
  /** Writes a finished file, records where it came from and marks the source as used. */
  async saveExport(name, blob, { source, sourceName, project, kind }) {
    const e = await this.backend.writeExport(name, blob);
    this.meta.exports[e.id] = { id: e.id, name: e.name, created: Date.now(), source, sourceName, project: project || null, kind, t: Date.now() };
    if (source) { const it = this.touch(source); it.used = true; it.usedAt = Date.now(); it.exports = (it.exports || 0) + 1; }
    await this.save();
    await this.refresh();
    return e;
  },
  /** A side file (subtitles .srt) next to an export; not tracked. */
  async saveSideFile(name, blob) { return this.backend.writeExport(name, blob); },
  async remove(item) { const ok = await this.backend.remove(item); await this.refresh(); return ok; },
  blob(item) { return this.backend.blob(item); },
  url(item) { return this.backend.url(item); },

  async save() {
    const text = JSON.stringify(this.meta, null, 1);
    try { const merged = await this.backend.writeMeta(text); if (merged) this.meta = normMeta(merged); }
    catch (e) { console.error('saving library.json failed', e); }
  },
  saveSoon: null,

  // ---- Android folders
  async pickAndroidRoot() {
    const r = await FA.pick();
    const inbox = (await FA.ensureDir({ uri: r.uri, name: 'Inbox' })).uri;
    const exports = (await FA.ensureDir({ uri: r.uri, name: 'Exports' })).uri;
    const c = andCfg();
    lsSet(AK, { ...c, root: r.uri, rootName: r.name, inbox, exports });
    const old = this.meta;
    this.backend = androidBackend;
    await this.load();
    // carry marks made before the folder existed
    this.meta = mergeMeta(this.meta, old);
    await this.save();
    return r;
  },
  async pickAndroidExtra() {
    const r = await FA.pick();
    const c = andCfg();
    if (!c.extra.some((x) => x.uri === r.uri)) c.extra.push({ uri: r.uri, name: r.name });
    lsSet(AK, c);
    await this.refresh();
  },
  async removeAndroidExtra(uri) { const c = andCfg(); c.extra = c.extra.filter((x) => x.uri !== uri); lsSet(AK, c); await this.refresh(); },
};
lib.saveSoon = debounce(() => lib.save(), 700);

export const PROJECT_COLORS = ['#ff8fb1', '#ffb86b', '#f5e27a', '#7fe3a2', '#6fd3e6', '#8fa8ff', '#c3a1ff', '#ff9f8a'];

// ------------------------------------------------------------------ thumbnails (cached in IndexedDB by fingerprint)

const thumbMem = new Map();
let busy = 0;
const queue = [];
function slot() { return new Promise((res) => { if (busy < 3) { busy++; res(); } else queue.push(res); }); }
function release() { const n = queue.shift(); if (n) n(); else busy--; }

/** An object URL for a small preview of a library item (null if it can't be made). */
export function thumbUrl(item) {
  const key = item.id;
  if (!thumbMem.has(key)) thumbMem.set(key, (async () => {
    const cached = await idbGet('thumbs', key).catch(() => null);
    if (cached) return URL.createObjectURL(cached);
    await slot();
    try {
      const blob = await makeThumb(item);
      if (!blob) return null;
      idbPut('thumbs', key, blob).catch(() => {});
      return URL.createObjectURL(blob);
    } catch (e) { console.warn('thumbnail failed', item.name, e); return null; }
    finally { release(); }
  })());
  return thumbMem.get(key);
}
async function makeThumb(item, size = 360) {
  if (lib.where === 'android') {
    const r = await FA.thumb({ uri: item.uri, kind: item.kind, size });
    return new Blob([Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0))], { type: 'image/jpeg' });
  }
  let src, w, h;
  if (item.kind === 'video') {
    const url = await lib.url(item);
    const v = document.createElement('video');
    v.muted = true; v.preload = 'auto'; v.src = url; v.crossOrigin = 'anonymous';
    await new Promise((res, rej) => { v.onloadeddata = res; v.onerror = () => rej(new Error('video')); setTimeout(() => rej(new Error('timeout')), 15000); });
    v.currentTime = Math.min(v.duration * 0.1 || 0, 3);
    await new Promise((res) => { v.onseeked = res; setTimeout(res, 4000); });
    src = v; w = v.videoWidth; h = v.videoHeight;
    if (lib.where === 'web') setTimeout(() => URL.revokeObjectURL(url), 1000);
  } else {
    const b = await lib.blob(item);
    src = await blobToImage(b); w = src.width; h = src.height;
  }
  const k = Math.min(1, size / Math.max(w, h));
  const cv = makeCanvas(w * k, h * k);
  cv.getContext('2d').drawImage(src, 0, 0, cv.width, cv.height);
  if (src.src) { src.removeAttribute('src'); src.load?.(); }
  return canvasBlob(cv, 'image/jpeg', 0.82);
}
export function forgetThumb(id) { thumbMem.delete(id); idbDel('thumbs', id).catch(() => {}); }

if (D) D.onChanged(() => lib.refresh());
