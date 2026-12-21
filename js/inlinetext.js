// Typing straight into a text box on the picture (the way GIMP's text tool works).
// The box is a contenteditable element laid over the canvas with the caption's own font, size, colour and
// outline; the canvas keeps drawing everything else (the background box, the bubble) behind it.
// What is typed is kept in Director Prime's light markup (see text.js), so per-word bold, italic, underline,
// strike and colour round-trip between the two.

import { parseRich } from './text.js';

const escHtml = (t) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
/** Characters that mean something in the markup get a backslash. */
export const escapeMarkup = (t) => String(t).replace(/[\\*_~{}]/g, (c) => '\\' + c);

/** Markup → HTML for the editor. */
export function markupToHtml(src) {
  const text = String(src ?? '');
  const html = parseRich(text).map((runs) => runs.map((r) => {
    let x = escHtml(r.t);
    if (r.c) x = `<font color="${r.c}">${x}</font>`;
    if (r.s) x = `<s>${x}</s>`;
    if (r.u) x = `<u>${x}</u>`;
    if (r.i) x = `<i>${x}</i>`;
    if (r.b) x = `<b>${x}</b>`;
    return x;
  }).join('')).join('<br>');
  // a trailing line break needs a second <br> to show as an empty line
  return text.endsWith('\n') ? html + '<br>' : html;
}

function toHex(c) {
  if (!c) return null;
  c = String(c).trim().toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(c)) return '#' + [...c.slice(1)].map((v) => v + v).join('');
  if (/^#[0-9a-f]{6}$/.test(c)) return c;
  const m = /^rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)/.exec(c);
  return m ? '#' + m.slice(1, 4).map((v) => Number(v).toString(16).padStart(2, '0')).join('') : null;
}

/**
 * The editor's content → markup. base: the caption's own style ({bold, italic, color}); formatting that only
 * repeats it is left out (a bold caption has no bold words of its own).
 */
export function htmlToMarkup(root, base = {}) {
  const chars = [];
  const walk = (node, st) => {
    for (const n of node.childNodes) {
      if (n.nodeType === 3) { for (const ch of n.data.replace(/\u00a0/g, ' ').replace(/\u200b/g, '')) chars.push({ ch, ...st }); continue; }
      if (n.nodeType !== 1) continue;
      const tag = n.tagName;
      if (tag === 'BR') { chars.push({ ch: '\n' }); continue; }
      if ((tag === 'DIV' || tag === 'P') && chars.length && chars[chars.length - 1].ch !== '\n') chars.push({ ch: '\n' });
      const ns = { ...st };
      if (tag === 'B' || tag === 'STRONG') ns.b = true;
      if (tag === 'I' || tag === 'EM') ns.i = true;
      if (tag === 'U') ns.u = true;
      if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL') ns.s = true;
      if (tag === 'FONT' && n.getAttribute('color')) ns.c = toHex(n.getAttribute('color'));
      const css = n.style;
      if (css) {
        const fw = css.fontWeight;
        if (fw) ns.b = fw === 'bold' || fw === 'bolder' || Number(fw) >= 600;
        if (css.fontStyle) ns.i = css.fontStyle === 'italic' || css.fontStyle === 'oblique';
        const td = css.textDecorationLine || css.textDecoration || '';
        if (td.includes('underline')) ns.u = true;
        if (td.includes('line-through')) ns.s = true;
        if (css.color) ns.c = toHex(css.color);
      }
      walk(n, ns);
    }
  };
  walk(root, { b: false, i: false, u: false, s: false, c: null });
  // the browser keeps a <br> (or a newline) at the very end so that an empty last line shows: that one isn't text
  let last = root.lastChild;
  while (last && last.nodeType === 1 && last.tagName !== 'BR' && last.lastChild) last = last.lastChild;
  const placeholder = last && (last.nodeName === 'BR' || (last.nodeType === 3 && last.data.endsWith('\n')));
  if (placeholder && chars.length && chars[chars.length - 1].ch === '\n') chars.pop();
  const baseC = toHex(base.color);
  const lines = [[]];
  for (const c of chars) {
    if (c.ch === '\n') { lines.push([]); continue; }
    lines[lines.length - 1].push({
      ch: c.ch, b: !!c.b && !base.bold, i: !!c.i && !base.italic, u: !!c.u, s: !!c.s, c: c.c && c.c !== baseC ? c.c : null,
    });
  }
  const MARK = { b: '**', i: '*', u: '__', s: '~~' };
  return lines.map((line) => {
    let out = '';
    const cur = { b: false, i: false, u: false, s: false, c: null };
    for (const c of line) {
      if (c.c !== cur.c) { if (cur.c) out += '}'; if (c.c) out += `{${c.c}|`; cur.c = c.c; }
      for (const k of ['b', 'i', 'u', 's']) if (c[k] !== cur[k]) { out += MARK[k]; cur[k] = c[k]; }
      out += escapeMarkup(c.ch);
    }
    for (const k of ['b', 'i', 'u', 's']) if (cur[k]) out += MARK[k];
    if (cur.c) out += '}';
    return out;
  }).join('\n');
}

/** Puts the caret at the end of el (or selects everything). */
export function caretTo(el, { selectAll = false, x = null, y = null } = {}) {
  const sel = getSelection();
  let range = null;
  if (x != null && document.caretRangeFromPoint) {
    const r = document.caretRangeFromPoint(x, y);
    if (r && el.contains(r.startContainer)) range = r;
  }
  if (!range) {
    range = document.createRange();
    range.selectNodeContents(el);
    if (!selectAll) range.collapse(false);
  }
  sel.removeAllRanges();
  sel.addRange(range);
}
