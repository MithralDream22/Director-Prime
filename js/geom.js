// Polygon geometry for panels.

export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
export const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y });

export function area(pts) {
  let s = 0;
  for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; s += a.x * b.y - b.x * a.y; }
  return s / 2;
}
export function centroid(pts) {
  const A = area(pts);
  if (Math.abs(A) < 1e-6) { const n = pts.length || 1; return { x: pts.reduce((s, p) => s + p.x, 0) / n, y: pts.reduce((s, p) => s + p.y, 0) / n }; }
  let cx = 0, cy = 0;
  for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length], f = a.x * b.y - b.x * a.y; cx += (a.x + b.x) * f; cy += (a.y + b.y) * f; }
  return { x: cx / (6 * A), y: cy / (6 * A) };
}
export function bounds(pts) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0, x1, y1 };
}
export function contains(pts, p) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}
/** Distance from p to segment ab, and the parameter t along it. */
export function segDist(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, L = dx * dx + dy * dy || 1e-9;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L));
  return { d: Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t)), t };
}
export function tracePath(ctx, pts) {
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  ctx.closePath();
}
export const rectPts = (x, y, w, hh) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + hh }, { x, y: y + hh }];

function lineX(p1, d1, p2, d2) {
  const den = d1.x * d2.y - d1.y * d2.x;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((p2.x - p1.x) * d2.y - (p2.y - p1.y) * d2.x) / den;
  return { x: p1.x + d1.x * t, y: p1.y + d1.y * t };
}
/** Move every edge inward by d (a number, or one number per edge: edge i runs from pts[i] to pts[i+1]). */
export function inset(pts, d) {
  const n = pts.length;
  if (n < 3) return pts.map((p) => ({ ...p }));
  const sgn = area(pts) > 0 ? 1 : -1; // screen coords: positive area = clockwise
  const lines = pts.map((a, i) => {
    const b = pts[(i + 1) % n], dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy) || 1;
    const nx = (-dy / L) * sgn, ny = (dx / L) * sgn; // inward normal
    const k = Array.isArray(d) ? d[i] : d;
    return { p: { x: a.x + nx * k, y: a.y + ny * k }, d: { x: dx, y: dy } };
  });
  return lines.map((ln, i) => {
    const prev = lines[(i - 1 + n) % n];
    return lineX(prev.p, prev.d, ln.p, ln.d) || { ...ln.p };
  });
}
/** Split a polygon with the infinite line through a and b. Returns [left, right] or null. */
export function splitPoly(pts, a, b) {
  const d = { x: b.x - a.x, y: b.y - a.y };
  const side = (p) => d.x * (p.y - a.y) - d.y * (p.x - a.x);
  const A = [], B = [];
  let crossings = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length], sp = side(p), sq = side(q);
    if (sp >= 0) A.push({ ...p }); if (sp <= 0) B.push({ ...p });
    if ((sp > 0 && sq < 0) || (sp < 0 && sq > 0)) {
      const t = sp / (sp - sq), x = { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t };
      A.push(x); B.push({ ...x }); crossings++;
    }
  }
  if (crossings < 2 || A.length < 3 || B.length < 3) return null;
  return [dedupe(A), dedupe(B)];
}
function dedupe(pts) {
  const out = [];
  for (const p of pts) if (!out.length || dist(out[out.length - 1], p) > 0.5) out.push(p);
  if (out.length > 1 && dist(out[0], out[out.length - 1]) < 0.5) out.pop();
  return out;
}
/** Split, then pull both halves back from the cut by gap/2 so a gutter opens up. */
export function splitWithGutter(pts, a, b, gap) {
  const parts = splitPoly(pts, a, b);
  if (!parts) return null;
  const onCut = (p, q) => {
    const d = { x: b.x - a.x, y: b.y - a.y }, L = Math.hypot(d.x, d.y) || 1;
    const off = (r) => Math.abs(d.x * (r.y - a.y) - d.y * (r.x - a.x)) / L;
    return off(p) < 0.75 && off(q) < 0.75;
  };
  return parts.map((poly) => inset(poly, poly.map((p, i) => (onCut(p, poly[(i + 1) % poly.length]) ? gap / 2 : 0))));
}
/** Is the polygon an axis-aligned rectangle? */
export function isRect(pts) {
  if (pts.length !== 4) return false;
  for (let i = 0; i < 4; i++) { const a = pts[i], b = pts[(i + 1) % 4]; if (Math.abs(a.x - b.x) > 0.5 && Math.abs(a.y - b.y) > 0.5) return false; }
  return true;
}
export function rotate(p, c, ang) {
  const s = Math.sin(ang), co = Math.cos(ang), x = p.x - c.x, y = p.y - c.y;
  return { x: c.x + x * co - y * s, y: c.y + x * s + y * co };
}
