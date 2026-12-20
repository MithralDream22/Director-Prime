// Themes ported from TrueScribe (MithralDream22/TrueScribe, ui/Theme.kt):
// soft multi-hue gradients with a light scatter of stars, plus true-black OLED variants.

import { state, setSettings, events } from './state.js';

const c = (argb) => {
  const n = BigInt(argb);
  const a = Number((n >> 24n) & 255n) / 255, r = Number((n >> 16n) & 255n), g = Number((n >> 8n) & 255n), b = Number(n & 255n);
  return a >= 0.999 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${a.toFixed(3)})`;
};
const W = 'rgb(255,255,255)', B = 'rgb(0,0,0)';

export const THEMES = [
  // default: NovelAI-inspired deep navy with pale gold accents
  { id: 'novelai', name: 'NovelAI Night', mode: 'dark', gradient: [0xFF13152C, 0xFF13152C, 0xFF171A36], bar: 0xFF191B31, sheet: 0xFF191B31, field: 0xFF22253F, line: 0xFF2E3152, text: 0xFFFFFFFF, muted: 0xFFA9ABC4, accent: 0xFFF5F3C2, soft: 0xFF33375E, onSoft: 0xFFFFFFFF, page: 0xFF13152C, stars: [0xFFF5F3C2, W], starDim: 0.35,
    // NovelAI's own blue theme: cards in the panel colour with a visible edge, dark prompt boxes, orange text selection
    card: 0xFF191B31, input: 0xFF0E0F21, select: 0xFFAC4F31, onSelect: 0xFFFFFFFF, solidSheet: true },
  // light
  { id: 'peach', name: 'Peach Dawn', mode: 'light', gradient: [0xFFFDE7DA, 0xFFF9DCE8, 0xFFE6E0F8], bar: 0xFFFFFAF7, sheet: 0xFFFFFBF9, field: 0x73F2D6DE, line: 0x2450323C, text: 0xFF2B2230, muted: 0xFF6B5A63, accent: 0xFFB8475E, soft: 0xFFF6D0D9, onSoft: 0xFF4F1626, page: 0xFFF3ECEE, stars: [W, 0xFFF3BE96] },
  { id: 'mint', name: 'Mint Breeze', mode: 'light', gradient: [0xFFDCF4EA, 0xFFE0EEF9, 0xFFECE6F8], bar: 0xFFF9FFFC, sheet: 0xFFFAFFFD, field: 0x66BEE4D6, line: 0x241E463C, text: 0xFF1F2E2B, muted: 0xFF51645F, accent: 0xFF2A7565, soft: 0xFFC9EBDF, onSoft: 0xFF0C362D, page: 0xFFE9F1EE, stars: [W, 0xFFAEE0CF] },
  { id: 'lilac', name: 'Lilac Cloud', mode: 'light', gradient: [0xFFECE3FB, 0xFFF7E2F0, 0xFFFFF0DA], bar: 0xFFFDFAFF, sheet: 0xFFFDFBFF, field: 0x6BD6CAF5, line: 0x2432285A, text: 0xFF2A2540, muted: 0xFF5F5976, accent: 0xFF6550B0, soft: 0xFFDFD6F9, onSoft: 0xFF271A60, page: 0xFFEEEAF5, stars: [W, 0xFFF3D29B] },
  // dark
  { id: 'midnight', name: 'Midnight Lilac', mode: 'dark', gradient: [0xFF1B2A5E, 0xFF43307F, 0xFF7E3A80], bar: 0xFF5D51A3, sheet: 0xFF3A3074, field: 0x21FFFFFF, line: 0x3DFFFFFF, text: 0xFFF7F4FF, muted: 0xFFDCD4F6, accent: 0xFFFFB8E4, soft: 0xFFA94E94, onSoft: 0xFFFFFFFF, page: 0xFF33304A, stars: [W, 0xFFFFC9EC] },
  { id: 'deepsea', name: 'Deep Sea', mode: 'dark', gradient: [0xFF0D2D5C, 0xFF126E8C, 0xFF1F9478], bar: 0xFF227494, sheet: 0xFF104668, field: 0x21FFFFFF, line: 0x3DFFFFFF, text: 0xFFF0FCFD, muted: 0xFFC4EBEF, accent: 0xFFA6F5DF, soft: 0xFF4CC6B4, onSoft: 0xFF04302B, page: 0xFF233C4B, stars: [W, 0xFFBFFFF0] },
  { id: 'plum', name: 'Plum Dusk', mode: 'dark', gradient: [0xFF3C1E52, 0xFF7D2C60, 0xFFB35A4C], bar: 0xFF87406B, sheet: 0xFF56244C, field: 0x21FFFFFF, line: 0x3DFFFFFF, text: 0xFFFFF4F6, muted: 0xFFF6D3DD, accent: 0xFFFFD6A8, soft: 0xFFF0A07E, onSoft: 0xFF3D1408, page: 0xFF3E2F3B, stars: [W, 0xFFFFDDBE] },
  // OLED
  { id: 'oled-lilac', name: 'Black Lilac', mode: 'oled', gradient: [], bar: 0xFF000000, sheet: 0xFF000000, field: 0x14FFFFFF, line: 0x24FFFFFF, text: 0xFFEDEDED, muted: 0xFFA3A0AD, accent: 0xFFC3B1FF, soft: 0xFF231C3D, onSoft: 0xFFE6DEFF, page: 0xFF0A0A0C, stars: [0xFF9C88E8, W], starDim: 0.55 },
  { id: 'oled-lagoon', name: 'Black Lagoon', mode: 'oled', gradient: [], bar: 0xFF000000, sheet: 0xFF000000, field: 0x14FFFFFF, line: 0x24FFFFFF, text: 0xFFEDEDED, muted: 0xFF9FAAAB, accent: 0xFF6FE3E6, soft: 0xFF0F2D30, onSoft: 0xFFD2F8F9, page: 0xFF0A0A0C, stars: [0xFF4FC3C7, W], starDim: 0.55 },
  { id: 'oled-ember', name: 'Black Ember', mode: 'oled', gradient: [], bar: 0xFF000000, sheet: 0xFF000000, field: 0x14FFFFFF, line: 0x24FFFFFF, text: 0xFFEDEDED, muted: 0xFFADA49F, accent: 0xFFFFB08A, soft: 0xFF331C12, onSoft: 0xFFFFE4D6, page: 0xFF0A0A0C, stars: [0xFFE88E62, W], starDim: 0.55 },
].map((t) => ({
  ...t,
  gradient: t.gradient.map(c),
  ...Object.fromEntries(['bar', 'sheet', 'field', 'line', 'text', 'muted', 'accent', 'soft', 'onSoft', 'page'].map((k) => [k, c(t[k])])),
  // optional extras (other themes fall back to field / soft)
  ...Object.fromEntries(['card', 'input', 'select', 'onSelect'].filter((k) => t[k] != null).map((k) => [k, c(t[k])])),
  stars: t.stars.map((s) => (typeof s === 'string' ? s : c(s))),
  starDim: t.starDim || 1,
  dark: t.mode !== 'light',
}));

export const byId = (id) => THEMES.find((t) => t.id === id) || THEMES[0];

function luminance(rgb) {
  const m = rgb.match(/\d+(\.\d+)?/g).map(Number);
  const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(m[0]) + 0.7152 * f(m[1]) + 0.0722 * f(m[2]);
}

const mq = matchMedia('(prefers-color-scheme: dark)');
export function activeTheme() {
  const s = state.settings;
  return byId(s.followSystem ? (mq.matches ? s.darkId : s.lightId) : s.fixedId);
}

/** Picking a theme also makes it the day or night half of the system pairing (as in TrueScribe). */
export function pickTheme(t) {
  const patch = { fixedId: t.id };
  if (t.mode === 'light') patch.lightId = t.id; else patch.darkId = t.id;
  setSettings(patch);
  applyTheme();
}

export function applyTheme() {
  const t = activeTheme();
  const r = document.documentElement.style;
  const solid = (col) => col.replace(/rgba\((\d+),(\d+),(\d+),[^)]+\)/, 'rgb($1,$2,$3)');
  r.setProperty('--bar', t.bar);
  r.setProperty('--sheet', t.sheet);
  r.setProperty('--sheet-a', t.mode === 'oled' ? 'rgba(0,0,0,0.92)' : t.solidSheet ? solid(t.sheet) : solid(t.sheet).replace('rgb', 'rgba').replace(')', ',0.9)'));
  r.setProperty('--card', t.card || t.field);
  r.setProperty('--section', t.card || 'color-mix(in srgb, var(--sheet) 55%, transparent)');
  r.setProperty('--input', t.input || t.field);
  r.setProperty('--select', t.select || t.soft);
  r.setProperty('--on-select', t.onSelect || t.onSoft);
  r.setProperty('--field', t.field);
  r.setProperty('--line', t.line);
  r.setProperty('--text', t.text);
  r.setProperty('--muted', t.muted);
  r.setProperty('--accent', t.accent);
  r.setProperty('--on-accent', luminance(t.accent) > 0.45 ? '#1B1B1F' : '#FFFFFF');
  r.setProperty('--soft', t.soft);
  r.setProperty('--on-soft', t.onSoft);
  r.setProperty('--page', t.page);
  r.setProperty('--danger', t.dark ? '#ff8f8f' : '#c62828');
  document.documentElement.dataset.mode = t.mode;
  document.documentElement.classList.toggle('dark', t.dark);
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', t.dark ? solid(t.bar) : solid(t.bar));
  drawBackdrop(document.getElementById('backdrop'), t);
  events.emit('theme', t);
}

// ------------------------------------------------------------------ gradient + stars backdrop

function rng(seed) {
  let s = 0;
  for (const ch of seed) s = (s * 31 + ch.charCodeAt(0)) | 0;
  return () => { s = (s * 1664525 + 1013904223) | 0; return ((s >>> 0) % 100000) / 100000; };
}

export function drawBackdrop(cv, t, mini = false) {
  if (!cv) return;
  const dpr = Math.min(2, devicePixelRatio || 1);
  const w = cv.clientWidth || innerWidth, h = cv.clientHeight || innerHeight;
  cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
  const x = cv.getContext('2d');
  x.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (!t.gradient.length) { x.fillStyle = '#000'; x.fillRect(0, 0, w, h); }
  else {
    const g = x.createLinearGradient(0, 0, w * 0.45, h);
    t.gradient.forEach((col, i) => g.addColorStop(i / (t.gradient.length - 1), col));
    x.fillStyle = g; x.fillRect(0, 0, w, h);
  }
  const r = rng(t.id);
  const count = mini ? 9 : Math.round(40 * Math.max(1, (w * h) / (1400 * 900)));
  for (let i = 0; i < count; i++) {
    const sparkle = r() < 0.3;
    const size = sparkle ? (mini ? 5 + r() * 5 : 7 + r() * 9) : (mini ? 1.5 + r() * 2 : 2 + r() * 3);
    const cx = r() * 0.97 * w, cy = r() * 0.97 * h, rad = size / 2;
    const alpha = (0.28 + r() * 0.4) * t.starDim;
    x.globalAlpha = alpha;
    x.fillStyle = t.stars[i % t.stars.length];
    x.beginPath();
    if (sparkle) {
      const k = rad * 0.12;
      x.moveTo(cx, cy - rad);
      x.bezierCurveTo(cx + k, cy - k, cx + k, cy - k, cx + rad, cy);
      x.bezierCurveTo(cx + k, cy + k, cx + k, cy + k, cx, cy + rad);
      x.bezierCurveTo(cx - k, cy + k, cx - k, cy + k, cx - rad, cy);
      x.bezierCurveTo(cx - k, cy - k, cx - k, cy - k, cx, cy - rad);
    } else x.arc(cx, cy, rad, 0, Math.PI * 2);
    x.fill();
  }
  x.globalAlpha = 1;
}

mq.addEventListener?.('change', () => { if (state.settings.followSystem) applyTheme(); });
let rt = 0;
addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => drawBackdrop(document.getElementById('backdrop'), activeTheme()), 120); });
