// Rich caption text: layout and drawing on a canvas.
// Words can be formatted on their own with a light markup (the toolbar buttons write it for you):
//   **bold**   *italic*   __underline__   ~~strike~~   {#ff3366|coloured words}
// Sizes are in frame pixels; callers pass a resolved style (see resolveStyle in doc.js).

import { makeCanvas } from './util.js';

export const FONTS = [
  ['Anton', 'Anton (meme, Impact-like)'], ['Barlow', 'Barlow (clean sans)'], ['Comic Neue', 'Comic Neue'], ['Bangers', 'Bangers (shout)'],
  ['Patrick Hand', 'Patrick Hand (hand-lettered)'], ['Kalam', 'Kalam (handwriting)'], ['system-ui', 'System sans'], ['Georgia', 'Georgia (serif)'],
];

// ------------------------------------------------------------------ markup → runs

/** Paragraphs of runs: [[{t, b, i, u, s, c}]] */
export function parseRich(src) {
  const paras = [];
  for (const line of String(src ?? '').split('\n')) {
    const runs = [];
    const st = { b: false, i: false, u: false, s: false, c: null };
    const colorStack = [];
    let buf = '';
    const flush = () => { if (buf) { runs.push({ t: buf, b: st.b, i: st.i, u: st.u, s: st.s, c: st.c }); buf = ''; } };
    for (let k = 0; k < line.length; k++) {
      const two = line.slice(k, k + 2);
      if (two === '**') { flush(); st.b = !st.b; k++; continue; }
      if (two === '__') { flush(); st.u = !st.u; k++; continue; }
      if (two === '~~') { flush(); st.s = !st.s; k++; continue; }
      if (line[k] === '*') { flush(); st.i = !st.i; continue; }
      if (line[k] === '\\' && k + 1 < line.length) { buf += line[k + 1]; k++; continue; }
      if (line[k] === '{') {
        const m = /^\{(#[0-9a-f]{3,8})\|/i.exec(line.slice(k));
        if (m) { flush(); colorStack.push(st.c); st.c = m[1]; k += m[0].length - 1; continue; }
      }
      if (line[k] === '}' && colorStack.length) { flush(); st.c = colorStack.pop(); continue; }
      buf += line[k];
    }
    flush();
    paras.push(runs);
  }
  return paras;
}
export const plainText = (src) => parseRich(src).map((p) => p.map((r) => r.t).join('')).join('\n');

// ------------------------------------------------------------------ layout

const mx = makeCanvas(4, 4).getContext('2d');
const fontFor = (S, r) => `${(r.i || S.italic) ? 'italic ' : ''}${(r.b || S.bold) ? 700 : 400} ${S.px}px "${S.font}", "Barlow", sans-serif`;
function measure(S, r, text) {
  mx.font = fontFor(S, r);
  if ('letterSpacing' in mx) mx.letterSpacing = (S.letter || 0) * S.px + 'px';
  return mx.measureText(text).width;
}

/** Lines of pieces: {lines:[{pieces:[{r, text, x, w}], w}], w, h, lh} — wrapping at maxW (null = only at newlines). */
export function layoutText(src, S, maxW = null) {
  const lh = S.px * (S.lineH || 1.15);
  const lines = [];
  for (const runs of parseRich(src)) {
    // words with their run formatting; spaces kept as separate tokens
    const toks = [];
    for (const r of runs) for (const part of r.t.split(/( +)/)) if (part) toks.push({ r, text: part, space: /^ +$/.test(part) });
    let cur = { pieces: [], w: 0 };
    const push = () => {
      while (cur.pieces.length && cur.pieces[cur.pieces.length - 1].space) cur.w -= cur.pieces.pop().w;
      lines.push(cur); cur = { pieces: [], w: 0 };
    };
    for (const tk of toks) {
      const w = measure(S, tk.r, tk.text);
      if (tk.space && !cur.pieces.length) continue;
      if (maxW && !tk.space && cur.pieces.length && cur.w + w > maxW) push();
      if (maxW && !tk.space && w > maxW) {
        // a single word wider than the box: break it
        let chunk = '';
        for (const ch of tk.text) {
          const cw = measure(S, tk.r, chunk + ch);
          if (chunk && cur.w + cw > maxW) { cur.pieces.push({ r: tk.r, text: chunk, w: measure(S, tk.r, chunk) }); cur.w += measure(S, tk.r, chunk); push(); chunk = ''; }
          chunk += ch;
        }
        if (chunk) { const cw = measure(S, tk.r, chunk); cur.pieces.push({ r: tk.r, text: chunk, w: cw }); cur.w += cw; }
        continue;
      }
      cur.pieces.push({ r: tk.r, text: tk.text, w, space: tk.space });
      cur.w += w;
    }
    push();
  }
  const w = Math.max(0, ...lines.map((l) => l.w));
  return { lines, w, h: lines.length * lh, lh };
}

/** Inner margin of a text box. */
export const textPad = (S) => (S.bg ? S.px * (S.bgPad ?? 0.35) : S.px * 0.1);

/** Widest word (to know how narrow a box can get). */
export function longestWord(src, S) {
  let best = 0;
  for (const runs of parseRich(src)) for (const r of runs) for (const w of r.t.split(/ +/)) best = Math.max(best, measure(S, r, w));
  return best;
}

// ------------------------------------------------------------------ drawing

/**
 * Draws a text block centred at (x, y) (or with its bottom at y when S.anchor === 'bottom'), rotated by rot (deg).
 * Returns the box {x, y, w, h, rot} in the same coordinates (centre, size of the background box).
 */
export function drawText(ctx, src, S, x, y, maxW = null, rot = 0, { measureOnly = false } = {}) {
  const pad = textPad(S);
  // a text box of a set size (S.boxW, and S.boxH or auto height), like GIMP's: the text wraps inside it,
  // starts at its top and is cut off at its bottom
  const fixed = S.boxW > 0;
  if (fixed) maxW = Math.max(S.px * 0.5, S.boxW - pad * 2);
  const L = layoutText(src, S, maxW);
  const boxW = fixed ? S.boxW : (S.align === 'justify' && maxW ? maxW : maxW && S.boxFull ? maxW : L.w) + pad * 2;
  const boxH = fixed && S.boxH > 0 ? S.boxH : L.h + pad * 2;
  const cy = S.anchor === 'bottom' ? y - boxH / 2 : y;
  const box = { x, y: cy, w: boxW, h: boxH, rot, L, overflow: L.h + pad * 2 > boxH + 0.5 };
  if (measureOnly || !String(src ?? '').trim()) return box;
  ctx.save();
  ctx.translate(x, cy);
  if (rot) ctx.rotate((rot * Math.PI) / 180);
  if (box.overflow) { ctx.beginPath(); ctx.rect(-boxW / 2, -boxH / 2, boxW, boxH); ctx.clip(); }
  ctx.globalAlpha *= S.opacity ?? 1;
  if (S.bg) {
    ctx.save();
    ctx.globalAlpha *= S.bgAlpha ?? 1;
    ctx.fillStyle = S.bg;
    ctx.beginPath();
    const r = Math.min(S.px * (S.bgRound ?? 0.25), boxH / 2);
    if (ctx.roundRect) ctx.roundRect(-boxW / 2, -boxH / 2, boxW, boxH, r); else ctx.rect(-boxW / 2, -boxH / 2, boxW, boxH);
    ctx.fill();
    ctx.restore();
  }
  if (S.ghost) { ctx.restore(); return box; } // the letters are being typed on top (inline editor)
  const innerW = boxW - pad * 2;
  const top = -boxH / 2 + pad;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  if ('letterSpacing' in ctx) ctx.letterSpacing = (S.letter || 0) * S.px + 'px';
  const strokeW = S.stroke && S.strokeW > 0 ? S.strokeW * S.px : 0;
  // positions of every piece
  const placed = [];
  L.lines.forEach((ln, i) => {
    const ly = top + i * L.lh + L.lh / 2;
    let lx, gap = 0;
    const isLast = i === L.lines.length - 1;
    if (S.align === 'left') lx = -innerW / 2;
    else if (S.align === 'right') lx = innerW / 2 - ln.w;
    else if (S.align === 'justify' && !isLast && ln.pieces.length > 1) {
      lx = -innerW / 2;
      const spaces = ln.pieces.filter((p) => p.space).length;
      gap = spaces ? (innerW - ln.w) / spaces : 0;
    } else lx = -ln.w / 2;
    for (const p of ln.pieces) { placed.push({ p, x: lx, y: ly }); lx += p.w + (p.space ? gap : 0); }
  });
  const shadow = () => {
    if (!S.shadow) return;
    ctx.shadowColor = S.shadowColor || 'rgba(0,0,0,.65)';
    ctx.shadowBlur = S.px * 0.18; ctx.shadowOffsetX = S.px * 0.05; ctx.shadowOffsetY = S.px * 0.07;
  };
  if (strokeW) {
    ctx.save(); shadow();
    ctx.lineJoin = 'round'; ctx.miterLimit = 2; ctx.lineWidth = strokeW * 2; ctx.strokeStyle = S.stroke;
    for (const { p, x: px, y: py } of placed) if (!p.space) { ctx.font = fontFor(S, p.r); ctx.strokeText(p.text, px, py); }
    ctx.restore();
  }
  ctx.save();
  if (!strokeW) shadow();
  for (const { p, x: px, y: py } of placed) {
    if (p.space && !p.r.u && !p.r.s) continue;
    ctx.font = fontFor(S, p.r);
    ctx.fillStyle = p.r.c || S.color;
    if (!p.space) ctx.fillText(p.text, px, py);
    const th = Math.max(1, S.px * 0.07);
    if (p.r.u) ctx.fillRect(px, py + S.px * 0.42, p.w, th);
    if (p.r.s) ctx.fillRect(px, py - th / 2 + S.px * 0.02, p.w, th);
  }
  ctx.restore();
  ctx.restore();
  return box;
}

/** Wraps the selection of a textarea in markup (toggle). */
export function wrapSelection(ta, open, close = open) {
  const { selectionStart: a, selectionEnd: b, value } = ta;
  let s = a, e = b;
  if (s === e) { // whole word under the cursor
    while (s > 0 && !/\s/.test(value[s - 1])) s--;
    while (e < value.length && !/\s/.test(value[e])) e++;
  }
  const inner = value.slice(s, e);
  let out, ns, ne;
  if (value.slice(s - open.length, s) === open && value.slice(e, e + close.length) === close) {
    out = value.slice(0, s - open.length) + inner + value.slice(e + close.length); ns = s - open.length; ne = ns + inner.length;
  } else if (inner.startsWith(open) && inner.endsWith(close) && inner.length >= open.length + close.length) {
    const core = inner.slice(open.length, inner.length - close.length);
    out = value.slice(0, s) + core + value.slice(e); ns = s; ne = s + core.length;
  } else { out = value.slice(0, s) + open + inner + close + value.slice(e); ns = s + open.length; ne = ns + inner.length; }
  ta.value = out;
  ta.setSelectionRange(ns, ne);
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  ta.focus();
}
