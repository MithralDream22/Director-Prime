// An edit of one source file ("draft"): crop, trim, caption bands, text layers, subtitles, export settings.
// Positions and sizes are fractions, so an edit looks the same at any output size:
//  • x, y, w of layers: fractions of the frame (the cropped picture plus its bands)
//  • font sizes and band thicknesses: fractions of the shorter side of the cropped picture
//    (the way Clip Captioner sized its captions).

import { uid, clamp } from './util.js';
import { drawText, plainText, textPad } from './text.js';
import { drawGroup } from './bubbles.js';

export const ASPECTS = [['free', 'Free'], ['original', 'Original'], ['1:1', '1:1 square'], ['4:5', '4:5 portrait'], ['9:16', '9:16 story'], ['16:9', '16:9 wide'], ['4:3', '4:3'], ['3:2', '3:2']];
export const aspectValue = (a, doc) => {
  if (a === 'original') { const { rw, rh } = rotated(doc); return rw / rh; }
  const m = /^(\d+):(\d+)$/.exec(a || '');
  return m ? Number(m[1]) / Number(m[2]) : null;
};

export const BASE_STYLE = {
  font: 'Barlow', size: 0.085, bold: true, italic: false, color: '#ffffff', stroke: '#000000', strokeW: 0.09, shadow: false,
  bg: null, bgAlpha: 0.75, bgPad: 0.35, bgRound: 0.25, align: 'center', lineH: 1.12, letter: 0, opacity: 1,
};
/** Text style presets (the look of a caption). */
export const TEXT_STYLES = [
  ['meme', 'Meme', { font: 'Anton', size: 0.11, bold: false, color: '#ffffff', stroke: '#000000', strokeW: 0.1, bg: null, letter: 0.01 }],
  ['clean', 'Clean caption', { font: 'Barlow', size: 0.075, bold: true, color: '#111111', stroke: null, strokeW: 0, bg: null }],
  ['title', 'Bold title', { font: 'Anton', size: 0.1, bold: false, color: '#111111', stroke: null, strokeW: 0, bg: null, letter: 0.02 }],
  ['serif', 'Elegant serif', { font: 'Georgia', size: 0.075, bold: false, italic: true, color: '#222222', stroke: null, strokeW: 0, bg: null }],
  ['label', 'Label', { font: 'Barlow', size: 0.07, bold: true, color: '#ffffff', stroke: null, strokeW: 0, bg: '#000000', bgAlpha: 0.72 }],
  ['subtitle', 'Subtitle', { font: 'Barlow', size: 0.065, bold: true, color: '#ffffff', stroke: '#000000', strokeW: 0.07, bg: null, shadow: true }],
  ['comic', 'Comic', { font: 'Comic Neue', size: 0.07, bold: true, color: '#111111', stroke: null, strokeW: 0, bg: null }],
  ['shout', 'Shout', { font: 'Bangers', size: 0.12, bold: false, color: '#ffe14d', stroke: '#1b1b1f', strokeW: 0.1, bg: null, letter: 0.03 }],
];
/** Caption band presets (sides as fractions of the shorter side). Clip Captioner's edge styles. */
export const BAND_STYLES = [
  ['none', 'No band', { top: 0, bottom: 0, left: 0, right: 0 }, null],
  ['clean', 'Clean caption', { top: 0.3, bottom: 0, left: 0, right: 0 }, 'clean'],
  ['title', 'Top title', { top: 0.24, bottom: 0, left: 0, right: 0 }, 'title'],
  ['bottom', 'Bottom band', { top: 0, bottom: 0.26, left: 0, right: 0 }, 'clean'],
  ['polaroid', 'Polaroid', { top: 0.05, bottom: 0.3, left: 0.05, right: 0.05 }, 'serif'],
  ['frame', 'Even frame', { top: 0.07, bottom: 0.07, left: 0.07, right: 0.07 }, null],
  ['side', 'Side panel', { top: 0, bottom: 0, left: 0, right: 0.7 }, 'clean'],
  ['note', 'Left note', { top: 0, bottom: 0, left: 0.6, right: 0 }, 'serif'],
];
export const SHAPES = [['oval', '◯', 'Speech (oval)'], ['round', '▢', 'Speech (rounded)'], ['cloud', '☁', 'Thought cloud'], ['burst', '✸', 'Shout (burst)'], ['whisper', '◌', 'Whisper (dashed)'], ['rect', '▭', 'Caption box']];

/** GIF size presets (from Clip Captioner). width 0 = original size. The frame rate is set on its own, under the picture. */
export const GIF_PRESETS = [
  ['small', 'Small — 320 px', { width: 320 }],
  ['chat', 'Chat — 480 px', { width: 480 }],
  ['large', 'Large — 640 px', { width: 640 }],
  ['original', 'Original size', { width: 0 }],
];
export const FPS_CHOICES = [6, 8, 10, 12, 15, 20, 24, 25, 30, 50];
export const SPEED_CHOICES = [25, 50, 75, 100, 125, 150, 200, 300, 400];
export const GIF_DITHERS = [['fs', 'Smooth dither', 'One palette for the whole GIF with error-diffusion dither. Good default, small files.'], ['perframe', 'Palette per frame', 'A fresh palette for every frame. Best for clips whose colours change a lot; bigger files.'], ['bayer', 'Pattern dither', 'Ordered (cross-hatch) dither. Compresses well.'], ['none', 'No dither', 'Flat colours with visible banding. Smallest files for cartoons and screen recordings.']];

export function newDoc(src) {
  const d = {
    v: 1, src: { w: src.w, h: src.h, kind: src.kind, duration: src.duration || 0, fps: src.fps || 0 },
    rot: 0, flipH: false, crop: null, aspect: 'free',
    trim: { a: 0, b: src.duration || 0 }, speed: 1,
    band: { top: 0, bottom: 0, left: 0, right: 0, color: '#ffffff', style: 'none' },
    layers: [],
    subs: { items: [], x: 0.5, y: 0.94, w: 0.9, style: styleFrom('subtitle') },
    out: {
      gif: { preset: 'chat', width: 480, fps: 12, dither: 'fs', colors: 256, loop: 0, encoder: 'builtin', lossy: 0, lossyLevel: 40 },
      video: { format: 'mp4', width: 0, audio: true, quality: 'high', srt: false },
      image: { format: 'png', quality: 0.92, width: 0 },
      kind: src.kind === 'image' ? 'image' : 'gif',
    },
  };
  if (src.kind === 'gif') d.out.gif.keepTiming = true;
  return d;
}
/** Fill in anything missing (older drafts). */
export function normDoc(d, src) {
  const n = newDoc(src);
  const out = { ...n, ...d };
  out.src = { ...n.src, ...d.src, w: src.w, h: src.h, kind: src.kind, duration: src.duration || d.src?.duration || 0 };
  out.band = { ...n.band, ...d.band };
  out.subs = { ...n.subs, ...d.subs, style: { ...n.subs.style, ...d.subs?.style } };
  out.out = { ...n.out, ...d.out, gif: { ...n.out.gif, ...d.out?.gif }, video: { ...n.out.video, ...d.out?.video }, image: { ...n.out.image, ...d.out?.image } };
  out.trim = { a: clamp(d.trim?.a ?? 0, 0, out.src.duration || 0), b: clamp(d.trim?.b ?? out.src.duration, 0, out.src.duration || 0) };
  if (out.trim.b <= out.trim.a) out.trim = { a: 0, b: out.src.duration };
  out.speed = clamp(Number(d.speed) || 1, 0.1, 10);
  out.layers = (d.layers || []).map((L) => ({ ...newLayer('text'), ...L, style: { ...BASE_STYLE, ...L.style } }));
  return out;
}

export function styleFrom(id, extra = {}) { const p = TEXT_STYLES.find((s) => s[0] === id); return { ...BASE_STYLE, ...(p ? p[2] : {}), ...extra }; }
export function newLayer(kind = 'text', patch = {}) {
  return {
    id: uid('ly'), kind, text: kind === 'bubble' ? 'Hello!' : 'Your caption', x: 0.5, y: 0.5, w: kind === 'bubble' ? null : 0.86, h: null, rot: 0,
    a: null, b: null, dock: null, shape: 'oval', tail: { x: 0.62, y: 0.78, on: true },
    style: kind === 'bubble' ? { ...BASE_STYLE, font: 'Comic Neue', size: 0.06, color: '#111111', stroke: '#111111', strokeW: 0.05, bg: '#ffffff' } : styleFrom('meme'),
    ...patch,
  };
}
export const newSub = (a, b, text = '') => ({ id: uid('sb'), a, b, text });

// ------------------------------------------------------------------ geometry

/** The source after rotation (display size). */
export function rotated(doc) { const s = doc.src, q = (doc.rot / 90) % 2 !== 0; return { rw: q ? s.h : s.w, rh: q ? s.w : s.h }; }
export function cropOf(doc) { const { rw, rh } = rotated(doc); const c = doc.crop; return c ? { x: clamp(c.x, 0, rw - 1), y: clamp(c.y, 0, rh - 1), w: clamp(c.w, 1, rw - c.x), h: clamp(c.h, 1, rh - c.y) } : { x: 0, y: 0, w: rw, h: rh }; }
/** Frame layout at scale 1 (crop pixels): {W, H, pic:{x,y,w,h}, band:{top,bottom,left,right}, short} */
export function frameOf(doc) {
  const c = cropOf(doc), short = Math.min(c.w, c.h), b = doc.band;
  const top = Math.round(b.top * short), bottom = Math.round(b.bottom * short), left = Math.round(b.left * short), right = Math.round(b.right * short);
  return { W: c.w + left + right, H: c.h + top + bottom, pic: { x: left, y: top, w: c.w, h: c.h }, band: { top, bottom, left, right }, short, crop: c };
}
/** Output size for a wanted width (0 = natural), rounded to even numbers (video encoders need that). */
export function outSize(doc, width, maxSide = 0, even = false) {
  const F = frameOf(doc);
  let k = width ? Math.min(1, width / F.W) : 1; // never enlarge: it only makes files bigger
  if (maxSide) k = Math.min(k, maxSide / Math.max(F.W * k, F.H * k) * k);
  let w = Math.max(2, Math.round(F.W * k)), h = Math.max(2, Math.round(F.H * k));
  if (even) { w -= w % 2; h -= h % 2; }
  return { w, h, k: w / F.W };
}
export const clipLength = (doc) => Math.max(0, (doc.trim.b || 0) - (doc.trim.a || 0));
/** How long the exported clip plays, after the speed change. */
export const outLength = (doc) => clipLength(doc) / (doc.speed || 1);
export const isTimed = (doc) => doc.src.kind !== 'image';

/** Where a docked layer sits: the middle of its band, as wide as the band. */
export function dockBox(doc, L, F = frameOf(doc)) {
  const b = F.band, pad = F.short * 0.06;
  switch (L.dock) {
    case 'top': return b.top ? { x: F.W / 2, y: b.top / 2, w: F.W - pad * 2, h: b.top - pad } : null;
    case 'bottom': return b.bottom ? { x: F.W / 2, y: F.H - b.bottom / 2, w: F.W - pad * 2, h: b.bottom - pad } : null;
    case 'left': return b.left ? { x: b.left / 2, y: F.H / 2, w: b.left - pad * 2, h: F.H - pad * 2 } : null;
    case 'right': return b.right ? { x: F.W - b.right / 2, y: F.H / 2, w: b.right - pad * 2, h: F.H - pad * 2 } : null;
    default: return null;
  }
}

/** Style with pixel sizes for this frame. */
export function resolveStyle(S, F, scaleText = 1) { return { ...S, px: Math.max(4, S.size * F.short * scaleText) }; }

/** Layer placement in frame pixels: {x, y, maxW, S} (docked layers are centred in their band and shrunk to fit). */
export function placeLayer(doc, L, F = frameOf(doc)) {
  const box = L.dock ? dockBox(doc, L, F) : null;
  if (box) {
    let S = resolveStyle(L.style, F);
    for (let k = 0; k < 12; k++) {
      const m = drawText(null, L.text, S, 0, 0, box.w, 0, { measureOnly: true });
      if (m.h <= box.h || S.px < 6) break;
      S = { ...S, px: S.px * 0.92 };
    }
    return { x: box.x, y: box.y, maxW: box.w, S, docked: true };
  }
  // free text: L.w × L.h is the box (fractions of the frame); no L.w = the box follows the text; no L.h = auto height
  const S = resolveStyle(L.style, F);
  if (L.w) { S.boxW = L.w * F.W; S.boxH = L.h ? L.h * F.H : 0; }
  return { x: L.x * F.W, y: L.y * F.H, maxW: null, S };
}
/** A caption in a band becomes a free text box of the same look, where it was. */
export function undock(doc, L, F = frameOf(doc)) {
  const P = placeLayer(doc, L, F);
  L.x = P.x / F.W; L.y = P.y / F.H; L.style.size = P.S.px / F.short;
  L.w = (P.maxW + 2 * textPad(P.S)) / F.W; L.h = null; L.dock = null;
}
export const activeAt = (L, t) => (L.a == null || t >= L.a - 1e-6) && (L.b == null || t < L.b - 1e-6);

// ------------------------------------------------------------------ rendering

/**
 * Draws one output frame at scale 1 frame pixels (scale the context first for other sizes).
 * picture(ctx, w, h) draws the whole source, upright, at w × h (an image, a video frame…).
 * t: clip time (0 = trim start). opts.skip: layer id not to draw; opts.ghost: layer id drawn without its letters; opts.noText.
 */
export function renderFrame(ctx, doc, picture, t = 0, opts = {}) {
  const F = frameOf(doc);
  ctx.save();
  if (F.W !== F.pic.w || F.H !== F.pic.h) { ctx.fillStyle = doc.band.color; ctx.fillRect(0, 0, F.W, F.H); }
  drawPicture(ctx, doc, picture, F);
  if (!opts.noText) drawOverlays(ctx, doc, t, F, opts);
  ctx.restore();
  return F;
}
export function drawPicture(ctx, doc, picture, F = frameOf(doc)) {
  const { rw, rh } = rotated(doc), c = F.crop, s = doc.src;
  ctx.save();
  ctx.beginPath(); ctx.rect(F.pic.x, F.pic.y, F.pic.w, F.pic.h); ctx.clip();
  ctx.translate(F.pic.x - c.x, F.pic.y - c.y);
  if (doc.flipH) { ctx.translate(rw, 0); ctx.scale(-1, 1); }
  const r = ((doc.rot % 360) + 360) % 360;
  if (r === 90) { ctx.translate(rw, 0); ctx.rotate(Math.PI / 2); }
  else if (r === 180) { ctx.translate(rw, rh); ctx.rotate(Math.PI); }
  else if (r === 270) { ctx.translate(0, rh); ctx.rotate(-Math.PI / 2); }
  picture(ctx, s.w, s.h);
  ctx.restore();
}
export function drawOverlays(ctx, doc, t, F = frameOf(doc), opts = {}) {
  for (const L of doc.layers) {
    if (L.hidden || L.id === opts.skip || !activeAt(L, t)) continue;
    const ghost = L.id === opts.ghost; // being typed into on the picture: everything but the letters
    if (L.kind === 'bubble') drawGroup(ctx, bubbleGroup(L, F), ghost ? { skipText: L.id } : {});
    else { const P = placeLayer(doc, L, F); drawText(ctx, L.text, ghost ? { ...P.S, ghost: true } : P.S, P.x, P.y, P.maxW, P.docked ? 0 : L.rot); }
  }
  const sub = activeSub(doc, t);
  if (sub && !opts.noSubs) {
    const S = { ...resolveStyle(doc.subs.style, F), anchor: 'bottom' };
    drawText(ctx, sub.text, S, doc.subs.x * F.W, doc.subs.y * F.H, doc.subs.w * F.W, 0);
  }
}
export function activeSub(doc, t) { return doc.subs.items.find((s) => t >= s.a - 1e-6 && t < s.b - 1e-6) || null; }

/** A speech-bubble layer as a Comix Assembly bubble group (frame pixels). */
export function bubbleGroup(L, F) {
  const S = resolveStyle(L.style, F);
  const x = L.x * F.W, y = L.y * F.H;
  const tip = L.tail?.on && L.shape !== 'rect' ? { x: L.tail.x * F.W - x, y: L.tail.y * F.H - y } : { x: null, y: null };
  const bubble = {
    // w × h: the bubble's own size (its corners set it); the text rewraps inside and it never gets too small for it
    id: L.id, x, y, text: plainText(L.text), w: L.w ? L.w * F.W : null, h: L.h ? L.h * F.H : null, shape: L.shape || 'oval',
    font: S.font, size: S.px, bold: S.bold, italic: S.italic, color: S.color, align: 'center', pad: 0.5,
    // root: where the tail leaves the outline (a direction from the centre), or null = aimed from the centre
    tail: { on: !!(L.tail?.on && L.shape !== 'rect'), x: tip.x, y: tip.y, w: 1, curve: 0.2, root: L.tail?.root || null },
  };
  return { fill: S.bg || '#ffffff', stroke: S.stroke || '#111111', strokeW: S.stroke ? Math.max(1, S.strokeW * S.px) : 0, bubbles: [bubble], links: [] };
}

// ------------------------------------------------------------------ colour swatches from the picture (for bands and text)

/** Median-cut palette of a small canvas: up to n colours as hex, most common first. */
export function paletteOf(cv, n = 6) {
  const x = cv.getContext('2d'), d = x.getImageData(0, 0, cv.width, cv.height).data, px = [];
  for (let i = 0; i < d.length; i += 4 * 3) if (d[i + 3] > 200) px.push([d[i], d[i + 1], d[i + 2]]);
  if (!px.length) return [];
  let boxes = [px];
  while (boxes.length < n) {
    let bi = -1, bestR = -1, ch = 0;
    boxes.forEach((b, i) => {
      if (b.length < 2) return;
      for (let c = 0; c < 3; c++) { let lo = 255, hi = 0; for (const p of b) { if (p[c] < lo) lo = p[c]; if (p[c] > hi) hi = p[c]; } if (hi - lo > bestR) { bestR = hi - lo; bi = i; ch = c; } }
    });
    if (bi < 0 || bestR < 12) break;
    const b = boxes[bi].sort((p, q) => p[ch] - q[ch]), mid = b.length >> 1;
    boxes.splice(bi, 1, b.slice(0, mid), b.slice(mid));
  }
  const hex = (v) => '#' + v.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('');
  return boxes.sort((a, b) => b.length - a.length).map((b) => hex([0, 1, 2].map((c) => b.reduce((s, p) => s + p[c], 0) / b.length)));
}
export function contrastText(hex) {
  const m = /^#?(..)(..)(..)/.exec(hex || '#ffffff'); if (!m) return '#111111';
  const [r, g, b] = m.slice(1).map((h) => parseInt(h, 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.55 ? '#111111' : '#ffffff';
}
