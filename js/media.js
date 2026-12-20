// Opening a source for editing (image, GIF, video) and reading its frames for export.

import { GifReader } from '../vendor/omggif.mjs';
import { lib } from './library.js';

/**
 * A loaded source: { kind, w, h, duration, fps, picture(t) → drawer(ctx, w, h), url, video?, frames? , close() }
 * For video, the editor plays the <video> element; picture() draws whatever frame it shows.
 */
export async function openSource(item) {
  if (item.kind === 'video') return openVideo(item);
  const blob = await lib.blob(item);
  if (!blob) throw new Error('The file could not be read.');
  if (item.kind === 'gif') {
    const g = decodeGif(new Uint8Array(await blob.arrayBuffer()));
    if (g.frames.length > 1) return g;
  }
  const img = await createImageBitmap(blob, { imageOrientation: 'from-image' }).catch(() => null) || await imgEl(blob);
  return { kind: 'image', w: img.width, h: img.height, duration: 0, fps: 0, picture: () => (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h), close: () => img.close?.() };
}
function imgEl(blob) {
  return new Promise((res, rej) => { const u = URL.createObjectURL(blob), i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('This image could not be read.')); i.src = u; });
}

// ------------------------------------------------------------------ GIF

/** All frames, composited (disposal handled), with their times. */
export function decodeGif(bytes) {
  const r = new GifReader(bytes);
  const W = r.width, H = r.height, n = r.numFrames();
  const canvas = new Uint8ClampedArray(W * H * 4);
  const frames = [];
  let t = 0, saved = null;
  for (let i = 0; i < n; i++) {
    const info = r.frameInfo(i);
    if (info.disposal === 3) saved = canvas.slice();
    r.decodeAndBlitFrameRGBA(i, canvas);
    let delay = info.delay * 10;
    if (delay < 20) delay = 100; // browsers treat 0–10 ms as 100 ms
    const cv = new OffscreenCanvas(W, H);
    cv.getContext('2d').putImageData(new ImageData(canvas.slice(), W, H), 0, 0);
    frames.push({ cv, t, delay });
    t += delay / 1000;
    if (info.disposal === 2) {
      for (let y = info.y; y < info.y + info.height; y++) for (let x = info.x; x < info.x + info.width; x++) { const k = (y * W + x) * 4; canvas[k] = canvas[k + 1] = canvas[k + 2] = canvas[k + 3] = 0; }
    } else if (info.disposal === 3 && saved) canvas.set(saved);
  }
  const duration = t;
  const frameAt = (tt) => {
    let lo = 0, hi = frames.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (frames[mid].t <= tt + 1e-6) lo = mid; else hi = mid - 1; }
    return frames[lo];
  };
  return {
    kind: 'gif', w: W, h: H, duration, fps: n / Math.max(duration, 0.01), frames, frameAt, loop: r.loopCount?.() ?? 0,
    picture: (tt) => { const f = frameAt(tt); return (ctx, w, h) => ctx.drawImage(f.cv, 0, 0, w, h); },
    close() { frames.length = 0; },
  };
}

// ------------------------------------------------------------------ video

async function openVideo(item) {
  const url = await lib.url(item);
  const v = document.createElement('video');
  v.preload = 'auto'; v.playsInline = true; v.crossOrigin = 'anonymous'; v.src = url;
  await new Promise((res, rej) => {
    v.onloadeddata = res;
    v.onerror = () => rej(new Error('This video could not be played here (' + (v.error?.message || 'unsupported format') + ').'));
    setTimeout(() => rej(new Error('The video took too long to open.')), 30000);
  });
  let fps = 30;
  try { fps = await frameRateOf(item, url) || 30; } catch { /* keep 30 */ }
  return {
    kind: 'video', w: v.videoWidth, h: v.videoHeight, duration: v.duration || 0, fps, video: v, url, item,
    picture: () => (ctx, w, h) => ctx.drawImage(v, 0, 0, w, h),
    close() { v.pause(); v.removeAttribute('src'); v.load(); if (url.startsWith('blob:')) URL.revokeObjectURL(url); },
  };
}

let MB = null;
export async function mediabunny() { return (MB ||= await import('../vendor/mediabunny.min.mjs')); }

/** A mediabunny Input for a library item (streams by URL when it can, else reads the whole file). */
export async function inputFor(item, url) {
  const M = await mediabunny();
  if (url && !url.startsWith('blob:')) {
    try {
      const inp = new M.Input({ source: new M.UrlSource(url), formats: M.ALL_FORMATS });
      await inp.getPrimaryVideoTrack();
      return inp;
    } catch (e) { console.warn('streaming input failed, reading the file', e); }
  }
  const blob = await lib.blob(item);
  return new M.Input({ source: new M.BlobSource(blob), formats: M.ALL_FORMATS });
}
async function frameRateOf(item, url) {
  const inp = await inputFor(item, url);
  const tr = await inp.getPrimaryVideoTrack();
  if (!tr) return 0;
  const st = await tr.computePacketStats(120);
  return Math.round((st.averagePacketRate || 30) * 100) / 100;
}

/**
 * Frames of a video at the given times (seconds in the source), as drawers. Calls fn(drawer, index) in order.
 * Uses WebCodecs through mediabunny; falls back to seeking the <video> element.
 */
export async function eachVideoFrame(src, times, fn, signal) {
  try {
    const M = await mediabunny();
    const inp = await inputFor(src.item, src.url);
    const track = await inp.getPrimaryVideoTrack();
    if (!track || !(await track.canDecode())) throw new Error('cannot decode');
    const sink = new M.VideoSampleSink(track);
    let i = 0;
    for await (const s of sink.samplesAtTimestamps(times)) {
      if (signal?.aborted) { s?.close(); break; }
      try { await fn(s ? (ctx, w, h) => s.draw(ctx, 0, 0, w, h) : null, i++); } finally { s?.close(); }
    }
    return;
  } catch (e) {
    if (signal?.aborted) return;
    console.warn('WebCodecs decoding failed, seeking the video instead', e);
  }
  const v = document.createElement('video');
  v.muted = true; v.preload = 'auto'; v.crossOrigin = 'anonymous'; v.src = src.url;
  await new Promise((res, rej) => { v.onloadeddata = res; v.onerror = () => rej(new Error('video')); });
  for (let i = 0; i < times.length; i++) {
    if (signal?.aborted) break;
    v.currentTime = times[i];
    await new Promise((res) => { v.onseeked = res; setTimeout(res, 3000); });
    await fn((ctx, w, h) => ctx.drawImage(v, 0, 0, w, h), i);
  }
  v.removeAttribute('src'); v.load();
}
