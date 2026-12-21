// GIF encoder (Web Worker). Frames come in as RGBA; the worker builds the palette, dithers, and writes the GIF.
//  • palette: one for the whole GIF from pixels of every frame (default), or a fresh one per frame
//  • dither: error diffusion (Floyd–Steinberg, serpentine), ordered 8×8 Bayer, or none
//  • size: pixels that did not change since they were last drawn become transparent, so later frames only
//    carry what moved (this is what keeps captioned GIFs small)
//  • lossy (0–100): the LZW coder may swap a pixel for a near colour when that continues a run it already
//    knows (the idea behind gifsicle's --lossy), and "unchanged" gets a wider margin. Smaller files, a bit of grain.
//  • estimate: frames come in short runs; instead of a file the worker answers with the bytes each frame took.
// Palette: gifenc's quantize (PnnQuant, Matt DesLauriers, MIT). File layout and LZW: written here.

import { quantize } from '../vendor/gifenc.esm.js';

let W = 0, H = 0, opts = {}, frames = [];

self.onmessage = (e) => {
  const m = e.data;
  try {
    if (m.type === 'start') { W = m.w; H = m.h; opts = m.opts || {}; frames = []; }
    else if (m.type === 'frame') frames.push({ data: new Uint8ClampedArray(m.data), delay: m.delay, run: m.run ?? 0 });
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


// ------------------------------------------------------------------ byte output

class Out {
  constructor(n = 1 << 16) { this.b = new Uint8Array(n); this.n = 0; }
  grow(k) { if (this.n + k <= this.b.length) return; let m = this.b.length * 2; while (m < this.n + k) m *= 2; const nb = new Uint8Array(m); nb.set(this.b.subarray(0, this.n)); this.b = nb; }
  byte(v) { this.grow(1); this.b[this.n++] = v; }
  u16(v) { this.grow(2); this.b[this.n++] = v & 255; this.b[this.n++] = (v >> 8) & 255; }
  str(s) { for (let i = 0; i < s.length; i++) this.byte(s.charCodeAt(i)); }
  pal(p) { this.grow(768); for (let i = 0; i < 256; i++) { const c = p[i] || [0, 0, 0]; this.b[this.n++] = c[0]; this.b[this.n++] = c[1]; this.b[this.n++] = c[2]; } }
  bytes() { return this.b.slice(0, this.n); }
}

// ------------------------------------------------------------------ LZW (8-bit), optionally lossy

const TRIE = new Int16Array(4096 * 256).fill(-1);
const USED = new Int32Array(4096);
/**
 * Writes the LZW image data of idx. near[c] (lossy) lists palette entries close to colour c, nearest first:
 * when the exact pixel would end the current string, a near one that continues it is taken instead.
 */
function lzw(out, idx, near) {
  out.byte(8);
  const CLEAR = 256, EOI = 257;
  let size = 9, maxcode = 511, next = 258, clearing = false, used = 0;
  let acc = 0, bits = 0;
  const block = new Uint8Array(255); let bl = 0;
  const put = (v) => { block[bl++] = v; if (bl === 255) { out.byte(255); out.grow(255); out.b.set(block, out.n); out.n += 255; bl = 0; } };
  const emit = (code) => {
    acc |= code << bits; bits += size;
    while (bits >= 8) { put(acc & 255); acc >>>= 8; bits -= 8; }
    if (clearing) { size = 9; maxcode = 511; clearing = false; }
    else if (next > maxcode) { size++; maxcode = size === 12 ? 4096 : (1 << size) - 1; }
  };
  const reset = () => { for (let i = 0; i < used; i++) TRIE[USED[i]] = -1; used = 0; next = 258; };
  emit(CLEAR);
  const n = idx.length;
  let prefix = idx[0];
  for (let p = 1; p < n; p++) {
    const c = idx[p], slot = (prefix << 8) | c;
    let v = TRIE[slot];
    if (v >= 0) { prefix = v; continue; }
    if (near) {
      const list = near[c];
      if (list) {
        const base = prefix << 8;
        for (let k = 0; k < list.length; k++) { v = TRIE[base | list[k]]; if (v >= 0) break; }
        if (v >= 0) { prefix = v; continue; }
      }
    }
    emit(prefix);
    if (next < 4096) { TRIE[slot] = next++; USED[used++] = slot; }
    else { reset(); clearing = true; emit(CLEAR); }
    prefix = c;
  }
  emit(prefix);
  emit(EOI);
  if (bits > 0) put(acc & 255);
  if (bl) { out.byte(bl); for (let i = 0; i < bl; i++) out.byte(block[i]); }
  out.byte(0);
  reset();
}

/** For each palette entry: the others within maxDist (weighted RGB), nearest first (at most 24). */
function nearLists(pal, maxDist) {
  if (!(maxDist > 0)) return null;
  const lim = maxDist * maxDist * 9, lists = new Array(256).fill(null);
  for (let a = 0; a < 255; a++) {
    const pa = pal[a], cand = [];
    for (let b = 0; b < 255; b++) {
      if (b === a) continue;
      const pb = pal[b], dr = pa[0] - pb[0], dg = pa[1] - pb[1], db = pa[2] - pb[2];
      const d = dr * dr * 2 + dg * dg * 4 + db * db * 3;
      if (d <= lim) cand.push([d, b]);
    }
    if (cand.length) lists[a] = Uint8Array.from(cand.sort((x, y) => x[0] - y[0]).slice(0, 24).map((c) => c[1]));
  }
  return lists;
}

// ------------------------------------------------------------------ the file

function finish() {
  const dither = opts.dither || 'fs';
  const perFrame = dither === 'perframe';
  const mode = perFrame ? 'fs' : dither;
  const lossy = Math.max(0, Math.min(100, opts.lossy || 0));
  const estimate = !!opts.estimate;
  const out = new Out(Math.max(1 << 16, W * H));
  let pal = perFrame ? null : buildPalette(frames, opts.colors);
  let near = pal ? nearestFactory(pal) : null;
  let nearL = pal ? nearLists(pal, lossy * 0.45) : null;
  // header, screen, global palette, loop
  out.str('GIF89a'); out.u16(W); out.u16(H);
  out.byte(pal ? 0xf7 : 0x70); out.byte(0); out.byte(0);
  if (pal) out.pal(pal);
  const loop = opts.loop ?? 0;
  if (loop >= 0) { out.byte(0x21); out.byte(0xff); out.byte(11); out.str('NETSCAPE2.0'); out.byte(3); out.byte(1); out.u16(loop); out.byte(0); }
  const headerBytes = out.n;
  const lastSrc = new Uint8ClampedArray(W * H * 3); // source colour where each pixel was last drawn
  const idx = new Uint8Array(W * H);
  const errA = new Float32Array((W + 2) * 3), errB = new Float32Array((W + 2) * 3);
  const thr = (opts.diffThreshold ?? 5) + lossy * 0.2; // per channel: below this, a pixel counts as unchanged
  const strength = opts.ditherStrength ?? 0.8;
  const sizes = [];
  // GIF delays are in 1/100 s: round the running total, so 12 fps alternates 8 and 9 and stays in sync
  let cum = 0, cumCs = 0;
  for (let fi = 0; fi < frames.length; fi++) {
    const d = frames[fi].data;
    cum += frames[fi].delay;
    const cs = Math.max(2, Math.round(cum / 10) - cumCs); cumCs += cs;
    if (perFrame) { pal = buildPalette([frames[fi]], opts.colors); near = nearestFactory(pal); nearL = nearLists(pal, lossy * 0.45); }
    const first = fi === 0 || (estimate && frames[fi].run !== frames[fi - 1].run);
    const start = out.n;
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
    // graphic control: keep what is under (dispose 1), index 255 is see-through after the first frame
    out.byte(0x21); out.byte(0xf9); out.byte(4); out.byte((1 << 2) | (first ? 0 : 1)); out.u16(cs); out.byte(TRANSPARENT); out.byte(0);
    out.byte(0x2c); out.u16(0); out.u16(0); out.u16(W); out.u16(H);
    if (perFrame) { out.byte(0x87); out.pal(pal); } else out.byte(0);
    lzw(out, idx, nearL);
    sizes.push({ bytes: out.n - start, first });
    frames[fi].data = null; // free memory as we go
    if (fi % 3 === 0) self.postMessage({ type: 'progress', value: (fi + 1) / frames.length });
  }
  out.byte(0x3b);
  frames = [];
  if (estimate) { self.postMessage({ type: 'estimate', header: headerBytes + 1, sizes }); return; }
  const bytes = out.bytes();
  self.postMessage({ type: 'done', bytes }, [bytes.buffer]);
}
