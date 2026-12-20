// Speech bubbles. A bubble GROUP is one vector layer: every bubble, tail and connector in it is drawn as
// a single shape (all outlines first at double width, then all fills on top), so chained bubbles join
// cleanly whether they are linked by a thin trail or merged into one another.
//
// Geometry ideas (cloud bumps spread by arc length, tapered tail spines, a movable tail start point,
// bubble size with a minimum padding) come from the author's Speech Bubble plug-in for GIMP; the shape
// set comes from NAI Dreamweaver Studio.

import { uid, clamp, makeCanvas } from './util.js';
import { inset, tracePath } from './geom.js';

export const SHAPES = [['oval', '◯', 'Oval'], ['round', '▢', 'Rounded box'], ['cloud', '☁', 'Thought cloud'], ['burst', '✸', 'Shout / burst'], ['whisper', '◌', 'Whisper (dashed)'], ['rect', '▭', 'Caption box']];
export const FONTS = ['Comic Neue', 'Patrick Hand', 'Kalam', 'Bangers'];
export const MAX_BENDS = 3;

export function newBubble(x, y, style, text = '') {
  const shape = style.shape || 'oval';
  return {
    id: uid('bb'), x: Math.round(x), y: Math.round(y), text, w: null, h: null,
    shape, font: style.font, size: style.size, bold: !!style.bold, italic: !!style.italic, color: style.color, align: 'center', pad: 0.5,
    tail: { on: shape !== 'rect', x: null, y: null, w: 1, curve: 0.2, root: null },
  };
}
export function newGroup(bubble, st, place = 'above') {
  return { id: uid('bg'), place, panel: null, match: false, fill: st.fill, stroke: st.stroke, strokeW: st.strokeW, bubbles: [bubble], links: [] };
}
export const newLink = (a, b, type) => ({ a, b, type, ra: null, rb: null, pts: [] });

// ------------------------------------------------------------------ small vector helpers
const V = {
  add: (a, b) => ({ x: a.x + b.x, y: a.y + b.y }), sub: (a, b) => ({ x: a.x - b.x, y: a.y - b.y }),
  mul: (a, k) => ({ x: a.x * k, y: a.y * k }), len: (a) => Math.hypot(a.x, a.y),
  norm: (a) => { const l = Math.hypot(a.x, a.y); return l > 1e-9 ? { x: a.x / l, y: a.y / l } : { x: 0, y: 0 }; },
  perp: (a) => ({ x: -a.y, y: a.x }), lerp: (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }),
  dist: (a, b) => Math.hypot(a.x - b.x, a.y - b.y),
};
const bez = (p0, c1, c2, p3, t) => { const u = 1 - t; return { x: u * u * u * p0.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * p3.x, y: u * u * u * p0.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * p3.y }; };
const seeded = (i) => { const s = Math.sin(i * 12.9898 + 4.1414) * 43758.5453; return s - Math.floor(s); };

// ------------------------------------------------------------------ text layout

export const fontOf = (b) => `${b.italic ? 'italic ' : ''}${b.bold ? 700 : 400} ${b.size}px "${b.font}", "Comic Neue", sans-serif`;
const mctx = makeCanvas(4, 4).getContext('2d');
const layoutCache = new Map();
function layoutAt(b, wrap) {
  const key = fontOf(b) + '|' + Math.round(wrap) + '|' + b.text;
  const hit = layoutCache.get(key);
  if (hit) return hit;
  mctx.font = fontOf(b);
  const lines = [];
  for (const para of String(b.text || '').split('\n')) {
    const words = para.split(/ +/);
    let line = '';
    for (const w of words) {
      const t = line ? line + ' ' + w : w;
      if (line && mctx.measureText(t).width > wrap) { lines.push(line); line = w; } else line = t;
    }
    lines.push(line);
  }
  const lh = b.size * 1.16;
  const widths = lines.map((l) => mctx.measureText(l).width);
  const w = Math.max(b.size * 0.6, ...widths), hh = Math.max(lh, lines.length * lh);
  const L = { lines, widths, lh, w, h: hh, fs: b.size };
  if (layoutCache.size > 800) layoutCache.clear();
  layoutCache.set(key, L);
  return L;
}
function textSpan(b) {
  mctx.font = fontOf(b);
  const paras = String(b.text || '').split('\n');
  const words = paras.flatMap((p) => p.split(/ +/));
  return { longest: Math.max(b.size, ...words.map((w) => mctx.measureText(w).width)), full: Math.max(b.size, ...paras.map((p) => mctx.measureText(p).width)) };
}
export function clearLayoutCache() { layoutCache.clear(); bodyCache.clear(); }

// ------------------------------------------------------------------ bubble size: text + minimum padding

const ELLIPTIC = new Set(['oval', 'whisper', 'cloud', 'burst']);
const padOf = (b) => b.pad * b.size * (b.shape === 'rect' ? 0.6 : 1);
/** Smallest core size (w × h of the main ellipse / box) that holds this text block with the padding. */
function coreFor(b, L) {
  const P = padOf(b);
  if (ELLIPTIC.has(b.shape)) {
    // the smallest ellipse that holds every line (short first and last lines may run into the curve),
    // trying a range of proportions and keeping the one with the least area
    const n = L.lines.length, half = L.lh * 0.48;
    const rows = L.widths.map((w, i) => ({ w: w / 2, y: Math.abs((i - (n - 1) / 2) * L.lh) + half }));
    let best = null;
    for (let r = 0.7; r <= 4.01; r *= 1.06) {
      let b2 = 0;
      for (const q of rows) b2 = Math.max(b2, (q.w / r) ** 2 + q.y ** 2);
      const bb = Math.sqrt(b2), area = r * bb * bb;
      if (!best || area < best.area) best = { area, a: r * bb, b: bb };
    }
    return { w: Math.max(b.size * 1.8, 2 * (best.a + P)), h: Math.max(b.size * 1.5, 2 * (best.b + P)) };
  }
  return { w: L.w + 2 * P, h: L.h + 2 * P };
}
const wrapFor = (b, w) => Math.max(b.size, ELLIPTIC.has(b.shape) ? (w - 2 * padOf(b)) / 1.25 : w - 2 * padOf(b));

/** Text layout and core size. With b.w set the text wraps to that width; b.h can only add room. */
function fit(b) {
  if (b.w) {
    const L = layoutAt(b, wrapFor(b, b.w)), min = coreFor(b, L);
    return { L, core: { w: Math.max(b.w, min.w), h: Math.max(b.h || 0, min.h) }, min };
  }
  // automatic: try line widths and keep the one whose bubble comes closest to 1.6 : 1
  const { longest, full } = textSpan(b);
  let best = null;
  const steps = full > longest * 1.05 ? 14 : 0;
  for (let k = 0; k <= steps; k++) {
    const wrap = steps ? longest + 1 + ((full - longest) * k) / steps : full + 1;
    const L = layoutAt(b, wrap), core = coreFor(b, L);
    const score = Math.abs(Math.log(core.w / core.h / 1.6));
    if (!best || score < best.score - 1e-6) best = { score, L, core };
  }
  const core = { w: best.core.w, h: Math.max(best.core.h, b.h && !b.w ? b.h : 0) };
  return { L: best.L, core, min: best.core };
}

// ------------------------------------------------------------------ body outlines

/** Points around an ellipse, evenly spaced by arc length: [{p, a}] */
function ellipseByArc(rx, ry, n) {
  const m = 720, pts = [], cum = [0];
  for (let i = 0; i <= m; i++) { const a = -Math.PI / 2 + (2 * Math.PI * i) / m; pts.push({ x: rx * Math.cos(a), y: ry * Math.sin(a), a }); if (i) cum.push(cum[i - 1] + V.dist(pts[i - 1], pts[i])); }
  const total = cum[m], out = [];
  let j = 0;
  for (let k = 0; k < n; k++) {
    const tgt = (k / n) * total;
    while (j < m - 1 && cum[j + 1] < tgt) j++;
    const f = (tgt - cum[j]) / Math.max(cum[j + 1] - cum[j], 1e-9);
    out.push({ p: V.lerp(pts[j], pts[j + 1], f), a: pts[j].a + (pts[j + 1].a - pts[j].a) * f });
  }
  return { pts: out, total };
}
function sampleCubics(segs, per = 8) {
  const out = [];
  for (const [p0, c1, c2, p3] of segs) for (let k = 0; k < per; k++) out.push(bez(p0, c1, c2, p3, k / per));
  return out;
}

const bodyCache = new Map();
/** Shape of one bubble, relative to its centre:
 *  {core:{w,h}, min, ext:{x,y}, L, path(ctx), poly:[pts], edge(dir) -> point on the outline, sharp} */
export function body(b) {
  const key = [fontOf(b), b.text, b.shape, b.pad, b.w || 0, b.h || 0].join('|');
  const hit = bodyCache.get(key);
  if (hit) return hit;
  const { L, core, min } = fit(b);
  const rx = core.w / 2, ry = core.h / 2;
  let path, poly, sharp = false;
  if (b.shape === 'round' || b.shape === 'rect') {
    const r = b.shape === 'rect' ? 2 : Math.min(ry, rx, b.size * 0.9);
    path = (x) => { x.roundRect ? x.roundRect(-rx, -ry, core.w, core.h, r) : x.rect(-rx, -ry, core.w, core.h); };
    poly = [];
    const corner = (cx, cy, a0) => { for (let k = 0; k <= 6; k++) { const a = a0 + (k / 6) * (Math.PI / 2); poly.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r }); } };
    corner(rx - r, -ry + r, -Math.PI / 2); corner(rx - r, ry - r, 0); corner(-rx + r, ry - r, Math.PI / 2); corner(-rx + r, -ry + r, Math.PI);
  } else if (b.shape === 'cloud') {
    // evenly sized bumps all the way round, each a cubic arc bulging out along the ellipse normal
    const per = Math.PI * (3 * (rx + ry) - Math.sqrt((3 * rx + ry) * (rx + 3 * ry)));
    const bump = Math.max(b.size * 1.25, Math.min(rx, ry) * 0.42);
    const n = clamp(Math.round(per / bump), 7, 40);
    const { pts } = ellipseByArc(rx, ry, n);
    const segs = pts.map((q, i) => {
      const nx = pts[(i + 1) % n], p0 = q.p, p3 = nx.p;
      let a1 = nx.a; if (a1 < q.a) a1 += 2 * Math.PI;
      const am = (q.a + a1) / 2, nrm = V.norm({ x: Math.cos(am) / rx, y: Math.sin(am) / ry });
      const chord = V.dist(p0, p3), d = V.norm(V.sub(p3, p0)), hgt = chord * 0.55;
      return [p0, V.add(V.add(p0, V.mul(nrm, hgt)), V.mul(d, -0.12 * chord)), V.add(V.add(p3, V.mul(nrm, hgt)), V.mul(d, 0.12 * chord)), p3];
    });
    path = (x) => { x.moveTo(segs[0][0].x, segs[0][0].y); for (const s of segs) x.bezierCurveTo(s[1].x, s[1].y, s[2].x, s[2].y, s[3].x, s[3].y); x.closePath(); };
    poly = sampleCubics(segs, 8);
  } else if (b.shape === 'burst') {
    const per = Math.PI * (3 * (rx + ry) - Math.sqrt((3 * rx + ry) * (rx + 3 * ry)));
    const spikes = clamp(Math.round(per / (b.size * 1.05)), 10, 34);
    const { pts } = ellipseByArc(rx, ry, spikes * 2);
    poly = pts.map((q, i) => (i % 2 ? q.p : V.mul(q.p, 1.3 + seeded(i) * 0.14)));
    path = (x) => { poly.forEach((p, i) => (i ? x.lineTo(p.x, p.y) : x.moveTo(p.x, p.y))); x.closePath(); };
    sharp = true;
  } else {
    path = (x) => { x.moveTo(rx, 0); x.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2); };
    poly = Array.from({ length: 72 }, (_, i) => { const a = (i / 72) * Math.PI * 2; return { x: Math.cos(a) * rx, y: Math.sin(a) * ry }; });
  }
  let ex = 0, ey = 0;
  for (const p of poly) { ex = Math.max(ex, Math.abs(p.x)); ey = Math.max(ey, Math.abs(p.y)); }
  const bd = { core, min, ext: { x: ex, y: ey }, L, path, poly, sharp, edge: (dir) => rayExit(poly, dir) };
  if (bodyCache.size > 300) bodyCache.clear();
  bodyCache.set(key, bd);
  return bd;
}
/** First point where a ray from the centre in direction dir leaves the outline polygon. */
function rayExit(poly, dir) {
  const d = V.norm(dir);
  if (!d.x && !d.y) return { x: 0, y: 0 };
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], c = poly[(i + 1) % poly.length], q = V.sub(c, a);
    const den = d.x * q.y - d.y * q.x;
    if (Math.abs(den) < 1e-12) continue;
    const t = (a.x * q.y - a.y * q.x) / den, s = (a.x * d.y - a.y * d.x) / den;
    if (t > 1e-6 && s >= -1e-9 && s <= 1 + 1e-9 && t < best) best = t;
  }
  return best < Infinity ? V.mul(d, best) : { x: 0, y: 0 };
}
/** Direction stored for an anchor: the offset from the centre in units of the half core size. */
const anchorDir = (b, bd, r) => ({ x: r.x * bd.core.w / 2, y: r.y * bd.core.h / 2 });
export function anchorFromPoint(b, p) {
  const bd = body(b), dx = (p.x - b.x) / (bd.core.w / 2), dy = (p.y - b.y) / (bd.core.h / 2), n = Math.hypot(dx, dy);
  return n < 1e-6 ? null : { x: dx / n, y: dy / n };
}

// ------------------------------------------------------------------ tails (sized by the bubble)

/** Tail tip relative to the bubble centre. Until the user drags it, it grows and shrinks with the bubble. */
export function tailTip(b, bd = body(b)) {
  if (b.tail.x != null) return { x: b.tail.x, y: b.tail.y };
  const m = Math.min(bd.core.w, bd.core.h) / 2;
  return { x: bd.core.w / 2 * 0.32 * (b.tail.side || 1), y: bd.ext.y + m * 0.85 };
}
export const tailBase = (b, bd = body(b)) => Math.max(6, (Math.min(bd.core.w, bd.core.h) / 2) * 0.62 * (b.tail.w ?? 1));
/** Where the tail leaves the outline (relative to the centre). */
export function tailAnchor(b, bd = body(b)) {
  if (b.tail.root) return bd.edge(anchorDir(b, bd, b.tail.root));
  return bd.edge(tailTip(b, bd));
}
function tailSpine(b, bd) {
  const T = tailTip(b, bd), w = tailBase(b, bd), bend = b.tail.curve ?? 0.2;
  if (!b.tail.root) {
    const L = V.len(T);
    if (L < 1) return null;
    const off = V.mul(V.perp(V.norm(T)), bend * L * 0.45);
    return [{ x: 0, y: 0 }, V.add(V.lerp({ x: 0, y: 0 }, T, 1 / 3), off), V.add(V.lerp({ x: 0, y: 0 }, T, 2 / 3), V.mul(off, 0.8)), T];
  }
  const A = tailAnchor(b, bd), o = V.norm(A), L = V.dist(A, T);
  if (L < 1 || (!o.x && !o.y)) return null;
  const depth = Math.min(Math.max(w * 0.75, 6), V.len(A) * 0.6);
  const root = V.sub(A, V.mul(o, depth)), out = V.add(A, V.mul(o, Math.min(L * 0.35, 3 * w + 20)));
  const off = V.mul(V.perp(V.norm(V.sub(T, A))), bend * L * 0.45);
  return [root, out, V.add(V.lerp(out, T, 0.5), off), T];
}
function inside(poly, p) {
  let ins = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const a = poly[i], c = poly[j]; if ((a.y > p.y) !== (c.y > p.y) && p.x < ((c.x - a.x) * (p.y - a.y)) / (c.y - a.y) + a.x) ins = !ins; }
  return ins;
}
function tailPieces(b, bd) {
  if (!b.tail.on) return [];
  const T = tailTip(b, bd);
  if (inside(bd.poly, T)) return [];
  const w = tailBase(b, bd);
  if (b.shape === 'cloud') {
    // thought bubbles: little ellipses from the edge to the tip, getting smaller
    const start = tailAnchor(b, bd), total = V.dist(start, T);
    if (total < 1) return [];
    const radii = [0, 1, 2].map((i) => w * 0.5 * (1 - 0.55 * i / 2)), gap = w * 0.2;
    const used = radii.reduce((s, r) => s + 2 * r, 0) + gap * 3, k = Math.min(1, total / Math.max(used, 1e-6));
    const rr = radii.map((r) => r * k), d = V.norm(V.sub(T, start)), first = gap * k + rr[0], last = Math.max(first, total - rr[2]);
    return rr.map((r, i) => { const c = V.add(start, V.mul(d, first + (last - first) * (i / 2))); return (x) => { x.moveTo(c.x + r * 1.15, c.y); x.ellipse(c.x, c.y, r * 1.15, r * 0.9, 0, 0, Math.PI * 2); }; });
  }
  const sp = tailSpine(b, bd);
  if (!sp) return [];
  const m = 24, left = [], right = [];
  for (let k = 0; k <= m; k++) {
    const t = k / m, p = bez(...sp, t), q = bez(...sp, Math.min(1, t + 1e-3)), r = bez(...sp, Math.max(0, t - 1e-3));
    const n = V.perp(V.norm(V.sub(q, r))), half = (w / 2) * (1 - t);
    left.push(V.add(p, V.mul(n, half))); right.push(V.add(p, V.mul(n, -half)));
  }
  const pts = [...left, ...right.reverse()];
  return [(x) => { pts.forEach((p, i) => (i ? x.lineTo(p.x, p.y) : x.moveTo(p.x, p.y))); x.closePath(); }];
}

// ------------------------------------------------------------------ connectors between bubbles

/** A smooth curve through points (Catmull-Rom), sampled. */
function smoothThrough(pts, per = 14) {
  if (pts.length === 2) return Array.from({ length: per * 2 + 1 }, (_, k) => V.lerp(pts[0], pts[1], k / (per * 2)));
  const out = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
    const c1 = V.add(p1, V.mul(V.sub(p2, p0), 1 / 6)), c2 = V.sub(p2, V.mul(V.sub(p3, p1), 1 / 6));
    for (let k = 0; k < per; k++) out.push(bez(p1, c1, c2, p2, k / per));
  }
  out.push(pts[pts.length - 1]);
  return out;
}
/** Bend points are stored relative to the line A→B (u along it, v across it), so they follow the bubbles. */
export const uvToPoint = (A, B, q) => { const d = V.sub(B, A); return V.add(V.add(A, V.mul(d, q.u)), V.mul(V.perp(d), q.v)); };
export function pointToUv(A, B, p) {
  const d = V.sub(B, A), L2 = d.x * d.x + d.y * d.y || 1, r = V.sub(p, A);
  return { u: (r.x * d.x + r.y * d.y) / L2, v: (r.x * -d.y + r.y * d.x) / L2 };
}
/** Everything about one link, in page coordinates. */
export function linkGeometry(g, ln) {
  const A = g.bubbles.find((b) => b.id === ln.a), B = g.bubbles.find((b) => b.id === ln.b);
  if (!A || !B) return null;
  const bA = body(A), bB = body(B), Ac = { x: A.x, y: A.y }, Bc = { x: B.x, y: B.y };
  const bends = (ln.pts || []).map((q) => uvToPoint(Ac, Bc, q));
  const firstToward = bends[0] || Bc, lastFrom = bends[bends.length - 1] || Ac;
  const aEdge = V.add(Ac, ln.ra ? bA.edge(anchorDir(A, bA, ln.ra)) : bA.edge(V.sub(firstToward, Ac)));
  const bEdge = V.add(Bc, ln.rb ? bB.edge(anchorDir(B, bB, ln.rb)) : bB.edge(V.sub(lastFrom, Bc)));
  const mA = Math.min(bA.core.w, bA.core.h) / 2, mB = Math.min(bB.core.w, bB.core.h) / 2, m = Math.min(mA, mB);
  const gap = Math.max(0, V.dist(aEdge, bEdge));
  const waist = ln.type === 'merge' ? m * 0.62 : Math.max(m * 0.14, m * 0.24 - gap * 0.03);
  const endW = ln.type === 'merge' ? m * 0.75 : Math.min(m * 0.42, waist * 1.6);
  // the centre line starts inside each bubble (hidden by its fill) and passes the chosen edge points
  const sink = (c, e, r) => (r ? V.add(e, V.mul(V.norm(V.sub(c, e)), Math.min(endW * 1.2, V.dist(c, e) * 0.6))) : c);
  const through = [sink(Ac, aEdge, ln.ra), ...(ln.ra ? [aEdge] : []), ...bends, ...(ln.rb ? [bEdge] : []), sink(Bc, bEdge, ln.rb)];
  const line = smoothThrough(through);
  return { A, B, aEdge, bEdge, bends, line, waist, endW, m };
}
function connectorPiece(geo) {
  const { line, waist, endW } = geo, n = line.length, left = [], right = [];
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1), s = Math.abs(2 * t - 1), half = waist + (endW - waist) * s * s;
    const q = line[Math.min(n - 1, i + 1)], r = line[Math.max(0, i - 1)], nn = V.perp(V.norm(V.sub(q, r)));
    left.push(V.add(line[i], V.mul(nn, half))); right.push(V.add(line[i], V.mul(nn, -half)));
  }
  const pts = [...left, ...right.reverse()];
  return (x) => { pts.forEach((p, i) => (i ? x.lineTo(p.x, p.y) : x.moveTo(p.x, p.y))); x.closePath(); };
}
/** Where a new bend point would go: the middle of the longest stretch of the connector. */
export function bendInsertPoint(geo) {
  const stops = [geo.aEdge, ...geo.bends, geo.bEdge];
  let best = 0, bi = 0;
  for (let i = 0; i < stops.length - 1; i++) { const d = V.dist(stops[i], stops[i + 1]); if (d > best) { best = d; bi = i; } }
  return { at: bi, p: V.lerp(stops[bi], stops[bi + 1], 0.5) };
}

// ------------------------------------------------------------------ drawing

/** All pieces of a group: [{path, at:{x,y}|null, dashed, sharp}] */
function pieces(g) {
  const out = [];
  for (const ln of g.links || []) { const geo = linkGeometry(g, ln); if (geo) out.push({ path: connectorPiece(geo), at: null }); }
  for (const b of g.bubbles) {
    const bd = body(b);
    out.push({ path: bd.path, at: b, dashed: b.shape === 'whisper', sharp: bd.sharp });
    for (const p of tailPieces(b, bd)) out.push({ path: p, at: b });
  }
  return out;
}
const ensureFont = (b) => { try { if (document.fonts && !document.fonts.check(fontOf(b))) document.fonts.load(fontOf(b)).then(() => { clearLayoutCache(); fontListeners.forEach((f) => f()); }); } catch { /* ignore */ } };
const fontListeners = new Set();
export const onFontLoaded = (fn) => { fontListeners.add(fn); return () => fontListeners.delete(fn); };

export function groupBounds(g) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const take = (p) => { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); };
  for (const b of g.bubbles) {
    const bd = body(b);
    take({ x: b.x - bd.ext.x, y: b.y - bd.ext.y }); take({ x: b.x + bd.ext.x, y: b.y + bd.ext.y });
    if (b.tail.on) { const T = tailTip(b, bd); take({ x: b.x + T.x, y: b.y + T.y }); }
  }
  for (const ln of g.links || []) { const geo = linkGeometry(g, ln); if (geo) geo.line.forEach(take); }
  const m = (g.strokeW || 0) * 2 + 60;
  return { x: x0 - m, y: y0 - m, w: x1 - x0 + 2 * m, h: y1 - y0 + 2 * m };
}

/** Draw a group into ctx (page coordinates). opts.skipText: bubble id whose text is being edited. */
export function drawGroup(ctx, g, opts = {}) {
  if (!g.bubbles.length) return;
  for (const b of g.bubbles) ensureFont(b);
  const list = pieces(g);
  const run = (pc, fn) => { ctx.save(); if (pc.at) ctx.translate(pc.at.x, pc.at.y); ctx.beginPath(); pc.path(ctx); fn(pc); ctx.restore(); };
  if (g.strokeW > 0) {
    ctx.strokeStyle = g.stroke; ctx.lineWidth = g.strokeW * 2;
    for (const pc of list) run(pc, () => {
      ctx.lineJoin = pc.sharp ? 'miter' : 'round'; ctx.miterLimit = 6;
      ctx.setLineDash(pc.dashed ? [g.strokeW * 3.5, g.strokeW * 2.5] : []);
      ctx.stroke();
    });
  }
  ctx.fillStyle = g.fill;
  for (const pc of list) run(pc, () => ctx.fill());
  for (const b of g.bubbles) if (b.id !== opts.skipText) drawText(ctx, b);
}
function drawText(ctx, b) {
  const L = body(b).L;
  ctx.save();
  ctx.font = fontOf(b); ctx.fillStyle = b.color; ctx.textBaseline = 'middle';
  ctx.textAlign = b.align === 'left' ? 'left' : 'center';
  const top = b.y - L.h / 2 + L.lh / 2;
  L.lines.forEach((ln, i) => ctx.fillText(ln, b.align === 'left' ? b.x - L.w / 2 : b.x, top + i * L.lh));
  ctx.restore();
}

/** A bubble group placed under the panel stencil: clipped to its panel, optionally flush with the border. */
export function drawGroupInPanel(ctx, g, panelPts, borderW, opts = {}) {
  if (!g.match) {
    ctx.save(); tracePath(ctx, panelPts); ctx.clip(); drawGroup(ctx, g, opts); ctx.restore();
    return;
  }
  // "Edge meets the panel border": drawn after the borders. The bubble is cut at the panel's outer
  // edge and gets its own outline there, so where it reaches the frame its edge IS the frame line,
  // in the bubble's line weight, instead of the bubble sliding underneath the border.
  const sc = Math.hypot(ctx.getTransform().a, ctx.getTransform().b) || 1;
  const B = groupBounds(g);
  const G = makeCanvas(B.w * sc, B.h * sc), gx = G.getContext('2d');
  gx.scale(sc, sc); gx.translate(-B.x, -B.y);
  drawGroup(gx, g, opts);
  const S = makeCanvas(G.width, G.height), sx = S.getContext('2d');
  sx.drawImage(G, 0, 0); sx.globalCompositeOperation = 'source-in'; sx.fillStyle = g.stroke; sx.fillRect(0, 0, S.width, S.height);
  const inner = inset(panelPts, Math.max(0.5, g.strokeW));
  ctx.save(); tracePath(ctx, panelPts); ctx.clip(); ctx.drawImage(S, B.x, B.y, B.w, B.h); ctx.restore();
  ctx.save(); tracePath(ctx, inner); ctx.clip(); ctx.drawImage(G, B.x, B.y, B.w, B.h); ctx.restore();
  void borderW;
}

// ------------------------------------------------------------------ hit testing

/** Topmost bubble under p in a group, or null. */
export function hitBubble(g, p) {
  for (let i = g.bubbles.length - 1; i >= 0; i--) {
    const b = g.bubbles[i], bd = body(b);
    if (inside(bd.poly, { x: p.x - b.x, y: p.y - b.y })) return b;
  }
  return null;
}
/** A link whose connector band is under p. */
export function hitLink(g, p, tol = 0) {
  for (const ln of g.links || []) {
    const geo = linkGeometry(g, ln);
    if (!geo) continue;
    for (let i = 0; i < geo.line.length; i++) if (V.dist(geo.line[i], p) <= geo.waist + tol) return { ln, geo };
  }
  return null;
}
export function hitTailTip(g, p, r) {
  for (const b of g.bubbles) {
    if (!b.tail.on) continue;
    const T = tailTip(b);
    if (Math.hypot(p.x - b.x - T.x, p.y - b.y - T.y) <= r) return b;
  }
  return null;
}
/** Corners of the bubble's core box (what the resize handles drag). */
export function coreCorners(b) { const bd = body(b), hw = bd.core.w / 2, hh = bd.core.h / 2; return [{ x: b.x - hw, y: b.y - hh }, { x: b.x + hw, y: b.y - hh }, { x: b.x + hw, y: b.y + hh }, { x: b.x - hw, y: b.y + hh }]; }
