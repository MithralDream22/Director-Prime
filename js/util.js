// Small DOM and misc helpers.

/** h('div.cls#id', {attrs, on:{click}}, ...children) */
export function h(tag, attrs, ...kids) {
  const m = tag.match(/^([a-z0-9-]+)?((?:[.#][\w-]+)*)$/i);
  const el = document.createElement(m?.[1] || 'div');
  for (const part of (m?.[2] || '').match(/[.#][\w-]+/g) || []) {
    if (part[0] === '.') el.classList.add(part.slice(1)); else el.id = part.slice(1);
  }
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) { kids.unshift(attrs); attrs = null; }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'on') for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k in el && k !== 'list' && typeof v !== 'string') el[k] = v;
    else if (k === 'value' || k === 'checked' || k === 'selected') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  const add = (k) => {
    if (k == null || k === false) return;
    if (Array.isArray(k)) k.forEach(add);
    else el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  };
  kids.forEach(add);
  return el;
}

export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const uid = (p = '') => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
export const clone = (o) => (typeof structuredClone === 'function' ? structuredClone(o) : JSON.parse(JSON.stringify(o)));
export function debounce(fn, ms) { let t = 0; const d = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; d.flush = (...a) => { clearTimeout(t); fn(...a); }; d.cancel = () => clearTimeout(t); return d; }
export const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } };
export const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* full */ } };
export function makeCanvas(w, hh) { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(hh)); return c; }

let toastEl = null, toastT = 0;
export function toast(msg, ms = 2600) {
  if (!toastEl) { toastEl = h('div.toast'); document.body.append(toastEl); }
  toastEl.textContent = msg; toastEl.classList.add('on');
  clearTimeout(toastT); toastT = setTimeout(() => toastEl.classList.remove('on'), ms);
}

/** Modal dialog. buttons: [{label, primary, danger, value}] -> resolves the clicked value (null on Esc). */
export function modal(title, body, buttons = [{ label: 'OK', primary: true, value: true }], { wide = false } = {}) {
  return new Promise((resolve) => {
    const close = (v) => { back.remove(); removeEventListener('keydown', key, true); resolve(v); };
    const key = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(null); }
      else if (e.key === 'Enter' && !(e.target instanceof HTMLTextAreaElement)) { const p = buttons.find((b) => b.primary); if (p) { e.preventDefault(); e.stopPropagation(); close(typeof p.value === 'function' ? p.value() : p.value); } }
    };
    const back = h('div.modal-back', { on: { pointerdown: (e) => { if (e.target === back) close(null); } } },
      h('div.modal' + (wide ? '.wide' : ''), h('div.modal-title', title), h('div.modal-body', body),
        h('div.modal-btns', buttons.map((b) => h('button.btn' + (b.primary ? '.primary' : '') + (b.danger ? '.danger' : ''), { on: { click: () => close(typeof b.value === 'function' ? b.value() : b.value) } }, b.label)))));
    document.body.append(back);
    addEventListener('keydown', key, true);
    setTimeout(() => back.querySelector('input, textarea, select')?.focus(), 30);
  });
}
export async function prompt(title, value = '', label = '') {
  const inp = h('input.input', { value, type: 'text' });
  const r = await modal(title, [label ? h('div.label', label) : null, inp], [{ label: 'Cancel', value: null }, { label: 'OK', primary: true, value: () => inp.value }]);
  return r == null ? null : String(r).trim();
}
export const confirm = (title, text, label = 'Delete') => modal(title, h('p', text), [{ label: 'Cancel', value: false }, { label, primary: true, danger: true, value: true }]);

// ------------------------------------------------------------------ small widgets

export function numField(label, value, onChange, { min = -1e9, max = 1e9, step = 1, unit = '', title = '' } = {}) {
  const inp = h('input.input.num', { type: 'number', value, min, max, step, title });
  inp.addEventListener('change', () => { const v = clamp(Number(inp.value) || 0, min, max); inp.value = v; onChange(v); });
  return h('label.field', h('span.lbl', label), inp, unit ? h('span.unit', unit) : null);
}
export function slider(label, min, max, step, value, onInput, fmt = (v) => String(v)) {
  const out = h('span.val', fmt(value));
  const r = h('input', { type: 'range', min, max, step, value });
  r.addEventListener('input', () => { out.textContent = fmt(Number(r.value)); onInput(Number(r.value), false); });
  r.addEventListener('change', () => onInput(Number(r.value), true));
  return h('label.slider', h('span.lbl', label), r, out);
}
export function switchEl(label, on, onChange, title = '') {
  const inp = h('input', { type: 'checkbox', checked: !!on });
  inp.addEventListener('change', () => onChange(inp.checked));
  return h('label.switch', { title }, inp, h('span.track'), h('span', label));
}
export function seg(options, value, onPick, { title = '' } = {}) {
  const el = h('div.seg', { title });
  for (const o of options) {
    const [id, lbl, tip] = Array.isArray(o) ? o : [o, o];
    el.append(h('button' + (id === value ? '.on' : ''), { title: tip || '', on: { click: () => { el.querySelectorAll('button').forEach((b) => b.classList.remove('on')); el.querySelector(`[data-id="${CSS.escape(String(id))}"]`)?.classList.add('on'); onPick(id); } }, dataset: { id: String(id) } }, lbl));
  }
  return el;
}
export function colorField(label, value, onInput) {
  const inp = h('input', { type: 'color', value });
  inp.addEventListener('input', () => onInput(inp.value, false));
  inp.addEventListener('change', () => onInput(inp.value, true));
  return h('label.color-field', { title: label }, inp, h('span.lbl', label));
}
export function select(options, value, onPick, title = '') {
  const s = h('select.input', { title }, options.map((o) => { const [id, lbl] = Array.isArray(o) ? o : [o, o]; return h('option', { value: id, selected: id === value }, lbl); }));
  s.addEventListener('change', () => onPick(s.value));
  return s;
}

export function blobToImage(blob) {
  if (typeof createImageBitmap === 'function') return createImageBitmap(blob);
  return new Promise((res, rej) => { const u = URL.createObjectURL(blob); const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = u; });
}
export function canvasBlob(cv, type = 'image/png', q = 0.92) { return new Promise((res) => cv.toBlob(res, type, q)); }
export const fmtDate = (t) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
