// Downloading the video, GIF or pictures of a social-media post straight into the Inbox.
//  • desktop: yt-dlp (X/Twitter, Bluesky, Reddit, Tumblr and many more); for X and Bluesky posts that
//    yt-dlp can't fetch (pictures only, for example) the light route below is tried too
//  • Android: the light route — Bluesky's open API (the original upload, straight from the poster's server)
//    and the fxtwitter API for X/Twitter (a free third-party service: it can change or stop working)
//  • any direct link to a media file works everywhere the app can download

import { lib, fingerprintBlob, mimeOf } from './library.js';
import { isNative, plugin } from './platform.js';
import { uid } from './util.js';

const D = window.desktop || null;
const FA = isNative ? plugin('FolderAccess') : null;

export const canDownload = () => !!(D || FA);

// ------------------------------------------------------------------ links

const X_HOSTS = /^(?:www\.|mobile\.)?(?:twitter|x|fxtwitter|vxtwitter|fixupx|fixvx|twittpr)\.com$/i;
const BSKY_HOSTS = /^(?:www\.)?(?:bsky\.app|staging\.bsky\.app|fxbsky\.app|bskx\.app|vxbsky\.app)$/i;
const MEDIA_EXT = /\.(mp4|m4v|webm|mov|gif|png|jpe?g|webp)$/i;

/** The first link in some shared text ("look at this https://… #wow"). */
export function firstUrl(text) { const m = /https?:\/\/[^\s<>"']+/i.exec(String(text || '')); return m ? m[0].replace(/[).,!?]+$/, '') : null; }

/** {site, key, url} — key is the same for every way of writing the same post (x.com / twitter.com / fxtwitter…). */
export function parseLink(raw) {
  let u;
  try { u = new URL(String(raw).trim()); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.toLowerCase();
  let m;
  if (X_HOSTS.test(host) && (m = /^\/(?:([^/]+)|i(?:\/web)?)\/status(?:es)?\/(\d+)/i.exec(u.pathname))) {
    return { site: 'x', user: m[1] && m[1] !== 'i' ? m[1] : 'i', id: m[2], key: 'x:' + m[2], url: `https://x.com/${m[1] || 'i'}/status/${m[2]}` };
  }
  if (BSKY_HOSTS.test(host) && (m = /^\/profile\/([^/]+)\/post\/([^/?#]+)/i.exec(u.pathname))) {
    return { site: 'bluesky', user: decodeURIComponent(m[1]), id: m[2], key: `bsky:${decodeURIComponent(m[1]).toLowerCase()}/${m[2]}`, url: `https://bsky.app/profile/${m[1]}/post/${m[2]}` };
  }
  const clean = u.origin.toLowerCase() + u.pathname.replace(/\/+$/, '');
  return { site: MEDIA_EXT.test(u.pathname) ? 'file' : 'other', key: clean, url: u.href };
}

/** What the library already knows about this link: {at, files:[ids]} or null. */
export function knownLink(raw) { const p = parseLink(raw); return p ? lib.meta.links?.[p.key] || null : null; }

// ------------------------------------------------------------------ transport: desktop (main process) or Android (plugin)

async function getText(url) {
  const r = D ? await D.netText(url) : await FA.getText({ url });
  if (r.status >= 400) { const e = new Error(`${new URL(url).hostname} answered ${r.status}`); e.status = r.status; throw e; }
  return r.text;
}
const getJson = async (url) => JSON.parse(await getText(url));

// ------------------------------------------------------------------ resolving a post to its media files

/** [{url, name}] for a post, via the light route. */
export async function resolveLight(link) {
  const p = parseLink(link);
  if (!p) throw new Error('That doesn\'t look like a link.');
  if (p.site === 'file') return [{ url: p.url, name: decodeURIComponent(p.url.split('/').pop().split('?')[0]) || 'download' }];
  if (p.site === 'x') return resolveX(p);
  if (p.site === 'bluesky') return resolveBluesky(p);
  throw new Error(D ? 'yt-dlp could not download this link.' : 'On Android, Director Prime can download X/Twitter and Bluesky posts and direct links to media files.');
}

async function resolveX(p) {
  let j;
  try { j = await getJson(`https://api.fxtwitter.com/${encodeURIComponent(p.user)}/status/${p.id}`); }
  catch (e) { throw new Error(e.status === 404 ? 'This post wasn\'t found: it may be deleted, private or age-restricted.' : 'The fxtwitter service didn\'t answer (' + e.message + '). Try again later.'); }
  const t = j.tweet;
  const all = t?.media?.all || [...(t?.media?.videos || []), ...(t?.media?.photos || [])];
  if (!all.length) throw new Error('This post has no video, GIF or picture.');
  const who = t.author?.screen_name || p.user;
  return all.map((m, i) => {
    const ext = m.type === 'photo' ? (/\.(png|jpe?g|webp)/i.exec(m.url)?.[1] || 'jpg') : 'mp4';
    let url = m.url;
    if (m.type === 'photo' && /pbs\.twimg\.com/.test(url)) url = url.replace(/(\?.*)?$/, '?name=orig');
    return { url, name: `Twitter ${who} ${p.id}${all.length > 1 ? '-' + (i + 1) : ''}${m.type === 'gif' ? ' gif' : ''}.${ext}` };
  });
}

async function resolveBluesky(p) {
  const api = 'https://public.api.bsky.app/xrpc/';
  let did = p.user;
  if (!did.startsWith('did:')) did = (await getJson(`${api}com.atproto.identity.resolveHandle?handle=${encodeURIComponent(p.user)}`)).did;
  const uri = `at://${did}/app.bsky.feed.post/${p.id}`;
  let thread;
  try { thread = await getJson(`${api}app.bsky.feed.getPostThread?uri=${encodeURIComponent(uri)}&depth=0&parentHeight=0`); }
  catch (e) { throw new Error(e.status === 400 || e.status === 404 ? 'This post wasn\'t found: it may be deleted, or only visible to signed-in users.' : e.message); }
  const post = thread.thread?.post;
  if (!post) throw new Error('This post can\'t be shown (deleted, blocked or for signed-in users only).');
  let emb = post.embed;
  if (emb?.$type?.startsWith('app.bsky.embed.recordWithMedia')) emb = emb.media;
  const who = post.author?.handle || p.user;
  const base = `Bluesky ${who} ${p.id}`;
  const type = emb?.$type || '';
  if (type.startsWith('app.bsky.embed.video')) {
    // the original upload, from the poster's own server
    const pds = await pdsOf(did);
    return [{ url: `${pds}/xrpc/com.atproto.sync.getBlob?did=${encodeURIComponent(did)}&cid=${encodeURIComponent(emb.cid)}`, name: base + '.mp4' }];
  }
  if (type.startsWith('app.bsky.embed.images')) return emb.images.map((im, i) => ({ url: im.fullsize, name: `${base}${emb.images.length > 1 ? '-' + (i + 1) : ''}.jpg` }));
  if (type.startsWith('app.bsky.embed.external')) {
    const u = emb.external?.uri || '';
    // Bluesky's GIF picker links Tenor GIFs
    if (/\.(gif|mp4|webm)(\?|$)/i.test(u) || /media\.tenor\.com/i.test(u)) return [{ url: u, name: `${base}.${/\.(mp4|webm)(\?|$)/i.exec(u)?.[1] || 'gif'}` }];
  }
  throw new Error('This post has no video, GIF or picture.');
}
async function pdsOf(did) {
  const doc = did.startsWith('did:web:') ? await getJson(`https://${did.slice(8)}/.well-known/did.json`) : await getJson(`https://plc.directory/${did}`);
  const svc = (doc.service || []).find((s) => s.id === '#atproto_pds' || s.type === 'AtprotoPersonalDataServer');
  if (!svc) throw new Error('The poster\'s server could not be found.');
  return svc.serviceEndpoint.replace(/\/+$/, '');
}

// ------------------------------------------------------------------ downloading

/**
 * Downloads a post into the Inbox and remembers the link.
 * onProgress(fraction|null, text). Returns the new library items.
 */
export async function downloadLink(link, { onProgress, signal } = {}) {
  const p = parseLink(link);
  if (!p) throw new Error('That doesn\'t look like a link.');
  const job = uid('dl');
  const abort = () => (D ? D.dlCancel(job) : FA.cancelDownload({ id: job }));
  signal?.addEventListener('abort', abort);
  try {
    let ids = [];
    if (D) {
      let ytErr = null;
      try {
        const st = await D.dlStatus();
        if (!st.ytdlp) throw Object.assign(new Error('yt-dlp is not installed.'), { noYtdlp: true });
        onProgress?.(null, 'Asking yt-dlp…');
        const off = progressListener(job, onProgress);
        const r = await D.dlStart(job, p.url).finally(off);
        await lib.refresh();
        ids = r.files.map((f) => lib.sources.find((s) => s.path === f)?.id).filter(Boolean);
      } catch (e) {
        if (signal?.aborted) throw new Error('Cancelled.');
        ytErr = e;
      }
      if (!ids.length && (p.site === 'x' || p.site === 'bluesky' || p.site === 'file')) {
        try { ids = await lightDownload(p, job, onProgress, signal); } catch (e2) { throw ytErr?.noYtdlp ? e2 : new Error(cleanErr(ytErr) + '\n(also tried: ' + e2.message + ')'); }
      } else if (!ids.length && ytErr) throw new Error(cleanErr(ytErr));
    } else ids = await lightDownload(p, job, onProgress, signal);
    if (!ids.length) throw new Error('Nothing was downloaded.');
    rememberLink(p, ids);
    return ids.map((id) => lib.sources.find((s) => s.id === id)).filter(Boolean);
  } finally { signal?.removeEventListener('abort', abort); }
}
const cleanErr = (e) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

function progressListener(job, onProgress) {
  if (D) { let on = true; D.onDlProgress((id, pr) => { if (on && id === job) onProgress?.(pr.pct / 100, pr.item > 0 ? `Downloading (file ${pr.item + 1})` : 'Downloading'); }); return () => { on = false; }; }
  const h = FA.addListener('dlprogress', (pr) => { if (pr.id === job) onProgress?.(pr.total > 0 ? pr.loaded / pr.total : null, `Downloading · ${(pr.loaded / 1048576).toFixed(1)} MB`); });
  return () => { Promise.resolve(h).then((x) => x?.remove?.()); };
}

async function lightDownload(p, job, onProgress, signal) {
  onProgress?.(null, p.site === 'x' ? 'Asking fxtwitter…' : p.site === 'bluesky' ? 'Asking Bluesky…' : 'Starting…');
  const files = await resolveLight(p.url);
  const ids = [];
  for (let i = 0; i < files.length; i++) {
    if (signal?.aborted) throw new Error('Cancelled.');
    const f = files[i];
    const label = files.length > 1 ? ` ${i + 1} of ${files.length}` : '';
    if (D) {
      const off = progressListener(job, (fr) => onProgress?.(fr, 'Downloading' + label));
      const d = await D.netDownload(job, f.url, f.name).finally(off);
      await lib.refresh();
      const it = lib.sources.find((s) => s.path === d.path);
      if (it) ids.push(it.id);
    } else {
      const off = progressListener(job, (fr, t) => onProgress?.(fr, t + label));
      let r;
      try { r = await FA.download({ id: job, url: f.url, name: f.name }); } finally { off(); }
      try {
        const name = fixExt(f.name, r.mime);
        if (lib.where === 'android') {
          const res = await FA.copyIn({ uri: lib.androidFolders.inbox, name, mime: mimeOf(name), path: 'file://' + r.path });
          ids.push((await FA.fingerprint({ uri: res.uri })).fp);
        } else {
          const blob = await (await fetch(window.Capacitor.convertFileSrc('file://' + r.path))).blob();
          const file = new Blob([blob], { type: mimeOf(name) });
          ids.push(await fingerprintBlob(file));
          await lib.backend.importBlobs([{ name, blob: file }]);
        }
      } finally { FA.deleteLocal({ path: r.path }).catch(() => {}); }
    }
  }
  if (!D) await lib.refresh();
  return ids;
}
/** The server knows best what it sent (a Tenor "gif" link can be an MP4). */
function fixExt(name, mime) {
  const ext = { 'video/mp4': 'mp4', 'video/webm': 'webm', 'image/gif': 'gif', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[String(mime || '').split(';')[0].trim()];
  return ext ? name.replace(/\.[^.]+$/, '.' + ext) : name;
}

function rememberLink(p, ids) {
  const m = lib.meta;
  m.links ||= {};
  m.links[p.key] = { url: p.url, at: Date.now(), files: ids, t: Date.now() };
  for (const id of ids) { const it = lib.touch(id); it.link = p.url; }
  lib.save();
}
