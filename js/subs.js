// Subtitles: SRT (and WebVTT) in and out.
import { uid } from './util.js';
import { plainText } from './text.js';

const stamp = (t, sep = ',') => {
  t = Math.max(0, t);
  const ms = Math.round(t * 1000), hh = Math.floor(ms / 3600000), mm = Math.floor(ms / 60000) % 60, ss = Math.floor(ms / 1000) % 60;
  const p = (v, n = 2) => String(v).padStart(n, '0');
  return `${p(hh)}:${p(mm)}:${p(ss)}${sep}${p(ms % 1000, 3)}`;
};
export function toSrt(items) {
  return [...items].sort((a, b) => a.a - b.a).map((s, i) => `${i + 1}\n${stamp(s.a)} --> ${stamp(s.b)}\n${plainText(s.text)}\n`).join('\n');
}
const parseStamp = (s) => {
  const m = /(?:(\d+):)?(\d{1,2}):(\d{1,2})[,.](\d{1,3})/.exec(s);
  if (!m) return null;
  return (Number(m[1] || 0) * 3600) + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, '0')) / 1000;
};
/** SRT or VTT → [{id, a, b, text}] */
export function parseSubs(text) {
  const out = [];
  const blocks = String(text).replace(/\r/g, '').replace(/^\uFEFF/, '').split(/\n{2,}/);
  for (const b of blocks) {
    const lines = b.split('\n').filter((l) => l.trim() !== '');
    const k = lines.findIndex((l) => l.includes('-->'));
    if (k < 0) continue;
    const [l, r] = lines[k].split('-->');
    const a = parseStamp(l), e = parseStamp(r);
    if (a == null || e == null) continue;
    const body = lines.slice(k + 1).join('\n').replace(/<\/?b>/g, '**').replace(/<\/?i>/g, '*').replace(/<[^>]+>/g, '');
    out.push({ id: uid('sb'), a, b: Math.max(e, a + 0.1), text: body });
  }
  return out.sort((x, y) => x.a - y.a);
}
export { stamp };
