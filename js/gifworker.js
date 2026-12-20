// GIF encoder (Web Worker). Frames come in as RGBA; the worker builds the palette, dithers, and writes the GIF.
//  • palette: one for the whole GIF from pixels of every frame (default), or a fresh one per frame
//  • dither: error diffusion (Floyd–Steinberg, serpentine), ordered 8×8 Bayer, or none
//  • size: pixels that did not change since they were last drawn become transparent, so later frames only
//    carry what moved (this is what keeps captioned GIFs small)
// LZW and file layout: gifenc by Matt DesLauriers (MIT). Palette: gifenc's quantize (PnnQuant).

import { GIFEncoder, quantize } from '../vendor/gifenc.esm.js';

let W = 0, H = 0, opts = {}, frames = [];

self.onmessage = (e) => {
  const m = e.data;
  try {
    if (m.type === 'start') { W = m.w; H = m.h; opts = m.opts || {}; frames = []; }
    else if (m.type === 'frame') frames.push({ data: new Uint8ClampedArray(m.data), delay: m.delay });
    else if (m.type === 'finish') finish();
  } catch (err) { self.postMessage({ type: 'error', message: String(err?.message || err) }); }
};

const TRANSPARENT = 255;
function buildPalette(list, colors) {
  // sample about 600k pixels spread over the frames
  const total = list.length * W * H, step = Math.max(1, Math.floor(total / 600000));
  const n = Math.ceil(total / step), sample = new Uint8Array(n * 4);
  let o = 0, k = 0;
  for (const f of list) {
    const d = f.data;
    for (let i = (k % step) * 4; i < d.length; i += step * 4) { sample[o++] = d[i]; sample[o++] = d[i + 1]; sample[o++] = d[i + 2]; sample[o++] = 255; }
    k += W * H;
  }
  const pal = quantize(sample.subarray(0, o), Math.min(255, colors || 255));
  while (pal.length < 256) pal.push([0, 0, 0]);
  return pal.slice(0, 256);
}

function nearestFactory(pal) {
  const cache = new Int16Array(1 << 18).fill(-1), n = 255;
  return (r, g, b) => {
    r = r < 0 ? 0 : r > 255 ? 255 : r; g = g < 0 ? 0 : g > 255 ? 255 : g; b = b < 0 ? 0 : b > 255 ? 255 : b;
    const key = ((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2);
    let idx = cache[key];
    if (idx >= 0) return idx;
    let best = 1e9;
    for (let i = 0; i < n; i++) {
      const p = pal[i], dr = p[0] - r, dg = p[1] - g, db = p[2] - b;
      const d = dr * dr * 2 + dg * dg * 4 + db * db * 3;
      if (d < best) { best = d; idx = i; }
    }
    cache[key] = idx;
    return idx;
  };
}

const BAYER = (() => {
  const m = [[0, 32, 8, 40, 2, 34, 10, 42], [48, 16, 56, 24, 50, 18, 58, 26], [12, 44, 4, 36, 14, 46, 6, 38], [60, 28, 52, 20, 62, 30, 54, 22],
    [3, 35, 11, 43, 1, 33, 9, 41], [51, 19, 59, 27, 49, 17, 57, 25], [15, 47, 7, 39, 13, 45, 5, 37], [63, 31, 55, 23, 61, 29, 53, 21]];
  return m.map((row) => row.map((v) => (v / 64 - 0.5)));
})();

function finish() {
  const dither = opts.dither || 'fs';
  const perFrame = dither === 'perframe';
  const mode = perFrame ? 'fs' : dither;
  const enc = GIFEncoder();
  let pal = perFrame ? null : buildPalette(frames, opts.colors);
  let near = pal ? nearestFactory(pal) : null;
  const lastSrc = new Uint8ClampedArray(W * H * 3); // source colour where each pixel was last drawn
  const idx = new Uint8Array(W * H);
  const errA = new Float32Array((W + 2) * 3), errB = new Float32Array((W + 2) * 3);
  const thr = opts.diffThreshold ?? 5; // per channel: below this, a pixel counts as unchanged
  const strength = opts.ditherStrength ?? 0.8;
  // GIF delays are in 1/100 s: round the running total, so 12 fps alternates 8 and 9 and stays in sync
  let cum = 0, cumCs = 0;
  for (let fi = 0; fi < frames.length; fi++) {
    const d = frames[fi].data;
    cum += frames[fi].delay;
    const cs = Math.max(2, Math.round(cum / 10) - cumCs); cumCs += cs;
    if (perFrame) { pal = buildPalette([frames[fi]], opts.colors); near = nearestFactory(pal); }
    const first = fi === 0;
    let cur = errA, nxt = errB;
    cur.fill(0); nxt.fill(0);
    for (let y = 0; y < H; y++) {
      const rtl = mode === 'fs' && (y & 1) === 1;
      for (let s = 0; s < W; s++) {
        const x = rtl ? W - 1 - s : s;
        const p = y * W + x, i = p * 4, j = p * 3;
        const r0 = d[i], g0 = d[i + 1], b0 = d[i + 2];
        if (!first && Math.abs(r0 - lastSrc[j]) < thr && Math.abs(g0 - lastSrc[j + 1]) < thr && Math.abs(b0 - lastSrc[j + 2]) < thr) {
          idx[p] = TRANSPARENT; continue;
        }
        let r = r0, g = g0, b = b0;
        if (mode === 'fs') { const e = (x + 1) * 3; r += cur[e]; g += cur[e + 1]; b += cur[e + 2]; }
        else if (mode === 'bayer') { const t = BAYER[y & 7][x & 7] * 28; r += t; g += t; b += t; }
        const k = near(r | 0, g | 0, b | 0);
        idx[p] = k;
        lastSrc[j] = r0; lastSrc[j + 1] = g0; lastSrc[j + 2] = b0;
        if (mode === 'fs') {
          const c = pal[k];
          let er = (r - c[0]) * strength, eg = (g - c[1]) * strength, eb = (b - c[2]) * strength;
          // keep the error small, so flat areas stay flat (and compress)
          er = er > 48 ? 48 : er < -48 ? -48 : er; eg = eg > 48 ? 48 : eg < -48 ? -48 : eg; eb = eb > 48 ? 48 : eb < -48 ? -48 : eb;
          const dir = rtl ? -1 : 1, e0 = (x + 1 + dir) * 3, e1 = (x + 1 - dir) * 3, e2 = (x + 1) * 3;
          cur[e0] += er * 7 / 16; cur[e0 + 1] += eg * 7 / 16; cur[e0 + 2] += eb * 7 / 16;
          nxt[e1] += er * 3 / 16; nxt[e1 + 1] += eg * 3 / 16; nxt[e1 + 2] += eb * 3 / 16;
          nxt[e2] += er * 5 / 16; nxt[e2 + 1] += eg * 5 / 16; nxt[e2 + 2] += eb * 5 / 16;
          nxt[e0] += er / 16; nxt[e0 + 1] += eg / 16; nxt[e0 + 2] += eb / 16;
        }
      }
      const t = cur; cur = nxt; nxt = t; nxt.fill(0);
    }
    enc.writeFrame(idx, W, H, {
      palette: first || perFrame ? pal : undefined, delay: cs * 10, repeat: opts.loop ?? 0,
      transparent: !first, transparentIndex: TRANSPARENT, dispose: 1,
    });
    frames[fi].data = null; // free memory as we go
    if (fi % 3 === 0) self.postMessage({ type: 'progress', value: (fi + 1) / frames.length });
  }
  enc.finish();
  const out = enc.bytes();
  frames = [];
  self.postMessage({ type: 'done', bytes: out }, [out.buffer]);
}
