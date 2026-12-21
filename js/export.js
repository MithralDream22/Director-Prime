// Export: renders the edit into a GIF, a video or an image, saves it to Exports and marks the source as used.

import { h, toast, modal, makeCanvas, seg, select, slider, switchEl, numField, debounce } from './util.js';
import { frameOf, renderFrame, outSize, GIF_PRESETS, GIF_DITHERS, clipLength, outLength } from './doc.js';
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

/**
 * The frames of the output: [{src: source time, t: clip time (for captions), delay: ms}].
 * fps 0 = a GIF source's own frames. The speed (doc.speed, 1 = 100 %) shortens or stretches the delays:
 * captions and subtitles stay on the same picture whatever the speed.
 */
export function framePlan(src, doc, fps, speed = doc.speed || 1) {
  const a = doc.trim.a, b = doc.trim.b, out = [];
  if (src.kind === 'gif' && !fps) {
    for (const f of src.frames) {
      const s = Math.max(f.t, a), e = Math.min(f.t + f.delay / 1000, b);
      if (e - s > 0.005) out.push({ src: f.t, t: s - a, delay: Math.max(10, Math.round(((e - s) * 1000) / speed)) });
    }
    return out;
  }
  const L = b - a, step = 1 / fps, n = Math.max(1, Math.ceil((L / speed) * fps - 1e-6));
  for (let k = 0; k < n; k++) {
    const to = k * step, tc = to * speed;
    out.push({ src: a + tc, t: tc, delay: Math.round(Math.min(step, L / speed - to) * 1000) });
  }
  return out;
}
const gifFps = (src, doc) => (src.kind === 'gif' && doc.out.gif.keepTiming ? 0 : doc.out.gif.fps || 12);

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
  const plan = framePlan(src, doc, gifFps(src, doc));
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
    const bytes = await D.gifski({ frames: pngs, fps, quality: o.gifskiQuality || 90, lossy: o.lossy || 0, loop: o.loop, width: w });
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
    worker.postMessage({ type: 'start', w, h: hh, opts: { dither: o.dither, colors: o.colors, loop: o.loop, lossy: o.lossy || 0 } });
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
  const speed = doc.speed || 1;
  if (src.kind === 'video' && Math.abs(speed - 1) < 1e-3) {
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
    // frame by frame: GIF sources (their own timing), and videos played faster or slower (no sound then)
    const fps = src.kind === 'video' ? Math.min(60, Math.round(src.fps) || 30) : 0;
    const plan = framePlan(src, doc, fps, speed);
    const rate = src.kind === 'video' ? fps : Math.min(60, Math.round((src.fps || 15) / speed) || 15);
    const vs = new M.CanvasSource(S.cv, { codec, bitrate: quality });
    output.addVideoTrack(vs, { frameRate: Math.max(1, rate) });
    await output.start();
    let at = 0;
    await eachFrame(src, plan, async (drawer, f, i) => {
      S.draw(drawer, f.t);
      await vs.add(at, f.delay / 1000);
      at += f.delay / 1000;
      onProgress?.((i + 1) / plan.length, 'Encoding video');
    }, signal);
    if (signal?.aborted) { await output.cancel(); return null; }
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

// ------------------------------------------------------------------ size estimate

const CODEC_FACTOR = { avc: 1, hevc: 0.6, vp9: 0.6, av1: 0.4, vp8: 1.2 };
const QUALITY_FACTOR = { low: 0.3 * Math.exp(2.5538 * 0.25), medium: 0.3 * Math.exp(2.5538 * 0.5), high: 0.3 * Math.exp(2.5538 * 0.75), best: 0.3 * Math.exp(2.5538) };
let sampleCache = null; // rendered sample frames, reused while only the encoder options change

/** Encodes frames in the GIF worker; resolves to {bytes} or, with opts.estimate, {header, sizes}. */
function gifWorker(w, hh, frames, opts, signal) {
  const worker = new Worker(new URL('./gifworker.js', import.meta.url), { type: 'module' });
  return new Promise((res, rej) => {
    const stop = () => { worker.terminate(); rej(new DOMException('aborted', 'AbortError')); };
    signal?.addEventListener('abort', stop, { once: true });
    worker.onmessage = (e) => {
      if (e.data.type === 'estimate' || e.data.type === 'done') { signal?.removeEventListener('abort', stop); worker.terminate(); res(e.data); }
      else if (e.data.type === 'error') { worker.terminate(); rej(new Error(e.data.message)); }
    };
    worker.onerror = (e) => { worker.terminate(); rej(new Error(e.message || 'The GIF encoder failed.')); };
    worker.postMessage({ type: 'start', w, h: hh, opts });
    for (const f of frames) { const copy = f.data.slice(); worker.postMessage({ type: 'frame', data: copy.buffer, delay: f.delay, run: f.run }, [copy.buffer]); }
    worker.postMessage({ type: 'finish' });
  });
}

/**
 * About how big the export will be, in bytes: {bytes, exact}.
 * GIF: a few short runs of real frames go through the same encoder; the first frame of a run tells what a full
 * frame costs, the others what a changing frame costs. Video: the encoder's bitrate for this size and quality.
 */
export async function estimateSize(src, doc, fmt, { codec = 'avc', signal } = {}) {
  const O = doc.out;
  if (fmt === 'gif') {
    const { w, h: hh } = outSize(doc, O.gif.width);
    const plan = framePlan(src, doc, gifFps(src, doc));
    const N = plan.length;
    if (!N) return { bytes: 0, exact: true };
    const all = N <= 12, runLen = all ? N : 4;
    const starts = all ? [0] : [0.12, 0.5, 0.82].map((f) => Math.min(N - runLen, Math.floor(f * N)));
    const pick = [];
    starts.forEach((s0, r) => { for (let i = s0; i < s0 + runLen; i++) pick.push({ ...plan[i], run: r }); });
    const key = JSON.stringify([doc.layers, doc.subs, doc.band, doc.crop, doc.rot, doc.flipH, w, hh, pick.map((f) => f.src.toFixed(4))]);
    if (sampleCache?.key !== key) {
      const S = stage(doc, w, hh), frames = [];
      await eachFrame(src, pick, async (drawer, f) => { S.draw(drawer, f.t); frames.push({ data: S.ctx.getImageData(0, 0, w, hh).data, delay: f.delay, run: f.run }); }, signal);
      if (signal?.aborted) return null;
      sampleCache = { key, frames };
    }
    const r = await gifWorker(w, hh, sampleCache.frames, { dither: O.gif.dither, colors: O.gif.colors, loop: O.gif.loop, lossy: O.gif.lossy || 0, estimate: true }, signal);
    if (all) return { bytes: r.header + r.sizes.reduce((t, x) => t + x.bytes, 0), exact: O.gif.encoder !== 'gifski' };
    const firsts = r.sizes.filter((x) => x.first), rest = r.sizes.filter((x) => !x.first);
    const avg = (l) => l.reduce((t, x) => t + x.bytes, 0) / Math.max(1, l.length);
    return { bytes: Math.round(r.header + avg(firsts) + (N - 1) * avg(rest)), exact: false };
  }
  if (fmt === 'mp4' || fmt === 'webm') {
    const { w, h: hh } = outSize(doc, O.video.width, 0, true);
    const secs = src.kind === 'gif' ? framePlan(src, doc, 0).reduce((t, f) => t + f.delay, 0) / 1000 : outLength(doc);
    const vbr = 3e6 * Math.pow((w * hh) / (1920 * 1080), 0.95) * (CODEC_FACTOR[codec] ?? 1) * (QUALITY_FACTOR[O.video.quality] || QUALITY_FACTOR.high);
    const audio = src.kind === 'video' && O.video.audio && Math.abs((doc.speed || 1) - 1) < 1e-3 ? 160e3 : 0;
    return { bytes: Math.round(((vbr + audio) * secs) / 8 * 1.02 + 4000), exact: false };
  }
  const r = await renderImage(src, doc, O.image);
  return { bytes: r.blob.size, exact: true };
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

  const sizeLine = h('span'), estLine = h('span.estimate');
  info.append(sizeLine, estLine);
  let estGen = 0, estCtl = null;
  const runEstimate = debounce(async () => {
    const gen = ++estGen;
    estCtl?.abort(); estCtl = new AbortController();
    estLine.textContent = ' · estimating the size…';
    try {
      const r = await estimateSize(src, doc, fmt, { codec: support[fmt] || 'avc', signal: estCtl.signal });
      if (gen !== estGen || !r) return;
      const rough = fmt === 'gif' && O.gif.encoder === 'gifski' && gifski ? ' (measured with the built-in encoder)' : '';
      estLine.textContent = ` · ${r.exact ? '' : '≈ '}${fmtSize(r.bytes)}${rough}`;
      estLine.title = r.exact ? 'The size of the file' : fmt === 'gif' ? 'Estimated by encoding a few stretches of the clip' : 'Estimated from the encoder\'s bitrate for this size and quality';
    } catch (e) { if (gen === estGen && e?.name !== 'AbortError') { estLine.textContent = ''; console.warn('estimate', e); } }
  }, 350);
  const sizeInfo = () => {
    const width = fmt === 'gif' ? O.gif.width : kind === 'image' ? O.image.width : O.video.width;
    const s = outSize(doc, width, 0, fmt === 'mp4' || fmt === 'webm');
    let t = `${s.w} × ${s.h} px`;
    if (kind !== 'image') t += ` · ${outLength(doc).toFixed(2)} s`;
    if (fmt === 'gif') t += ` · ${framePlan(src, doc, gifFps(src, doc)).length} frames`;
    sizeLine.textContent = t;
    runEstimate();
  };
  const draw = () => {
    const rows = [];
    rows.push(h('div.row', h('span.label', 'Format'), seg(FORMATS[kind].map(([id, l]) => [id, l + ((id === 'mp4' || id === 'webm') && !support[id] ? ' ✕' : ''), (id === 'mp4' || id === 'webm') && !support[id] ? 'Not available on this device' : '']), fmt, (v) => { fmt = v; if (kind === 'image') O.image.format = v; else { O.kind = v === 'gif' ? 'gif' : 'video'; if (v !== 'gif') O.video.format = v; } onChange?.(); draw(); })));
    if (fmt === 'gif') {
      const G = O.gif;
      const speed = Math.round((doc.speed || 1) * 100);
      rows.push(h('div.section',
        h('div.label', 'GIF'),
        h('div.presets-row', GIF_PRESETS.map(([id, label, p]) => h('button.chip' + (G.preset === id && G.width === p.width ? '.on' : ''), { on: { click: () => { Object.assign(G, p, { preset: id }); onChange?.(); draw(); } } }, label))),
        h('div.row.wrap',
          numField('Width', G.width, (v) => { G.width = v; G.preset = 'custom'; onChange?.(); draw(); }, { min: 0, max: 4096, step: 10, unit: 'px (0 = original)' }),
          kind === 'gif' ? switchEl('Keep the GIF\'s own timing', !!G.keepTiming, (v) => { G.keepTiming = v; onChange?.(); draw(); }) : null,
          kind === 'gif' && G.keepTiming ? null : numField('Frame rate', G.fps, (v) => { G.fps = v; setSettings({ lastGifFps: v }); onChange?.(); sizeInfo(); }, { min: 1, max: 50, step: 1, unit: 'fps' })),
        h('div.small.muted', `Speed ${speed} %${speed !== 100 ? ` (plays in ${outLength(doc).toFixed(2)} s instead of ${clipLength(doc).toFixed(2)} s)` : ''}. Frame rate and speed are also under the picture.`),
        h('div.row.wrap', h('span.small.muted', 'Encoder'),
          seg([['builtin', 'Built-in'], ...(gifski ? [['gifski', 'Gifski']] : [])], gifski ? G.encoder : 'builtin', (v) => { G.encoder = v; onChange?.(); draw(); })),
        G.encoder === 'gifski' && gifski
          ? slider('Quality', 30, 100, 1, G.gifskiQuality || 90, (v, done) => { G.gifskiQuality = v; onChange?.(); if (done) runEstimate(); })
          : h('div.col',
            h('div.row.wrap', h('span.small.muted', 'Colours'), select(GIF_DITHERS.map(([id, l]) => [id, l]), G.dither, (v) => { G.dither = v; onChange?.(); draw(); }),
              numField('Max colours', G.colors, (v) => { G.colors = v; onChange?.(); runEstimate(); }, { min: 4, max: 255, step: 1 })),
            h('div.small.muted', (GIF_DITHERS.find((d) => d[0] === G.dither) || GIF_DITHERS[0])[2])),
        h('div.row.wrap', switchEl('Lossy compression', G.lossy > 0, (v) => { G.lossy = v ? (G.lossyLevel || 40) : 0; setSettings({ gifLossy: G.lossy }); onChange?.(); draw(); },
          'Lets the encoder swap pixels for near colours where that compresses better. Files get much smaller; up close you may see a little grain.'),
        G.lossy > 0 ? slider('Strength', 5, 100, 1, G.lossy, (v, done) => { G.lossy = G.lossyLevel = v; if (done) { setSettings({ gifLossy: v }); onChange?.(); runEstimate(); } }) : null),
        G.lossy > 0 ? h('div.small.muted', 'On for every GIF you export from now on, until you switch it off. 30–50 is barely visible; above 70 the grain shows.') : null,
        h('div.row.wrap', h('span.small.muted', 'Loop'), seg([[0, 'Forever'], [-1, 'Play once'], ['n', 'Times…']], G.loop > 0 ? 'n' : G.loop, (v) => { G.loop = v === 'n' ? 3 : v; onChange?.(); draw(); }),
          G.loop > 0 ? numField('Repeats', G.loop, (v) => { G.loop = v; onChange?.(); }, { min: 1, max: 100 }) : null),
        !gifski && D ? h('div.small.muted', 'Tip: install gifski (sudo pacman -S gifski) for an extra, slower, best-looking encoder.') : null,
      ));
    } else if (fmt === 'mp4' || fmt === 'webm') {
      const V = O.video;
      rows.push(h('div.section', h('div.label', 'Video'),
        !support[fmt] ? h('div.small', { style: { color: 'var(--danger)' } }, `${fmt.toUpperCase()} encoding isn't available on this device.`) : h('div.small.muted', `Codec: ${support[fmt]}`),
        h('div.row.wrap', numField('Width', V.width, (v) => { V.width = v; onChange?.(); sizeInfo(); }, { min: 0, max: 7680, step: 10, unit: 'px (0 = original)' }),
          h('span.small.muted', 'Quality'), seg([['medium', 'Medium'], ['high', 'High'], ['best', 'Best']], V.quality, (v) => { V.quality = v; onChange?.(); runEstimate(); })),
        kind === 'video' && Math.abs((doc.speed || 1) - 1) < 1e-3 ? switchEl('Keep the sound', V.audio, (v) => { V.audio = v; onChange?.(); runEstimate(); }) : null,
        kind === 'video' && Math.abs((doc.speed || 1) - 1) >= 1e-3 ? h('div.small.muted', `Played at ${Math.round(doc.speed * 100)} %, so the video is saved without sound.`) : null,
        doc.subs.items.length ? switchEl('Also save the subtitles as an .srt file', V.srt, (v) => { V.srt = v; onChange?.(); }) : null,
      ));
    } else {
      const I = O.image;
      rows.push(h('div.section', h('div.label', 'Image'),
        h('div.row.wrap', numField('Width', I.width, (v) => { I.width = v; onChange?.(); sizeInfo(); }, { min: 0, max: 8192, step: 10, unit: 'px (0 = original)' })),
        fmt !== 'png' ? slider('Quality', 0.5, 1, 0.01, I.quality, (v, done) => { I.quality = v; onChange?.(); if (done) runEstimate(); }, (v) => Math.round(v * 100) + '%') : null));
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
  estGen++; estCtl?.abort(); runEstimate.cancel?.();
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
