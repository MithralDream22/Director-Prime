// "🔗 Link": paste the link of a post; its video, GIF or pictures are downloaded into the Inbox.

import { h, toast, fmtDate, select } from './util.js';
import { lib } from './library.js';
import { downloadLink, parseLink, knownLink, firstUrl } from './downloader.js';

const D = window.desktop || null;
let open = false;

/** Opens the dialog. onDone(items) gets the new library items. autoStart downloads right away (shared links). */
export async function linkDialog(prefill = '', { onDone, autoStart = false } = {}) {
  if (open) return;
  open = true;
  const ctl = { abort: null };
  const inp = h('input.input', { type: 'url', placeholder: 'https://x.com/… or https://bsky.app/…', value: prefill || '', spellcheck: false });
  const warn = h('div.col');
  const tool = h('div.col');
  const bar = h('div.progress.hidden', h('div', { style: { width: '0%' } }));
  const status = h('div.small.muted');
  const goBtn = h('button.btn.primary', '⇩ Download');
  const cancelBtn = h('button.btn', 'Close');
  const what = D
    ? 'X/Twitter, Bluesky, and whatever else yt-dlp supports (Reddit, Tumblr, Instagram…). The file goes into the Inbox.'
    : 'X/Twitter (through the fxtwitter service), Bluesky, and direct links to media files. The file goes into the Inbox.';
  const back = h('div.modal-back', h('div.modal.wide',
    h('div.modal-title', '🔗 Download from a link'),
    h('div.modal-body', h('div.small.muted', what), inp, warn, tool, bar, status),
    h('div.modal-btns', cancelBtn, goBtn)));
  document.body.append(back);
  const close = () => { open = false; back.remove(); removeEventListener('keydown', key, true); };
  const key = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); if (ctl.abort) ctl.abort.abort(); else close(); }
    else if (e.key === 'Enter' && document.activeElement === inp) { e.preventDefault(); start(); }
  };
  addEventListener('keydown', key, true);
  back.addEventListener('pointerdown', (e) => { if (e.target === back && !ctl.abort) close(); });
  cancelBtn.addEventListener('click', () => { if (ctl.abort) ctl.abort.abort(); else close(); });
  goBtn.addEventListener('click', () => start());

  // already downloaded?
  const check = () => {
    const url = firstUrl(inp.value) || inp.value.trim();
    const k = url && knownLink(url);
    warn.replaceChildren();
    if (!k) { goBtn.textContent = '⇩ Download'; return; }
    const items = (k.files || []).map((id) => lib.sources.find((s) => s.id === id)).filter(Boolean);
    const used = (k.files || []).some((id) => lib.isUsed(id));
    warn.append(h('div.section.dup-warn',
      h('b', used ? '⚠ Already downloaded — and used' : '⚠ Already downloaded'),
      h('div.small', `You downloaded this post on ${fmtDate(k.at)}${items.length ? ': ' + items.map((s) => s.name).join(', ') : ' (the file isn\'t in your folders anymore)'}.`),
      items.length ? h('div.row', h('button.btn.small', { on: { click: () => { close(); onDone?.(items); } } }, 'Show it')) : null));
    goBtn.textContent = '⇩ Download again';
  };
  inp.addEventListener('input', check);

  // desktop: is yt-dlp there?
  async function drawTool() {
    if (!D) return;
    const st = await D.dlStatus();
    const parts = [];
    if (!st.ytdlp) {
      const inst = h('button.btn.small', { on: { click: async () => {
        inst.disabled = true; inst.textContent = 'Downloading yt-dlp…';
        try { const v = await D.dlInstall(); toast('yt-dlp ' + v + ' installed'); } catch (e) { toast('Could not install yt-dlp: ' + e.message, 6000); }
        drawTool();
      } } }, '⇩ Get yt-dlp');
      parts.push(h('div.section', h('b', 'yt-dlp isn\'t installed'),
        h('div.small', 'Install it with your package manager (sudo pacman -S yt-dlp), or let Director Prime download the official build from yt-dlp\'s GitHub releases. Until then only X and Bluesky links work.'),
        h('div.row', inst)));
    } else {
      const cookies = select([['', 'No (public posts)'], ['firefox', 'Firefox'], ['chromium', 'Chromium'], ['chrome', 'Chrome'], ['brave', 'Brave'], ['vivaldi', 'Vivaldi'], ['opera', 'Opera'], ['edge', 'Edge']], st.cookies, (v) => D.dlSetCookies(v), 'Use your logins from this browser for posts that need you to be signed in');
      cookies.style.width = 'auto';
      parts.push(h('div.row.wrap.small.muted', `yt-dlp ${st.version || ''}`,
        st.own ? h('button.btn.small', { on: { click: async (e) => { e.currentTarget.disabled = true; try { toast('yt-dlp ' + (await D.dlUpdate())); } catch (err) { toast(err.message, 6000); } drawTool(); } } }, '⟳ Update') : null,
        h('span.spacer'), h('span', 'Sign in as:'), cookies));
      if (!st.ffmpeg) parts.push(h('div.small', { style: { color: 'var(--danger)' } }, 'ffmpeg wasn\'t found: some sites (Bluesky videos, Reddit) need it to join picture and sound. sudo pacman -S ffmpeg'));
    }
    tool.replaceChildren(...parts);
  }
  drawTool().catch(() => {});

  async function start() {
    if (ctl.abort) return;
    const url = firstUrl(inp.value) || inp.value.trim();
    if (!parseLink(url)) { status.textContent = 'That doesn\'t look like a link.'; inp.focus(); return; }
    ctl.abort = new AbortController();
    goBtn.disabled = true; inp.disabled = true; cancelBtn.textContent = 'Cancel';
    bar.classList.remove('hidden'); bar.classList.add('busy');
    status.textContent = 'Starting…';
    try {
      const items = await downloadLink(url, {
        signal: ctl.abort.signal,
        onProgress: (fr, text) => {
          status.textContent = text + (fr != null ? ` · ${Math.round(fr * 100)}%` : '');
          bar.classList.toggle('busy', fr == null);
          bar.firstChild.style.width = fr != null ? Math.round(fr * 100) + '%' : '30%';
        },
      });
      close();
      toast(`${items.length} file${items.length > 1 ? 's' : ''} added to the Inbox`);
      onDone?.(items);
    } catch (e) {
      ctl.abort = null;
      goBtn.disabled = false; inp.disabled = false; cancelBtn.textContent = 'Close';
      bar.classList.add('hidden');
      status.textContent = '';
      status.append(h('span', { style: { color: 'var(--danger)', whiteSpace: 'pre-line' } }, String(e?.message || e)));
    }
  }

  check();
  setTimeout(() => { inp.focus(); inp.select(); }, 30);
  if (!prefill && navigator.clipboard?.readText) navigator.clipboard.readText().then((t) => { const u = firstUrl(t); if (u && !inp.value) { inp.value = u; check(); inp.select(); } }).catch(() => {});
  if (autoStart && prefill) start();
}
