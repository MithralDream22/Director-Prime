// Export: renders the edit into a GIF, a video or an image, saves it to Exports and marks the source as used.

import { h, toast, modal, makeCanvas, seg, select, slider, switchEl, numField } from './util.js';
import { frameOf, renderFrame, outSize, GIF_PRESETS, GIF_DITHERS, clipLength } from './doc.js';
import { mediabunny, eachVideoFrame, inputFor } from './media.js';
import { lib, thumbUrl } from './library.js';
import { toSrt } from './subs.js';
import { isNative, shareFile } from './platform.js';
import { state, setSettings } from './state.js';

const D = window.desktop || null;

export const FORMATS = {
  video: [['gif', 'GIF'], ['mp4', 'MP4'], ['webm', 'WebM']],
  gif: [['gif', 'GIF'], ['mp4', 'MP4'], ['webm', 'WebM']],
  image: [['png', 'PNG'], ['jpg', 'JPEG'], ['webp', 'WebP']],
};

// ------------------------------------------------------------------ frame plan

/** The frames of the output: [{src: source time, t: output time, delay: ms}] */
export function framePlan(src, doc, fps) {
  const a = doc.trim.a, b = doc.trim.b, out = [];
  if (src.kind === 'gif' && !fps) {
    for (const f of src.frames) {
      const s = Math.max(f.t, a), e = Math.min(f.t + f.delay / 1000, b);
      if (e - s > 0.005) out.push({ src: f.t, t: s - a, delay: Math.round((e - s) * 1000) });
    }
    return out;
  }
  const step = 1 / fps;
  for (let t = a; t < b - 1e-6; t += step) out.push({ src: t, t: t - a, delay: Math.round(Math.min(step, b - t) * 1000) });
  return out;
}

/** Calls fn(drawer, frame, i) for every planned frame. */
async function eachFrame(src, plan, fn, signal) {
  if (src.kind === 'video') return eachVideoFrame(src, plan.map((f) => f.src), (drawer, i) => fn(drawer, plan[i], i), signal);
  for (let i = 0; i < plan.length; i++) { if (signal?.aborted) return; await fn(src.picture(plan[i].src), plan[i], i); }
}

function stage(doc, w, hh) {
  const cv = makeCanvas(w, hh), ctx = cv.getContext('2d', { willReadFrequently: true });
  const F = frameOf(doc), k = w / F.W;
  return { cv, ctx, draw(drawer, t) { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, w, hh); ctx.setTransform(k, 0, 0, hh / F.H, 0, 0); ctx.imageSmoothingQuality = 'high'; if (drawer) renderFrame(ctx, doc, drawer, t); } };
}

// ------------------------------------------------------------------ GIF

export async function renderGif(src, doc, o, onProgress, signal) {
  const { w, h: hh } = outSize(doc, o.width);
  const plan = framePlan(src, doc, src.kind === 'gif' && o.keepTiming ? 0 : o.fps);
  if (!plan.length) throw new Error('The clip is empty: check the trim.');
  const S = stage(doc, w, hh);
  if (o.encoder === 'gifski' && D?.gifski) {
    const pngs = [];
    await eachFrame(src, plan, async (drawer, f, i) => {
      S.draw(drawer, f.t);
      pngs.push(new Uint8Array(await (await S.cv.convertToBlob?.({ type: 'image/png' }) || await new Promise((r) => S.cv.toBlob(r, 'image/png'))).arrayBuffer()));
      onProgress?.(0.6 * (i + 1) / plan.length, 'Rendering frames');
    }, signal);
    if (signal?.aborted) return null;
    onProgress?.(0.65, 'Encoding with Gifski');
    const fps = plan.length / Math.max(0.05, plan.reduce((s, f) => s + f.delay, 0) / 1000);
    const bytes = await D.gifski({ frames: pngs, fps, quality: o.gifskiQuality || 90, loop: o.loop, width: w });
    return { blob: new Blob([bytes], { type: 'image/gif' }), w, h: hh, frames: plan.length };
  }
  const worker = new Worker(new URL('./gifworker.js', import.meta.url), { type: 'module' });
  try {
    const done = new Promise((res, rej) => {
      worker.onmessage = (e) => {
        if (e.data.type === 'progress') onProgress?.(0.5 + e.data.value * 0.5, 'Encoding GIF');
        else if (e.data.type === 'done') res(e.data.bytes);
        else if (e.data.type === 'error') rej(new Error(e.data.message));
      };
      worker.onerror = (e) => rej(new Error(e.message || 'The GIF encoder failed.'));
    });
    worker.postMessage({ type: 'start', w, h: hh, opts: { dither: o.dither, colors: o.colors, loop: o.loop } });
    await eachFrame(src, plan, async (drawer, f, i) => {
      S.draw(drawer, f.t);
      const data = S.ctx.getImageData(0, 0, w, hh).data;
      worker.postMessage({ type: 'frame', data: data.buffer, delay: f.delay }, [data.buffer]);
      onProgress?.(0.5 * (i + 1) / plan.length, 'Rendering frames');
    }, signal);
    if (signal?.aborted) return null;
    worker.postMessage({ type: 'finish' });
    const bytes = await done;
    return { blob: new Blob([bytes], { type: 'image/gif' }), w, h: hh, frames: plan.length };
  } finally { worker.terminate(); }
}

// ------------------------------------------------------------------ video (MP4 / WebM)

const QUALITY = { low: 'QUALITY_LOW', medium: 'QUALITY_MEDIUM', high: 'QUALITY_HIGH', best: 'QUALITY_VERY_HIGH' };
export async function videoSupport(w = 1280, hh = 720) {
  const M = await mediabunny();
  const res = {};
  for (const [fmt, codecs] of [['mp4', ['avc', 'hevc', 'vp9', 'av1']], ['webm', ['vp9', 'vp8', 'av1']]]) {
    try { res[fmt] = await M.getFirstEncodableVideoCodec(codecs, { width: w, height: hh }); } catch { res[fmt] = null; }
  }
  return res;
}

export async function renderVideo(src, doc, o, onProgress, signal) {
  const M = await mediabunny();
  const { w, h: hh } = outSize(doc, o.width, 0, true);
  const format = o.format === 'webm' ? new M.WebMOutputFormat() : new M.Mp4OutputFormat({ fastStart: 'in-memory' });
  const codec = await M.getFirstEncodableVideoCodec(format.getSupportedVideoCodecs(), { width: w, height: hh });
  if (!codec) throw new Error(`This device can't encode ${o.format.toUpperCase()} video. Try ${o.format === 'mp4' ? 'WebM' : 'MP4'} or GIF.`);
  const target = new M.BufferTarget();
  const output = new M.Output({ format, target });
  const quality = M[QUALITY[o.quality] || 'QUALITY_HIGH'];
  const S = stage(doc, w, hh);
  if (src.kind === 'video') {
    const input = await inputFor(src.item, src.url);
    const conv = await M.Conversion.init({
      input, output, trim: { start: doc.trim.a, end: doc.trim.b },
      video: { codec, bitrate: quality, forceTranscode: true, processedWidth: w, processedHeight: hh, process: (sample) => { S.draw((ctx, ww, h2) => sample.draw(ctx, 0, 0, ww, h2), sample.timestamp); return S.cv; } },
      audio: o.audio ? { bitrate: M.QUALITY_HIGH } : { discard: true },
    });
    if (!conv.isValid) throw new Error('This video can\'t be converted here: ' + conv.discardedTracks.map((t) => t.reason).join(', '));
    conv.onProgress = (p) => onProgress?.(p, 'Encoding video');
    const abort = () => conv.cancel();
    signal?.addEventListener('abort', abort);
    try { await conv.execute(); } catch (e) { if (signal?.aborted) return null; throw e; } finally { signal?.removeEventListener('abort', abort); }
  } else {
    // GIF source: frames with their own timing
    const vs = new M.CanvasSource(S.cv, { codec, bitrate: quality });
    output.addVideoTrack(vs, { frameRate: Math.min(60, Math.round(src.fps) || 15) });
    await output.start();
    const plan = framePlan(src, doc, 0);
    for (let i = 0; i < plan.length; i++) {
      if (signal?.aborted) { await output.cancel(); return null; }
      S.draw(src.picture(plan[i].src), plan[i].t);
      await vs.add(plan[i].t, plan[i].delay / 1000);
      onProgress?.((i + 1) / plan.length, 'Encoding video');
    }
    await output.finalize();
  }
  const type = o.format === 'webm' ? 'video/webm' : 'video/mp4';
  return { blob: new Blob([target.buffer], { type }), w, h: hh, frames: 0 };
}

// ------------------------------------------------------------------ image

export async function renderImage(src, doc, o) {
  const { w, h: hh } = outSize(doc, o.width);
  const S = stage(doc, w, hh);
  if (o.format === 'jpg') { S.ctx.fillStyle = '#fff'; S.ctx.fillRect(0, 0, w, hh); }
  S.draw(src.picture(0), 0);
  const type = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' }[o.format] || 'image/png';
  const blob = await new Promise((r) => S.cv.toBlob(r, type, o.quality));
  return { blob, w, h: hh, frames: 1 };
}

// ------------------------------------------------------------------ dialog

const fmtSize = (n) => (n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
const baseName = (n) => String(n || 'clip').replace(/\.[^.]+$/, '');
export function fileName(pattern, srcName, ext) {
  const d = new Date(), p2 = (v) => String(v).padStart(2, '0');
  const name = String(pattern || '{name}').replaceAll('{name}', baseName(srcName)).replaceAll('{date}', `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`).replaceAll('{time}', `${p2(d.getHours())}-${p2(d.getMinutes())}-${p2(d.getSeconds())}`);
  return name.replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').trim() + '.' + ext;
}

/** The export dialog. Resolves to {saved, action} ('library' | 'stay' | …), or null. */
export async function exportDialog(src, doc, item, { onChange } = {}) {
  const kind = src.kind;
  const O = doc.out;
  let fmt = (kind === 'image' ? O.image.format : O.kind === 'video' ? O.video.format : 'gif') || FORMATS[kind][0][0];
  const support = kind === 'image' ? {} : await videoSupport().catch(() => ({}));
  const gifski = D?.gifskiAvailable ? await D.gifskiAvailable().catch(() => false) : false;
  const body = h('div.col.export-body');
  const info = h('div.small.muted');
  let pattern = state.settings.namePattern || '{name}';

  const sizeInfo = () => {
    const width = fmt === 'gif' ? O.gif.width : kind === 'image' ? O.image.width : O.video.width;
    const s = outSize(doc, width, 0, fmt === 'mp4' || fmt === 'webm');
    const len = clipLength(doc);
    let t = `${s.w} × ${s.h} px`;
    if (kind !== 'image') t += ` · ${len.toFixed(2)} s`;
    if (fmt === 'gif') { const n = framePlan(src, doc, kind === 'gif' && O.gif.keepTiming ? 0 : O.gif.fps).length; t += ` · ${n} frames`; }
    info.textContent = t;
  };
  const draw = () => {
    const rows = [];
    rows.push(h('div.row', h('span.label', 'Format'), seg(FORMATS[kind].map(([id, l]) => [id, l + ((id === 'mp4' || id === 'webm') && !support[id] ? ' ✕' : ''), (id === 'mp4' || id === 'webm') && !support[id] ? 'Not available on this device' : '']), fmt, (v) => { fmt = v; if (kind === 'image') O.image.format = v; else { O.kind = v === 'gif' ? 'gif' : 'video'; if (v !== 'gif') O.video.format = v; } onChange?.(); draw(); })));
    if (fmt === 'gif') {
      const G = O.gif;
      rows.push(h('div.section',
        h('div.label', 'GIF'),
        h('div.presets-row', GIF_PRESETS.map(([id, label, p]) => h('button.chip' + (G.preset === id ? '.on' : ''), { on: { click: () => { Object.assign(G, p, { preset: id }); onChange?.(); draw(); } } }, label))),
        h('div.row.wrap',
          numField('Width', G.width, (v) => { G.width = v; G.preset = 'custom'; onChange?.(); sizeInfo(); }, { min: 0, max: 4096, step: 10, unit: 'px (0 = original)' }),
          kind === 'gif' ? switchEl('Keep the GIF\'s own timing', !!G.keepTiming, (v) => { G.keepTiming = v; onChange?.(); draw(); }) : null,
          kind === 'gif' && G.keepTiming ? null : numField('Frame rate', G.fps, (v) => { G.fps = v; G.preset = 'custom'; onChange?.(); sizeInfo(); }, { min: 1, max: 50, step: 1, unit: 'fps' })),
        h('div.row.wrap', h('span.small.muted', 'Encoder'),
          seg([['builtin', 'Built-in'], ...(gifski ? [['gifski', 'Gifski']] : [])], gifski ? G.encoder : 'builtin', (v) => { G.encoder = v; onChange?.(); draw(); })),
        G.encoder === 'gifski' && gifski
          ? slider('Quality', 30, 100, 1, G.gifskiQuality || 90, (v) => { G.gifskiQuality = v; onChange?.(); })
          : h('div.col',
            h('div.row.wrap', h('span.small.muted', 'Colours'), select(GIF_DITHERS.map(([id, l]) => [id, l]), G.dither, (v) => { G.dither = v; onChange?.(); draw(); }),
              numField('Max colours', G.colors, (v) => { G.colors = v; onChange?.(); }, { min: 4, max: 255, step: 1 })),
            h('div.small.muted', (GIF_DITHERS.find((d) => d[0] === G.dither) || GIF_DITHERS[0])[2])),
        h('div.row.wrap', h('span.small.muted', 'Loop'), seg([[0, 'Forever'], [-1, 'Play once'], ['n', 'Times…']], G.loop > 0 ? 'n' : G.loop, (v) => { G.loop = v === 'n' ? 3 : v; onChange?.(); draw(); }),
          G.loop > 0 ? numField('Repeats', G.loop, (v) => { G.loop = v; onChange?.(); }, { min: 1, max: 100 }) : null),
        !gifski && D ? h('div.small.muted', 'Tip: install gifski (sudo pacman -S gifski) for an extra, slower, best-looking encoder.') : null,
      ));
    } else if (fmt === 'mp4' || fmt === 'webm') {
      const V = O.video;
      rows.push(h('div.section', h('div.label', 'Video'),
        !support[fmt] ? h('div.small', { style: { color: 'var(--danger)' } }, `${fmt.toUpperCase()} encoding isn't available on this device.`) : h('div.small.muted', `Codec: ${support[fmt]}`),
        h('div.row.wrap', numField('Width', V.width, (v) => { V.width = v; onChange?.(); sizeInfo(); }, { min: 0, max: 7680, step: 10, unit: 'px (0 = original)' }),
          h('span.small.muted', 'Quality'), seg([['medium', 'Medium'], ['high', 'High'], ['best', 'Best']], V.quality, (v) => { V.quality = v; onChange?.(); })),
        kind === 'video' ? switchEl('Keep the sound', V.audio, (v) => { V.audio = v; onChange?.(); }) : null,
        doc.subs.items.length ? switchEl('Also save the subtitles as an .srt file', V.srt, (v) => { V.srt = v; onChange?.(); }) : null,
      ));
    } else {
      const I = O.image;
      rows.push(h('div.section', h('div.label', 'Image'),
        h('div.row.wrap', numField('Width', I.width, (v) => { I.width = v; onChange?.(); sizeInfo(); }, { min: 0, max: 8192, step: 10, unit: 'px (0 = original)' })),
        fmt !== 'png' ? slider('Quality', 0.5, 1, 0.01, I.quality, (v) => { I.quality = v; onChange?.(); }, (v) => Math.round(v * 100) + '%') : null));
    }
    const nameInp = h('input.input', { value: pattern, title: '{name} is the source file\'s name, {date} and {time} are now. The extension is added for you; an existing file is never overwritten.' });
    nameInp.addEventListener('input', () => { pattern = nameInp.value; });
    rows.push(h('div.row', h('span.label', 'Name'), nameInp));
    rows.push(info);
    body.replaceChildren(...rows);
    sizeInfo();
  };
  draw();
  const go = await modal('Export', body, [{ label: 'Cancel', value: false }, { label: '⤓ Export', primary: true, value: true }], { wide: true });
  if (!go) return null;
  if ((fmt === 'mp4' || fmt === 'webm') && !support[fmt]) { toast(`${fmt.toUpperCase()} isn't available on this device.`); return null; }
  setSettings({ namePattern: pattern });
  return runExport(src, doc, item, fmt, pattern);
}

async function runExport(src, doc, item, fmt, pattern) {
  const ctl = new AbortController();
  const bar = h('div.progress', h('div', { style: { width: '0%' } }));
  const label = h('div.small.muted', 'Starting…');
  const back = h('div.modal-back', h('div.modal', h('div.modal-title', 'Exporting'), h('div.modal-body', label, bar), h('div.modal-btns', h('button.btn', { on: { click: () => ctl.abort() } }, 'Cancel'))));
  document.body.append(back);
  const onProgress = (p, what) => { bar.firstChild.style.width = Math.round(Math.min(1, p) * 100) + '%'; label.textContent = `${what} · ${Math.round(Math.min(1, p) * 100)}%`; };
  const t0 = performance.now();
  try {
    let r;
    if (fmt === 'gif') r = await renderGif(src, doc, doc.out.gif, onProgress, ctl.signal);
    else if (fmt === 'mp4' || fmt === 'webm') r = await renderVideo(src, doc, { ...doc.out.video, format: fmt }, onProgress, ctl.signal);
    else r = await renderImage(src, doc, doc.out.image);
    if (!r || ctl.signal.aborted) { toast('Export cancelled'); return null; }
    label.textContent = 'Saving…';
    const name = fileName(pattern, item.name, fmt);
    const saved = await lib.saveExport(name, r.blob, { source: item.id, sourceName: item.name, project: lib.projectOf(item.id), kind: fmt });
    if ((fmt === 'mp4' || fmt === 'webm') && doc.out.video.srt && doc.subs.items.length) {
      await lib.saveSideFile(name.replace(/\.[^.]+$/, '.srt'), new Blob([toSrt(doc.subs.items)], { type: 'application/x-subrip' }));
    }
    back.remove();
    const action = await resultCard(saved, r, (performance.now() - t0) / 1000);
    return { saved, action };
  } catch (e) {
    console.error(e);
    back.remove();
    await modal('Export failed', h('p', String(e?.message || e)));
    return null;
  } finally { back.remove(); }
}

async function resultCard(saved, r, secs) {
  const url = URL.createObjectURL(r.blob);
  const isVid = /^video/.test(r.blob.type);
  const preview = isVid ? h('video.result-media', { src: url, autoplay: true, loop: true, muted: true, playsInline: true }) : h('img.result-media', { src: url, alt: '' });
  const facts = h('div.small.muted', `${saved.name} · ${fmtSize(r.blob.size)} · ${r.w} × ${r.h}${r.frames > 1 ? ` · ${r.frames} frames` : ''} · ${secs.toFixed(1)} s`);
  const btns = [{ label: 'Keep editing', value: 'stay' }];
  if (D && saved.path) btns.unshift({ label: '📂 Show in folder', value: 'show' });
  if (isNative) btns.unshift({ label: '⇪ Share', value: 'share' });
  btns.push({ label: '← Library', primary: true, value: 'library' });
  const v = await modal('Saved ✓', [preview, facts, h('div.small', '✓ The source is now marked as used.')], btns, { wide: true });
  if (v === 'show') D.show(saved.path);
  if (v === 'share') await shareFile(saved.name, r.blob).catch((e) => toast(String(e.message || e)));
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  thumbUrl(saved);
  return v;
}
export { resultCard };
