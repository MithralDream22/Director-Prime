// The editor: one source at a time. Three modes along the top — Crop, Caption, Subtitles — over one stage.
//  Crop:      drag the frame or its handles; aspect presets, rotate, flip.
//  Caption:   caption bands on any side, text anywhere (drag, stretch, turn), speech bubbles, timing.
//  Subtitles: timed lines along the timeline, SRT import/export, one style for all.

import { h, clamp, debounce, toast, seg, select, slider, switchEl, colorField, numField, modal, confirm, clone, makeCanvas } from './util.js';
import {
  ASPECTS, aspectValue, TEXT_STYLES, BAND_STYLES, SHAPES, newDoc, normDoc, newLayer, newSub, styleFrom, rotated, cropOf, frameOf,
  renderFrame, drawPicture, placeLayer, undock, activeAt, bubbleGroup, activeSub, resolveStyle, paletteOf, contrastText, clipLength, isTimed, dockBox,
} from './doc.js';
import { drawText, FONTS, plainText, textPad } from './text.js';
import { markupToHtml, htmlToMarkup, caretTo } from './inlinetext.js';
import { body as bubbleBody, tailTip, tailAnchor, anchorFromPoint, fontOf as bubbleFont } from './bubbles.js';
import { openSource } from './media.js';
import { lib } from './library.js';
import { timeline, fmtTime } from './timeline.js';
import { exportDialog } from './export.js';
import { parseSubs, toSrt } from './subs.js';
import { isNative, pickFiles, shareFile } from './platform.js';
import { state } from './state.js';

const D = window.desktop || null;

export async function editorView(item, { onExit }) {
  const root = h('div.editor');
  const loading = h('div.empty', 'Opening ' + item.name + '…');
  root.append(loading);
  let src;
  try { src = await openSource(item); }
  catch (e) { loading.textContent = String(e?.message || e); return { el: root, E: null, destroy() {} }; }
  loading.remove();

  const saved = lib.draft(item.id);
  const meta = { w: src.w, h: src.h, kind: src.kind, duration: src.duration, fps: src.fps };
  const E = {
    item, src, doc: saved ? normDoc(saved, meta) : newDoc(meta),
    mode: 'caption', sel: null, t: 0, playing: false, gifFpsPreview: false,
    view: { k: 1, ox: 0, oy: 0, fitted: true }, undo: [], redo: [],
  };
  if (!saved) {
    if (src.kind === 'image') E.doc.out.kind = 'image';
    // carry over the last frame rate and lossy setting, so every new clip exports the same way
    const st = state.settings;
    if (st.lastGifFps) E.doc.out.gif.fps = st.lastGifFps;
    if (st.gifLossy) { E.doc.out.gif.lossy = st.gifLossy; E.doc.out.gif.lossyLevel = st.gifLossy; }
    E.mode = 'caption';
  }

  // ------------------------------------------------------------------ layout
  const toolcol = h('div.toolcol');
  const stageEl = h('div.stage');
  const cv = h('canvas'); stageEl.append(cv);
  const hint = h('div.hint.hidden'); stageEl.append(hint);
  const zoomEl = h('div.zoom');
  stageEl.append(zoomEl);
  const floatBar = h('div.float-bar.hidden'); stageEl.append(floatBar);
  const side = h('div.side'), sideTabs = h('div.side-tabs'), sideBody = h('div.side-body');
  side.append(sideTabs, sideBody);
  const center = h('div.ed-center', stageEl);
  const TL = isTimed(E.doc) ? timeline(E) : null;
  if (TL) center.append(TL.el);
  root.append(toolcol, center, side);
  const compactMQ = matchMedia('(max-width: 1100px), (max-height: 560px)');
  const setCompact = () => { root.classList.toggle('compact', compactMQ.matches); if (compactMQ.matches) root.classList.add('hide-right'); };
  setCompact(); compactMQ.addEventListener?.('change', setCompact);

  // ------------------------------------------------------------------ change tracking, undo, drafts
  let lastSnap = JSON.stringify(E.doc);
  const saveDraft = debounce(() => lib.setDraft(item.id, clone(E.doc)), 500);
  const snap = debounce(() => {
    const s = JSON.stringify(E.doc);
    if (s === lastSnap) return;
    E.undo.push(lastSnap); if (E.undo.length > 100) E.undo.shift();
    E.redo = []; lastSnap = s;
    refreshTools();
  }, 350);
  E.changed = (commit = true) => { redraw(); TL?.place(); if (commit) { snap(); saveDraft(); TL?.rebuild(); } placeFloat(); };
  function undoRedo(from, to) {
    endEdit();
    snap.flush();
    if (!from.length) return;
    to.push(JSON.stringify(E.doc));
    E.doc = JSON.parse(from.pop()); lastSnap = JSON.stringify(E.doc);
    if (E.sel && !findSel()) E.sel = null;
    saveDraft(); redraw(); TL?.rebuild(); refreshSide(); refreshTools();
  }
  E.refreshSide = () => refreshSide();
  E.select = (id) => { if (E.sel === id) return; if (E.editing && E.editing.L.id !== id) endEdit(); E.sel = id; refreshSide(); TL?.rebuild(); redraw(); placeFloat(); };
  const findSel = () => {
    if (!E.sel) return null;
    if (E.sel.startsWith('sub:')) return E.doc.subs.items.find((s) => 'sub:' + s.id === E.sel) || null;
    return E.doc.layers.find((l) => l.id === E.sel) || null;
  };
  E.selLayer = () => (E.sel && !E.sel.startsWith('sub:') ? findSel() : null);

  // ------------------------------------------------------------------ playback
  let raf = 0, clock = null, lastDrawnFrame = -1;
  E.seekSource = (srcT, keepTime) => {
    if (src.kind === 'video') { src.video.currentTime = srcT; }
    if (!keepTime) E.t = srcT - E.doc.trim.a;
    redraw();
  };
  E.seek = (t) => {
    E.t = clamp(t, 0, clipLength(E.doc));
    if (src.kind === 'video') src.video.currentTime = E.doc.trim.a + E.t;
    redraw(); TL?.tick();
  };
  E.play = () => {
    if (!isTimed(E.doc) || E.playing) return;
    E.playing = true;
    if (E.t >= clipLength(E.doc) - 0.02) E.seek(0);
    if (src.kind === 'video') { src.video.playbackRate = E.doc.speed || 1; src.video.muted = false; src.video.play().catch(() => { src.video.muted = true; src.video.play().catch(() => {}); }); }
    clock = { at: performance.now(), t: E.t };
    const step = () => {
      if (!E.playing) return;
      const L = clipLength(E.doc);
      if (src.kind === 'video') {
        const ct = src.video.currentTime;
        if (ct >= E.doc.trim.b - 0.01 || ct < E.doc.trim.a - 0.05 || src.video.ended) { src.video.currentTime = E.doc.trim.a; if (src.video.paused) src.video.play().catch(() => {}); }
        E.t = clamp(src.video.currentTime - E.doc.trim.a, 0, L);
      } else {
        let t = clock.t + ((performance.now() - clock.at) / 1000) * (E.doc.speed || 1);
        if (t >= L) { clock = { at: performance.now(), t: 0 }; t = 0; }
        E.t = t;
      }
      if (E.gifFpsPreview && previewFps()) {
        const f = Math.floor((E.t / (E.doc.speed || 1)) * previewFps());
        if (f !== lastDrawnFrame) { lastDrawnFrame = f; redraw(); }
      } else redraw();
      TL?.tick();
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    TL?.tick();
  };
  E.pause = () => { if (!E.playing) return; E.playing = false; cancelAnimationFrame(raf); if (src.kind === 'video') src.video.pause(); TL?.tick(); redraw(); };
  E.togglePlay = () => (E.playing ? E.pause() : E.play());
  /** Frame rate the export will have (0: a GIF's own timing). */
  const previewFps = () => (E.doc.src.kind === 'gif' && E.doc.out.gif.keepTiming ? 0 : E.doc.out.gif.fps || 12);
  E.setSpeed = (v) => {
    E.doc.speed = clamp(v, 0.1, 10);
    if (src.kind === 'video') src.video.playbackRate = E.doc.speed;
    clock = { at: performance.now(), t: E.t };
    E.changed();
  };
  E.setTrimAt = (key) => {
    const T = E.doc.trim, st = T.a + E.t;
    if (key === 'a') { T.a = clamp(st, 0, T.b - 0.1); E.t = 0; }
    else { T.b = clamp(st, T.a + 0.1, E.doc.src.duration); E.t = clipLength(E.doc); }
    E.changed(); TL?.tick();
  };
  if (src.kind === 'video') {
    src.video.addEventListener('seeked', () => { if (!E.playing) redraw(); });
    src.video.currentTime = E.doc.trim.a;
  }

  // ------------------------------------------------------------------ view (fit, zoom, pan)
  const ctx = cv.getContext('2d');
  let dpr = 1;
  const content = () => {
    if (E.mode === 'crop') { const { rw, rh } = rotated(E.doc); return { W: rw, H: rh }; }
    const F = frameOf(E.doc); return { W: F.W, H: F.H };
  };
  function fit() {
    const r = stageEl.getBoundingClientRect(), c = content(), m = Math.min(40, r.width * 0.04, r.height * 0.06);
    const k = Math.min((r.width - 2 * m) / c.W, (r.height - 2 * m) / c.H);
    E.view = { k: Math.max(0.01, k), ox: (r.width - c.W * k) / 2, oy: (r.height - c.H * k) / 2, fitted: true };
  }
  function resize() {
    const r = stageEl.getBoundingClientRect();
    dpr = Math.min(2, devicePixelRatio || 1);
    cv.width = Math.max(1, Math.round(r.width * dpr)); cv.height = Math.max(1, Math.round(r.height * dpr));
    if (E.view.fitted) fit();
    redraw(); placeFloat();
  }
  const ro = new ResizeObserver(resize); ro.observe(stageEl);
  const toFrame = (e) => { const r = cv.getBoundingClientRect(); return { x: (e.clientX - r.left - E.view.ox) / E.view.k, y: (e.clientY - r.top - E.view.oy) / E.view.k }; };
  const toScreen = (p) => ({ x: p.x * E.view.k + E.view.ox, y: p.y * E.view.k + E.view.oy });
  function zoomAt(f, sx, sy) {
    const k = clamp(E.view.k * f, 0.02, 40);
    E.view.ox = sx - ((sx - E.view.ox) * k) / E.view.k; E.view.oy = sy - ((sy - E.view.oy) * k) / E.view.k; E.view.k = k; E.view.fitted = false;
    redraw(); placeFloat();
  }
  stageEl.addEventListener('wheel', (e) => { e.preventDefault(); const r = cv.getBoundingClientRect(); if (e.ctrlKey || !e.shiftKey) zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top); else { E.view.ox -= e.deltaY; E.view.fitted = false; redraw(); } }, { passive: false });
  stageEl.addEventListener('dblclick', (e) => { if (e.target === cv && !hitLayer(toFrame(e))) { fit(); redraw(); placeFloat(); } });

  // ------------------------------------------------------------------ drawing
  function redraw() {
    const F = frameOf(E.doc), V = E.view;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.setTransform(dpr * V.k, 0, 0, dpr * V.k, dpr * V.ox, dpr * V.oy);
    let t = E.t;
    if (E.playing && E.gifFpsPreview && previewFps()) { const fps = previewFps(), sp = E.doc.speed || 1; t = (Math.floor((t / sp) * fps) * sp) / fps; }
    const pic = src.picture(E.doc.trim.a + t);
    ctx.imageSmoothingQuality = 'high';
    if (E.mode === 'crop') return drawCropMode(pic);
    ctx.save(); ctx.shadowColor = 'rgba(0,0,0,.45)'; ctx.shadowBlur = 24 / V.k; ctx.fillStyle = '#000'; ctx.fillRect(0, 0, F.W, F.H); ctx.restore();
    renderFrame(ctx, E.doc, pic, t, { ghost: E.editing?.L.id });
    // overlays
    const lw = 1 / V.k;
    if (E.mode === 'caption') {
      for (const L of E.doc.layers) {
        if (L.hidden) continue;
        const sel = L.id === E.sel, on = activeAt(L, t);
        if (!sel && on) continue;
        const B = layerBox(L, F);
        if (!B) continue;
        ctx.save(); ctx.translate(B.x, B.y); ctx.rotate((B.rot || 0) * Math.PI / 180);
        ctx.strokeStyle = sel ? accent() : 'rgba(255,255,255,.35)'; ctx.lineWidth = 1.5 * lw; ctx.setLineDash(on ? [] : [6 * lw, 4 * lw]);
        ctx.strokeRect(-B.w / 2, -B.h / 2, B.w, B.h);
        if (B.overflow && !E.editing) { // text cut off at the bottom of the box (as in GIMP): a red edge shows it
          ctx.setLineDash([]); ctx.strokeStyle = '#ff4d5e'; ctx.lineWidth = 3 * lw;
          ctx.beginPath(); ctx.moveTo(-B.w / 2, B.h / 2); ctx.lineTo(B.w / 2, B.h / 2); ctx.stroke();
        }
        ctx.restore();
        if (sel) drawHandles(L, B, F);
      }
    }
    if (E.mode === 'subs' || E.sel?.startsWith('sub:')) {
      const S = { ...resolveStyle(E.doc.subs.style, F), anchor: 'bottom' };
      const sub = activeSub(E.doc, t);
      const B = drawText(null, sub?.text || 'Subtitle', S, E.doc.subs.x * F.W, E.doc.subs.y * F.H, E.doc.subs.w * F.W, 0, { measureOnly: true });
      ctx.save(); ctx.strokeStyle = accent(); ctx.lineWidth = 1.2 * lw; ctx.setLineDash([5 * lw, 4 * lw]);
      ctx.strokeRect(B.x - E.doc.subs.w * F.W / 2, B.y - B.h / 2, E.doc.subs.w * F.W, B.h);
      ctx.restore();
    }
    // snapping guides while dragging
    if (E.guides?.length) {
      ctx.save(); ctx.strokeStyle = '#ff5ccf'; ctx.lineWidth = lw; ctx.setLineDash([5 * lw, 3 * lw]);
      for (const g of E.guides) { ctx.beginPath(); if (g.x != null) { ctx.moveTo(g.x, 0); ctx.lineTo(g.x, F.H); } else { ctx.moveTo(0, g.y); ctx.lineTo(F.W, g.y); } ctx.stroke(); }
      ctx.restore();
    }
    // band outlines (faint) so empty bands are visible
    if (E.mode === 'caption' && (F.band.top || F.band.bottom || F.band.left || F.band.right)) {
      ctx.save(); ctx.strokeStyle = 'rgba(127,127,127,.35)'; ctx.lineWidth = lw; ctx.setLineDash([4 * lw, 4 * lw]);
      ctx.strokeRect(F.pic.x, F.pic.y, F.pic.w, F.pic.h); ctx.restore();
    }
    zoomEl.textContent = Math.round(V.k * 100) + '%';
    if (E.editing) placeEditor();
  }
  const accent = () => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#f5f3c2';

  /** Box of a layer in frame px: {x, y, w, h, rot} (centre). */
  function layerBox(L, F = frameOf(E.doc)) {
    if (L.kind === 'bubble') {
      const g = bubbleGroup(L, F), b = g.bubbles[0], bd = bubbleBody(b);
      return { x: b.x, y: b.y, w: bd.ext.x * 2, h: bd.ext.y * 2, rot: 0, bubble: b, bd };
    }
    const P = placeLayer(E.doc, L, F);
    const m = drawText(null, L.text || ' ', P.S, P.x, P.y, P.maxW, P.docked ? 0 : L.rot, { measureOnly: true });
    return { x: m.x, y: m.y, w: Math.max(m.w, P.S.px * 0.5), h: Math.max(m.h, P.S.px), rot: P.docked ? 0 : L.rot, P, overflow: m.overflow };
  }
  const HS = () => 7 / E.view.k;
  const BOX_HANDLES = [['nw', -1, -1], ['n', 0, -1], ['ne', 1, -1], ['e', 1, 0], ['se', 1, 1], ['s', 0, 1], ['sw', -1, 1], ['w', -1, 0]];
  function handlesOf(L, B) {
    const out = [];
    const rot = (B.rot || 0) * Math.PI / 180, c = Math.cos(rot), s = Math.sin(rot);
    const at = (dx, dy) => ({ x: B.x + dx * c - dy * s, y: B.y + dx * s + dy * c });
    if (L.kind === 'bubble') {
      // as in the Speech Bubble plug-in: four corners reshape the bubble, the yellow point is where the tail
      // leaves it, the round handle is the tail's tip
      const core = B.bd.core;
      for (const [id, sx, sy] of [['nw', -1, -1], ['ne', 1, -1], ['se', 1, 1], ['sw', -1, 1]]) out.push({ id, sx, sy, bubble: true, x: B.x + (sx * core.w) / 2, y: B.y + (sy * core.h) / 2 });
      if (L.tail?.on && L.shape !== 'rect') {
        const A = tailAnchor(B.bubble, B.bd), T = tailTip(B.bubble, B.bd);
        out.push({ id: 'base', x: B.x + A.x, y: B.y + A.y }, { id: 'tail', x: B.x + T.x, y: B.y + T.y });
      }
      return out;
    }
    if (L.dock) return out;
    // the box's corners and sides set its size (the text wraps inside it); the knob turns it
    for (const [id, sx, sy] of BOX_HANDLES) out.push({ id, sx, sy, ...at((sx * B.w) / 2, (sy * B.h) / 2) });
    out.push({ id: 'rot', ...at(0, -B.h / 2 - 26 / E.view.k) });
    return out;
  }
  function drawHandles(L, B) {
    const hs = HS();
    ctx.save();
    ctx.lineWidth = 1.5 / E.view.k;
    for (const p of handlesOf(L, B)) {
      ctx.beginPath();
      if (p.id === 'rot') { ctx.moveTo(B.x, B.y); ctx.strokeStyle = 'rgba(255,255,255,.5)'; ctx.arc(p.x, p.y, hs, 0, Math.PI * 2); }
      else if (p.id === 'tail') ctx.arc(p.x, p.y, hs * 1.1, 0, Math.PI * 2);
      else if (p.id === 'base') { ctx.moveTo(p.x, p.y - hs * 1.2); ctx.lineTo(p.x + hs * 1.2, p.y); ctx.lineTo(p.x, p.y + hs * 1.2); ctx.lineTo(p.x - hs * 1.2, p.y); ctx.closePath(); }
      else ctx.rect(p.x - hs, p.y - hs, hs * 2, hs * 2);
      ctx.fillStyle = p.id === 'tail' ? accent() : p.id === 'base' ? (L.tail?.root ? '#ffd23f' : '#fff3b0') : '#fff'; ctx.strokeStyle = '#1b1b1f';
      ctx.fill(); ctx.stroke();
    }
    ctx.restore();
  }

  // crop mode: the whole (rotated) picture, the crop frame and its handles
  function drawCropMode(pic) {
    const { rw, rh } = rotated(E.doc), c = cropOf(E.doc), lw = 1 / E.view.k;
    const full = { ...E.doc, crop: null, band: { top: 0, bottom: 0, left: 0, right: 0 } };
    drawPicture(ctx, full, pic, frameOf(full));
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,.55)';
    ctx.beginPath(); ctx.rect(0, 0, rw, rh); ctx.rect(c.x, c.y, c.w, c.h); ctx.fill('evenodd');
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5 * lw; ctx.strokeRect(c.x, c.y, c.w, c.h);
    ctx.strokeStyle = 'rgba(255,255,255,.35)'; ctx.lineWidth = lw;
    for (const f of [1 / 3, 2 / 3]) { ctx.beginPath(); ctx.moveTo(c.x + c.w * f, c.y); ctx.lineTo(c.x + c.w * f, c.y + c.h); ctx.moveTo(c.x, c.y + c.h * f); ctx.lineTo(c.x + c.w, c.y + c.h * f); ctx.stroke(); }
    const hs = HS();
    ctx.fillStyle = '#fff'; ctx.strokeStyle = '#1b1b1f';
    for (const p of cropHandles(c)) { ctx.beginPath(); ctx.rect(p.x - hs, p.y - hs, hs * 2, hs * 2); ctx.fill(); ctx.stroke(); }
    ctx.restore();
    zoomEl.textContent = Math.round(E.view.k * 100) + '%';
    hint.textContent = `Crop ${Math.round(c.w)} × ${Math.round(c.h)} px`; hint.classList.remove('hidden');
  }
  const cropHandles = (c) => [
    { id: 'nw', x: c.x, y: c.y }, { id: 'n', x: c.x + c.w / 2, y: c.y }, { id: 'ne', x: c.x + c.w, y: c.y }, { id: 'e', x: c.x + c.w, y: c.y + c.h / 2 },
    { id: 'se', x: c.x + c.w, y: c.y + c.h }, { id: 's', x: c.x + c.w / 2, y: c.y + c.h }, { id: 'sw', x: c.x, y: c.y + c.h }, { id: 'w', x: c.x, y: c.y + c.h / 2 }];

  // ------------------------------------------------------------------ pointer interaction
  function hitLayer(p) {
    const F = frameOf(E.doc);
    const list = [...E.doc.layers].reverse();
    // selected first (its handles may stick out), then visible ones at this time, then hidden-at-this-time ones
    const order = [...list.filter((L) => L.id === E.sel), ...list.filter((L) => L.id !== E.sel && activeAt(L, E.t)), ...list.filter((L) => L.id !== E.sel && !activeAt(L, E.t))];
    for (const L of order) {
      if (L.hidden) continue;
      const B = layerBox(L, F);
      if (!B) continue;
      if (L.id === E.sel) for (const hd of handlesOf(L, B)) if (Math.hypot(p.x - hd.x, p.y - hd.y) <= HS() * 1.6) return { L, B, part: hd.id };
      const r = -(B.rot || 0) * Math.PI / 180, dx = p.x - B.x, dy = p.y - B.y;
      const lx = dx * Math.cos(r) - dy * Math.sin(r), ly = dx * Math.sin(r) + dy * Math.cos(r);
      if (Math.abs(lx) <= B.w / 2 && Math.abs(ly) <= B.h / 2) return { L, B, part: 'move' };
    }
    return null;
  }
  function hitSubs(p) {
    const F = frameOf(E.doc), S = { ...resolveStyle(E.doc.subs.style, F), anchor: 'bottom' };
    const sub = activeSub(E.doc, E.t);
    if (!sub && E.mode !== 'subs') return false;
    const B = drawText(null, sub?.text || 'Subtitle', S, E.doc.subs.x * F.W, E.doc.subs.y * F.H, E.doc.subs.w * F.W, 0, { measureOnly: true });
    return Math.abs(p.x - B.x) <= E.doc.subs.w * F.W / 2 && Math.abs(p.y - B.y) <= B.h / 2;
  }
  const pointers = new Map();
  let gesture = null;
  cv.addEventListener('pointerdown', (e) => {
    cv.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) { // two fingers: pan + zoom
      const [a, b] = [...pointers.values()];
      gesture = { kind: 'pinch', d: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
      return;
    }
    if (e.button === 1 || e.button === 2) { gesture = { kind: 'pan', x: e.clientX, y: e.clientY, ox: E.view.ox, oy: E.view.oy }; e.preventDefault(); return; }
    const p = toFrame(e);
    if (E.mode === 'crop') return cropDown(p);
    const hit = hitLayer(p);
    // typing in a box: a click on its handles still works, anywhere else ends the typing
    if (E.editing && !(hit && hit.L.id === E.editing.L.id && hit.part !== 'move')) endEdit();
    if (hit) {
      E.pause();
      const wasSel = E.sel === hit.L.id;
      E.select(hit.L.id);
      const L = hit.L, F = frameOf(E.doc);
      const start = { p, x: L.x, y: L.y, w: L.w, h: L.h, rot: L.rot, size: L.style.size, tail: { ...L.tail }, B: hit.B, sx: e.clientX, sy: e.clientY };
      gesture = { kind: 'layer', part: hit.part, L, start, F, wasSel, moved: false };
      return;
    }
    if (isTimed(E.doc) || E.mode === 'subs') {
      if (hitSubs(p)) { E.select(E.doc.subs.items.length ? 'sub:' + (activeSub(E.doc, E.t) || E.doc.subs.items[0]).id : null); if (E.mode !== 'subs') setMode('subs'); gesture = { kind: 'subs', p, x: E.doc.subs.x, y: E.doc.subs.y }; return; }
    }
    E.select(null);
    gesture = { kind: 'pan', x: e.clientX, y: e.clientY, ox: E.view.ox, oy: E.view.oy, tap: true };
  });
  cv.addEventListener('pointermove', (e) => {
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!gesture) { hoverCursor(e); return; }
    if (gesture.kind === 'pinch' && pointers.size >= 2) {
      const [a, b] = [...pointers.values()], d = Math.hypot(a.x - b.x, a.y - b.y), cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
      const r = cv.getBoundingClientRect();
      E.view.ox += cx - gesture.cx; E.view.oy += cy - gesture.cy; E.view.fitted = false;
      zoomAt(d / gesture.d, cx - r.left, cy - r.top);
      Object.assign(gesture, { d, cx, cy });
      return;
    }
    if (gesture.kind === 'pan') {
      if (Math.hypot(e.clientX - gesture.x, e.clientY - gesture.y) > 4) gesture.tap = false;
      if (gesture.tap) return;
      E.view.ox = gesture.ox + e.clientX - gesture.x; E.view.oy = gesture.oy + e.clientY - gesture.y; E.view.fitted = false; redraw(); placeFloat(); return;
    }
    const p = toFrame(e);
    if (gesture.kind === 'crop') return cropMove(p, e);
    if (gesture.kind === 'subs') {
      const F = frameOf(E.doc);
      E.doc.subs.y = clamp(gesture.y + (p.y - gesture.p.y) / F.H, 0.05, 1);
      E.doc.subs.x = clamp(gesture.x + (p.x - gesture.p.x) / F.W, 0.1, 0.9);
      if (Math.abs(E.doc.subs.x - 0.5) < 0.015) E.doc.subs.x = 0.5;
      E.changed(false); return;
    }
    if (gesture.kind === 'layer') layerMove(p, e);
  });
  const end = (e) => {
    pointers.delete(e.pointerId);
    if (!gesture) return;
    if (gesture.kind === 'pinch' && pointers.size) { gesture = null; return; }
    const g = gesture; gesture = null;
    if (E.guides?.length) { E.guides = []; redraw(); }
    // a click on a caption that was already selected: type in it, with the caret where it was clicked
    if (g.kind === 'layer' && g.part === 'move' && !g.moved && g.wasSel && e.type === 'pointerup') { startEdit(g.L, { x: e.clientX, y: e.clientY }); return; }
    if (g.kind === 'layer' && !g.moved) { placeFloat(); return; }
    if (g.kind === 'layer' || g.kind === 'crop' || g.kind === 'subs') { E.changed(); refreshSideValues(); }
  };
  cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
  cv.addEventListener('contextmenu', (e) => e.preventDefault());
  cv.addEventListener('dblclick', (e) => {
    const hit = hitLayer(toFrame(e));
    if (hit?.part === 'base') { hit.L.tail.root = null; E.changed(); return; } // the tail leaves from the centre again
    if (hit && hit.part === 'move') startEdit(hit.L, { x: e.clientX, y: e.clientY });
  });

  function hoverCursor(e) {
    const p = toFrame(e);
    let c = 'default';
    if (E.mode === 'crop') { const ch = cropHit(p); c = ch ? ({ n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', move: 'move' })[ch] : 'crosshair'; }
    else { const hit = hitLayer(p); if (hit) c = { move: 'move', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', size: 'nwse-resize', rot: 'grab', tail: 'crosshair', base: 'grab' }[hit.part] || 'move'; else if (hitSubs(p)) c = 'ns-resize'; }
    cv.style.cursor = c;
  }

  function layerMove(p, e) {
    const { L, start, F, part } = gesture;
    if (!gesture.moved) {
      if (Math.hypot(e.clientX - start.sx, e.clientY - start.sy) < 4) return; // still a click (a click into the box types)
      gesture.moved = true;
      if (L.dock && part === 'move') { // pulling a docked caption out of its band makes it free
        undock(E.doc, L, F);
        Object.assign(start, { x: L.x, y: L.y, w: L.w, h: L.h, size: L.style.size, B: layerBox(L, F) });
        refreshSide();
      }
    }
    const dx = p.x - start.p.x, dy = p.y - start.p.y;
    E.guides = [];
    if (part === 'move') {
      // the box's edges and centre snap to the frame's edges, a small margin inside them, the picture's edges and the centre
      let cx = start.B.x + dx, cy = start.B.y + dy;
      if (!e.altKey) {
        const ext = aabb(start.B);
        const sx = snap1(cx, ext.hw, snapLines(F, 'x')), sy = snap1(cy, ext.hh, snapLines(F, 'y'));
        if (sx) { cx += sx.d; E.guides.push({ x: sx.at }); }
        if (sy) { cy += sy.d; E.guides.push({ y: sy.at }); }
      }
      const ddx = cx - start.B.x, ddy = cy - start.B.y;
      L.x = start.x + ddx / F.W; L.y = start.y + ddy / F.H;
      // like the plug-in, the tail keeps pointing at whoever speaks while the bubble moves (Shift: it comes along)
      if (L.kind === 'bubble' && L.tail) { const k = e.shiftKey ? 1 : 0; L.tail.x = start.tail.x + (k * ddx) / F.W; L.tail.y = start.tail.y + (k * ddy) / F.H; }
    } else if (L.kind === 'bubble' && ['nw', 'ne', 'se', 'sw'].includes(part)) {
      // the opposite corner stays put; the bubble takes the size between it and the pointer, the text rewraps
      const core = start.B.bd.core, [sx, sy] = { nw: [-1, -1], ne: [1, -1], se: [1, 1], sw: [-1, 1] }[part];
      const fx = start.B.x - (sx * core.w) / 2, fy = start.B.y - (sy * core.h) / 2;
      const min = start.B.bubble.size * 1.5, w = Math.max(min, Math.abs(p.x - fx)), hh = Math.max(min, Math.abs(p.y - fy));
      const gx = p.x >= fx ? 1 : -1, gy = p.y >= fy ? 1 : -1;
      if (e.shiftKey) L.style.size = clamp(start.size * (w / core.w), 0.005, 0.8);
      L.w = w / F.W; L.h = hh / F.H;
      L.x = (fx + (gx * w) / 2) / F.W; L.y = (fy + (gy * hh) / 2) / F.H;
    } else if (part === 'base') {
      const b = bubbleGroup(L, F).bubbles[0];
      L.tail.root = anchorFromPoint(b, p);
    } else if (BOX_HANDLES.some((hd) => hd[0] === part)) {
      const [, hx, hy] = BOX_HANDLES.find((hd) => hd[0] === part);
      const r = (start.B.rot || 0) * Math.PI / 180, c = Math.cos(r), sn = Math.sin(r);
      let lx = dx * c + dy * sn, ly = -dx * sn + dy * c; // pointer movement in the box's own directions
      const S = start.B.P.S, minW = S.px * 1.2 + 2 * textPad(S), minH = S.px * (S.lineH || 1.15) + 2 * textPad(S);
      // snap the moving edges (unturned boxes)
      if (!e.altKey && !r) {
        if (hx) { const edge = start.B.x + (hx * start.B.w) / 2 + lx, sx = snap1(edge, 0, snapLines(F, 'x')); if (sx) { lx += sx.d; E.guides.push({ x: sx.at }); } }
        if (hy) { const edge = start.B.y + (hy * start.B.h) / 2 + ly, sy = snap1(edge, 0, snapLines(F, 'y')); if (sy) { ly += sy.d; E.guides.push({ y: sy.at }); } }
      }
      const w = hx ? Math.max(minW, start.B.w + hx * lx) : start.B.w, hh = hy ? Math.max(minH, start.B.h + hy * ly) : start.B.h;
      // the opposite side stays where it was
      const ox = (hx * (w - start.B.w)) / 2, oy = (hy * (hh - start.B.h)) / 2;
      const ncx = start.B.x + ox * c - oy * sn, ncy = start.B.y + ox * sn + oy * c;
      if (e.shiftKey && hx && hy) L.style.size = clamp(start.size * (w / start.B.w), 0.005, 0.8); // Shift + corner: the text grows with the box
      L.x = ncx / F.W; L.y = ncy / F.H;
      L.w = w / F.W;
      L.h = hy ? hh / F.H : start.h;
    } else if (part === 'size') {
      const d0 = Math.hypot(start.p.x - start.B.x, start.p.y - start.B.y), d1 = Math.hypot(p.x - start.B.x, p.y - start.B.y);
      const k = d1 / Math.max(1, d0);
      L.style.size = clamp(start.size * k, 0.01, 0.6);
      if (L.w) L.w = clamp(start.w * k, 0.05, 3);
    } else if (part === 'rot') {
      let a = Math.atan2(p.y - start.B.y, p.x - start.B.x) * 180 / Math.PI + 90;
      if (e.shiftKey) a = Math.round(a / 15) * 15; else for (const s of [-180, -90, 0, 90, 180]) if (Math.abs(a - s) < 4) a = s;
      L.rot = ((a + 540) % 360) - 180;
    } else if (part === 'tail') { L.tail.x = p.x / F.W; L.tail.y = p.y / F.H; }
    E.changed(false);
  }

  /** Half extents of a (turned) box, upright. */
  function aabb(B) { const r = (B.rot || 0) * Math.PI / 180, c = Math.abs(Math.cos(r)), sn = Math.abs(Math.sin(r)); return { hw: (B.w * c + B.h * sn) / 2, hh: (B.w * sn + B.h * c) / 2 }; }
  /** Lines things snap to, along x or y: frame edges, a small margin inside them, the picture's edges and margins, the centre. */
  function snapLines(F, axis) {
    const size = axis === 'x' ? F.W : F.H, m = Math.round(F.short * 0.035);
    const p0 = axis === 'x' ? F.pic.x : F.pic.y, p1 = p0 + (axis === 'x' ? F.pic.w : F.pic.h);
    return [...new Set([0, m, size / 2, size - m, size, p0, p0 + m, p1 - m, p1, (p0 + p1) / 2])];
  }
  /** Snap a centre c with half extent hw (0 for one edge): the nearest of its edges/centre to a line, or null. */
  function snap1(c, hw, lines) {
    const tol = 7 / E.view.k;
    let best = null;
    for (const at of lines) for (const off of hw ? [-hw, 0, hw] : [0]) {
      const d = at - (c + off);
      if (Math.abs(d) <= tol && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, at };
    }
    return best;
  }

  // crop dragging
  function cropHit(p) {
    const c = cropOf(E.doc);
    for (const hd of cropHandles(c)) if (Math.hypot(p.x - hd.x, p.y - hd.y) <= HS() * 1.8) return hd.id;
    if (p.x > c.x && p.x < c.x + c.w && p.y > c.y && p.y < c.y + c.h) return 'move';
    return null;
  }
  function cropDown(p) {
    const part = cropHit(p);
    const c = cropOf(E.doc);
    if (!part) { gesture = { kind: 'crop', part: 'new', p, c: { x: p.x, y: p.y, w: 1, h: 1 } }; return; }
    gesture = { kind: 'crop', part, p, c };
  }
  function cropMove(p, e) {
    const { rw, rh } = rotated(E.doc), g = gesture, c0 = g.c;
    const ar = aspectValue(E.doc.aspect, E.doc);
    let { x, y, w, h: hh } = c0;
    const dx = p.x - g.p.x, dy = p.y - g.p.y;
    if (g.part === 'move') { x = clamp(c0.x + dx, 0, rw - c0.w); y = clamp(c0.y + dy, 0, rh - c0.h); }
    else {
      const part = g.part === 'new' ? 'se' : g.part;
      let x0 = c0.x, y0 = c0.y, x1 = c0.x + c0.w, y1 = c0.y + c0.h;
      if (part.includes('w')) x0 = clamp(c0.x + dx, 0, x1 - 8); if (part.includes('e')) x1 = clamp(c0.x + c0.w + dx, x0 + 8, rw);
      if (part.includes('n')) y0 = clamp(c0.y + dy, 0, y1 - 8); if (part.includes('s')) y1 = clamp(c0.y + c0.h + dy, y0 + 8, rh);
      x = x0; y = y0; w = x1 - x0; hh = y1 - y0;
      if (ar && !e.altKey) {
        // keep the ratio, anchored at the opposite side
        if (part === 'n' || part === 's') { const nw = hh * ar; x = clamp(c0.x + c0.w / 2 - nw / 2, 0, rw - nw); w = nw; }
        else if (part === 'e' || part === 'w') { const nh = w / ar; y = clamp(c0.y + c0.h / 2 - nh / 2, 0, rh - nh); hh = nh; }
        else { if (w / hh > ar) w = hh * ar; else hh = w / ar; if (part.includes('w')) x = x1 - w; if (part.includes('n')) y = y1 - hh; }
        if (w > rw) { w = rw; hh = w / ar; } if (hh > rh) { hh = rh; w = hh * ar; }
        x = clamp(x, 0, rw - w); y = clamp(y, 0, rh - hh);
      }
    }
    E.doc.crop = { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(hh) };
    if (E.doc.crop.x === 0 && E.doc.crop.y === 0 && E.doc.crop.w === rw && E.doc.crop.h === rh) E.doc.crop = null;
    E.changed(false);
  }
  /** Fit a centred crop of the chosen ratio. */
  function applyAspect(a) {
    E.doc.aspect = a;
    const ar = aspectValue(a, E.doc), { rw, rh } = rotated(E.doc);
    if (!ar) { E.changed(); return; }
    const c = cropOf(E.doc), cx = c.x + c.w / 2, cy = c.y + c.h / 2;
    let w = rw, hh = rw / ar; if (hh > rh) { hh = rh; w = rh * ar; }
    E.doc.crop = { x: Math.round(clamp(cx - w / 2, 0, rw - w)), y: Math.round(clamp(cy - hh / 2, 0, rh - hh)), w: Math.round(w), h: Math.round(hh) };
    if (a === 'original') E.doc.crop = null;
    E.changed();
  }
  function rotate(d) {
    E.doc.rot = (((E.doc.rot + d) % 360) + 360) % 360;
    E.doc.crop = null; if (E.doc.aspect !== 'free' && E.doc.aspect !== 'original') applyAspect(E.doc.aspect);
    fit(); E.changed(); refreshSide();
  }

  // ------------------------------------------------------------------ floating bar over the selected caption (as in Comix Assembly)
  function placeFloat() {
    const L = E.selLayer();
    if (!L || E.mode !== 'caption' || gesture?.kind === 'layer') { floatBar.classList.add('hidden'); return; }
    const B = layerBox(L);
    const top = toScreen({ x: B.x, y: B.y - B.h / 2 }), bot = toScreen({ x: B.x, y: B.y + B.h / 2 });
    floatBar.classList.remove('hidden');
    const r = stageEl.getBoundingClientRect(), fw = floatBar.offsetWidth, fh = floatBar.offsetHeight;
    let y = top.y - fh - 44; if (y < 6) y = bot.y + 14;
    floatBar.style.left = clamp(top.x - fw / 2, 6, r.width - fw - 6) + 'px';
    floatBar.style.top = clamp(y, 6, r.height - fh - 6) + 'px';
  }
  function buildFloat() {
    const L = E.selLayer();
    if (!L) { floatBar.replaceChildren(); placeFloat(); return; }
    // pointerdown is held back so the words selected in the box stay selected
    const fb = (label, title, fn, on = false) => h('button.fb' + (on ? '.on' : ''), { title, on: { pointerdown: (e) => e.preventDefault(), click: (e) => { e.stopPropagation(); fn(); } } }, label);
    const editing = E.editing?.L === L;
    const items = [h('span.fb-title', L.kind === 'bubble' ? '💬' : 'T')];
    if (L.kind !== 'bubble') {
      items.push(fb(h('b', 'B'), editing ? 'Bold: the selected words, or the whole caption (Ctrl B)' : 'Bold (Ctrl B)', () => format('bold'), L.style.bold));
      items.push(fb(h('i', 'I'), editing ? 'Italic: the selected words, or the whole caption (Ctrl I)' : 'Italic (Ctrl I)', () => format('italic'), L.style.italic));
      if (editing) {
        items.push(fb(h('u', 'U'), 'Underline the selected words (Ctrl U)', () => format('underline')));
        items.push(fb(h('s', 'S'), 'Strike out the selected words', () => format('strikeThrough')));
        let saved = null;
        const ci = h('input', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(L.style.color) ? L.style.color : '#ff3366', title: 'Colour of the selected words' });
        const keep = () => { const sel = getSelection(); saved = sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null; if (E.editing) E.editing.keep = true; };
        ci.addEventListener('pointerdown', keep); ci.addEventListener('focus', () => { if (!saved) keep(); });
        ci.addEventListener('change', () => {
          if (!E.editing) return;
          E.editing.keep = false; E.editing.el.focus({ preventScroll: true });
          if (saved) { const sel = getSelection(); sel.removeAllRanges(); sel.addRange(saved); }
          format('foreColor', ci.value); saved = null;
        });
        items.push(h('label.fb.color-words', { title: 'Colour of the selected words' }, ci, 'A'));
      }
      items.push(h('span.fb-sep'));
      for (const [a, ic] of [['left', '⇤'], ['center', '≡'], ['right', '⇥']]) items.push(fb(ic, 'Align ' + a, () => { L.style.align = a; E.changed(); buildFloat(); }, L.style.align === a));
    } else for (const [id, ic, tip] of SHAPES) items.push(fb(ic, tip, () => { L.shape = id; E.changed(); buildFloat(); }, L.shape === id));
    items.push(h('span.fb-sep'));
    {
      const short = frameOf(E.doc).short;
      const num = h('input.fb-num', { type: 'number', min: 2, max: 2000, step: 1, value: Math.round(L.style.size * short), title: 'Font size (px)' });
      const setPx = (v) => { L.style.size = clamp(v, 2, 2000) / short; num.value = Math.round(L.style.size * short); E.changed(); refreshSideValues(); };
      num.addEventListener('change', () => setPx(Number(num.value) || 12));
      num.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { setPx(Number(num.value) || 12); if (E.editing) E.editing.el.focus(); } });
      items.push(fb('−', 'Smaller', () => setPx(Math.round(L.style.size * short) - Math.max(1, Math.round(L.style.size * short * 0.1)))));
      items.push(h('label.fb-size', num, h('span', 'px')));
      items.push(fb('+', 'Bigger', () => setPx(Math.round(L.style.size * short) + Math.max(1, Math.round(L.style.size * short * 0.1)))));
    }
    items.push(h('span.fb-sep'));
    if (!editing) items.push(fb('✎', 'Type in the box (click it again, or double-click)', () => focusText()));
    else items.push(fb('✓', 'Done typing (Esc)', () => endEdit()));
    items.push(fb('⧉', 'Duplicate (Ctrl D)', () => duplicate()));
    if (isTimed(E.doc)) items.push(fb('⏱', 'Show from the playhead to the end', () => { L.a = E.t; L.b = L.b != null && L.b > E.t ? L.b : null; E.changed(); refreshSide(); }));
    items.push(fb('🗑', 'Delete (Del)', () => removeSel(), false));
    floatBar.replaceChildren(...items);
    floatBar.lastChild.classList.add('danger');
    placeFloat();
  }

  // ------------------------------------------------------------------ actions
  function addText(kind = 'text', patch = {}) {
    const F = frameOf(E.doc);
    const L = newLayer(kind, patch);
    if (kind === 'bubble') { const cy = (F.pic.y + F.pic.h * 0.3) / F.H; L.x = (F.pic.x + F.pic.w / 2) / F.W; L.y = cy; L.tail = { x: L.x + 0.1, y: cy + 0.25 * F.pic.h / F.H, on: true }; }
    else {
      // into an empty band if there is one, else near the top (meme style)
      const free = ['top', 'bottom', 'left', 'right'].find((d) => F.band[d] && !E.doc.layers.some((l) => l.dock === d));
      if (free && !patch.x) { L.dock = free; L.style = styleFrom((BAND_STYLES.find((b) => b[0] === E.doc.band.style) || [])[3] || 'clean', { color: contrastText(E.doc.band.color) }); }
      else if (!patch.y) {
        // inside the picture, top first, then bottom (meme style)
        // the box sits the snapping margin away from the picture's top (or bottom) edge
        const m = Math.round(F.short * 0.035);
        L.w = (F.pic.w - 2 * m) / F.W; L.x = (F.pic.x + F.pic.w / 2) / F.W;
        const bh = layerBox(L, F).h;
        const topY = (F.pic.y + m + bh / 2) / F.H, botY = (F.pic.y + F.pic.h - m - bh / 2) / F.H;
        L.y = E.doc.layers.some((l) => !l.dock && l.y < 0.5 && (F.pic.y + F.pic.h / 2) / F.H > l.y) ? botY : topY;
      }
    }
    if (isTimed(E.doc) && E.timedNew) { L.a = E.t; L.b = Math.min(clipLength(E.doc), E.t + 2); }
    E.doc.layers.push(L);
    setMode('caption');
    E.select(L.id);
    E.changed();
    startEdit(L, { selectAll: true });
    return L;
  }
  function duplicate() {
    endEdit();
    const L = E.selLayer(); if (!L) return;
    const c = clone(L); c.id = 'ly' + Math.random().toString(36).slice(2, 9); c.dock = null;
    if (L.dock) undock(E.doc, c);
    c.x += 0.03; c.y += 0.03;
    if (c.tail) { c.tail.x += 0.03; c.tail.y += 0.03; }
    E.doc.layers.push(c); E.select(c.id); E.changed();
  }
  function removeSel() {
    if (!E.sel) return;
    endEdit();
    if (E.sel.startsWith('sub:')) E.doc.subs.items = E.doc.subs.items.filter((s) => 'sub:' + s.id !== E.sel);
    else E.doc.layers = E.doc.layers.filter((l) => l.id !== E.sel);
    E.sel = null; E.changed(); refreshSide(); buildFloat();
  }
  function addSubAtPlayhead() {
    const L = clipLength(E.doc), a = E.t;
    const next = E.doc.subs.items.filter((s) => s.a > a + 0.05).sort((x, y) => x.a - y.a)[0];
    const cur = activeSub(E.doc, a);
    if (cur && a - cur.a > 0.2) cur.b = a; // cut the running one here
    const b = Math.min(L, next ? next.a : a + 2.5, a + 2.5);
    if (b - a < 0.15) { toast('No room for a subtitle here'); return; }
    const s = newSub(a, b, '');
    E.doc.subs.items.push(s); E.doc.subs.items.sort((x, y) => x.a - y.a);
    setMode('subs'); E.select('sub:' + s.id); E.changed(); refreshSide();
    setTimeout(() => sideBody.querySelector(`[data-sub="${s.id}"] textarea`)?.focus(), 30);
  }
  function focusText(selectAll = false) { const L = E.selLayer(); if (L) startEdit(L, { selectAll }); }

  // ------------------------------------------------------------------ typing inside the box on the picture
  const baseOf = (L) => (L.kind === 'bubble' ? { bold: L.style.bold, italic: L.style.italic, color: L.style.color } : L.style);
  /** Lays the editor over its caption: same place, turn, font, size, colours (screen pixels). */
  function placeEditor() {
    const ed = E.editing; if (!ed) return;
    const { el, L } = ed, F = frameOf(E.doc), k = E.view.k, st = el.style;
    if (L.kind === 'bubble') {
      const b = bubbleGroup(L, F).bubbles[0], bd = bubbleBody(b), c = toScreen({ x: b.x, y: b.y });
      Object.assign(st, {
        left: c.x + 'px', top: c.y + 'px', transform: 'translate(-50%, -50%)', font: bubbleFont({ ...b, size: b.size * k }),
        lineHeight: b.size * 1.16 * k + 'px', width: (bd.L.w + b.size * 0.7) * k + 'px', maxWidth: 'none', height: 'auto', padding: '0', whiteSpace: 'pre-wrap',
        textAlign: 'center', color: b.color, webkitTextStroke: '', textShadow: '', letterSpacing: '', opacity: '',
      });
      return;
    }
    const P = placeLayer(E.doc, L, F), S = P.S, rot = P.docked ? 0 : L.rot || 0;
    const B = drawText(null, L.text || ' ', S, P.x, P.y, P.maxW, rot, { measureOnly: true });
    const pad = textPad(S), c = toScreen({ x: B.x, y: B.y }), px = S.px * k;
    const fixed = S.boxW > 0, wrapW = P.maxW ? P.maxW + pad * 2 : 0; // (docked captions wrap at their band)
    Object.assign(st, {
      left: c.x + 'px', top: c.y + 'px', transform: `translate(-50%, -50%) rotate(${rot}deg)`,
      font: `${S.italic ? 'italic ' : ''}${S.bold ? 700 : 400} ${px}px "${S.font}", "Barlow", sans-serif`,
      lineHeight: px * (S.lineH || 1.15) + 'px', letterSpacing: (S.letter || 0) * px + 'px', padding: pad * k + 'px',
      // a set box: exactly its size, text from the top; otherwise it hugs the text like the canvas does
      width: fixed ? S.boxW * k + 'px' : wrapW && (S.align === 'justify' || S.boxFull) ? wrapW * k + 'px' : 'max-content',
      maxWidth: fixed ? 'none' : wrapW ? wrapW * k + 'px' : 'none', height: fixed && S.boxH > 0 ? S.boxH * k + 'px' : 'auto',
      whiteSpace: fixed || wrapW ? 'pre-wrap' : 'pre', minWidth: px * 0.6 + 'px',
      textAlign: S.align === 'justify' ? 'justify' : S.align || 'center', color: S.color, opacity: S.opacity ?? 1,
      webkitTextStroke: S.stroke && S.strokeW > 0 ? `${S.strokeW * px * 2}px ${S.stroke}` : '',
      textShadow: S.shadow ? `${px * 0.05}px ${px * 0.07}px ${px * 0.18}px ${S.shadowColor || 'rgba(0,0,0,.65)'}` : '',
    });
  }
  /** Start typing in a caption on the picture. at: {x, y} client point for the caret, or {selectAll}. */
  function startEdit(L, at = {}) {
    if (!L || L.hidden) return;
    if (E.mode !== 'caption') setMode('caption');
    if (E.editing?.L === L) { E.editing.el.focus(); caretTo(E.editing.el, at); return; }
    endEdit();
    E.pause();
    if (E.sel !== L.id) E.select(L.id);
    const el = h('div.inline-edit', { contenteditable: 'true', spellcheck: 'true', role: 'textbox', 'aria-multiline': 'true', 'aria-label': 'Caption text' });
    el.innerHTML = markupToHtml(L.text);
    stageEl.append(el);
    E.editing = { L, el, keep: false };
    const sync = () => {
      // like GIMP, a box that grows with its text grows downwards: its top stays put
      const F = frameOf(E.doc), grows = L.kind !== 'bubble' && !L.dock && !L.h, h0 = grows ? layerBox(L, F).h : 0;
      L.text = htmlToMarkup(el, baseOf(L));
      if (grows) { const dh = layerBox(L, F).h - h0, r = (L.rot || 0) * Math.PI / 180; L.x += (-Math.sin(r) * dh) / 2 / F.W; L.y += (Math.cos(r) * dh) / 2 / F.H; placeEditor(); }
      redraw(); TL?.rebuild(); saveDraft(); placeFloat(); };
    el.addEventListener('input', sync);
    el.addEventListener('keydown', (e) => {
      e.stopPropagation(); // the editor's keys are its own (Space, Delete, T…)
      const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
      if (e.key === 'Escape') { e.preventDefault(); endEdit(); return; }
      if (e.key === 'Enter') { e.preventDefault(); document.execCommand('insertLineBreak'); return; }
      if (mod && (k === 'b' || k === 'i' || k === 'u')) { e.preventDefault(); format({ b: 'bold', i: 'italic', u: 'underline' }[k]); return; }
      if (mod && k === 'e') { e.preventDefault(); endEdit(); doExport(); }
    });
    el.addEventListener('paste', (e) => { e.preventDefault(); document.execCommand('insertText', false, e.clipboardData.getData('text/plain')); });
    el.addEventListener('drop', (e) => e.preventDefault());
    el.addEventListener('focusout', () => setTimeout(() => { if (E.editing?.el === el && !E.editing.keep && document.activeElement !== el && !floatBar.contains(document.activeElement)) endEdit(); }, 0));
    el.addEventListener('pointerdown', (e) => e.stopPropagation());
    placeEditor(); redraw(); buildFloat();
    el.focus({ preventScroll: true });
    caretTo(el, at);
  }
  function endEdit() {
    const ed = E.editing; if (!ed) return;
    E.editing = null;
    ed.L.text = htmlToMarkup(ed.el, baseOf(ed.L));
    ed.el.remove();
    E.changed(); refreshSide();
  }
  /** Formats the selected words while typing; with nothing selected, the whole caption. */
  function format(cmd, value) {
    const ed = E.editing, L = ed?.L || E.selLayer();
    if (!L) return;
    const sel = getSelection(), inside = ed && sel.rangeCount && !sel.isCollapsed && ed.el.contains(sel.anchorNode);
    if (inside) {
      document.execCommand('styleWithCSS', false, false);
      document.execCommand(cmd, false, value);
      L.text = htmlToMarkup(ed.el, baseOf(L)); redraw(); saveDraft();
    } else {
      if (cmd === 'bold') L.style.bold = !L.style.bold;
      else if (cmd === 'italic') L.style.italic = !L.style.italic;
      else if (cmd === 'foreColor') L.style.color = value;
      else if (cmd === 'underline' || cmd === 'strikeThrough') { toast('Select some words first'); return; }
      if (ed) { ed.el.innerHTML = markupToHtml(L.text); caretTo(ed.el); placeEditor(); }
      E.changed(); refreshSideValues();
    }
    buildFloat();
  }
  async function doExport() {
    endEdit();
    E.pause();
    snap.flush(); saveDraft.flush();
    const r = await exportDialog(src, E.doc, item, { onChange: () => saveDraft() });
    saveDraft.flush();
    if (r?.action === 'library') onExit();
  }
  E.doExport = doExport;

  // ------------------------------------------------------------------ modes and tools
  function setMode(m) {
    if (E.mode === m) return;
    endEdit();
    E.mode = m;
    if (m !== 'crop') hint.classList.add('hidden');
    fit(); refreshSide(); refreshTools(); redraw(); buildFloat();
    E.onMode?.(m);
  }
  E.setMode = setMode;
  function refreshTools() {
    const tb = (ic, title, fn, on = false, dis = false) => h('button.icon-btn' + (on ? '.on' : ''), { title, 'aria-label': title, disabled: dis, on: { click: fn } }, ic);
    const items = [
      tb('⬚', 'Crop (C)', () => setMode('crop'), E.mode === 'crop'),
      tb('T', 'Add text (T)', () => addText('text')),
      tb('💬', 'Add a speech bubble (B)', () => addText('bubble')),
      tb('▤', 'Caption bands', () => { setMode('caption'); E.select(null); refreshSide(); sideBody.querySelector('.band-section')?.scrollIntoView({ block: 'start' }); }),
    ];
    if (isTimed(E.doc)) items.push(tb('CC', 'Add a subtitle at the playhead (S)', addSubAtPlayhead));
    items.push(h('div.sep'),
      tb('↶', 'Undo (Ctrl Z)', () => undoRedo(E.undo, E.redo), false, !E.undo.length),
      tb('↷', 'Redo (Ctrl Shift Z)', () => undoRedo(E.redo, E.undo), false, !E.redo.length),
      tb('⤢', 'Fit the picture (double-click the empty stage)', () => { fit(); redraw(); placeFloat(); }));
    items.push(h('div', { style: { flex: 1 } }));
    items.push(tb('◧', 'Show or hide the side panel', () => { root.classList.toggle('hide-right'); setTimeout(resize, 10); }, !root.classList.contains('hide-right')));
    toolcol.replaceChildren(...items);
  }

  // ------------------------------------------------------------------ side panel
  let valueRefreshers = [];
  function refreshSideValues() { for (const f of valueRefreshers) f(); }
  function refreshSide() {
    valueRefreshers = [];
    const tabs = [['crop', 'Crop'], ['caption', 'Caption']];
    if (isTimed(E.doc)) tabs.push(['subs', 'Subtitles']);
    sideTabs.replaceChildren(...tabs.map(([id, l]) => h('button.side-tab' + (E.mode === id ? '.on' : ''), { on: { click: () => setMode(id) } }, l)));
    const parts = E.mode === 'crop' ? cropPanel() : E.mode === 'subs' ? subsPanel() : captionPanel();
    const st = sideBody.scrollTop;
    sideBody.replaceChildren(...parts.filter(Boolean));
    sideBody.scrollTop = st;
    buildFloat();
  }

  function cropPanel() {
    const c = cropOf(E.doc), { rw, rh } = rotated(E.doc);
    const nf = (lbl, key, max) => numField(lbl, Math.round(c[key]), (v) => { const cc = { ...cropOf(E.doc) }; cc[key] = v; cc.w = Math.min(cc.w, rw - cc.x); cc.h = Math.min(cc.h, rh - cc.y); E.doc.crop = cc; E.doc.aspect = 'free'; E.changed(); refreshSide(); }, { min: key === 'w' || key === 'h' ? 8 : 0, max });
    return [
      h('div.section', h('div.label', 'Aspect ratio'),
        h('div.chip-row', ASPECTS.map(([id, l]) => h('button.chip' + (E.doc.aspect === id ? '.on' : ''), { on: { click: () => { applyAspect(id); refreshSide(); } } }, l))),
        h('div.small.muted', 'Drag the frame to move it, or its handles to resize. Drag outside it to draw a new one. Hold Alt to ignore the ratio.')),
      h('div.section', h('div.label', 'Turn & flip'),
        h('div.row.wrap', h('button.btn', { on: { click: () => rotate(-90) } }, '↺ 90°'), h('button.btn', { on: { click: () => rotate(90) } }, '↻ 90°'),
          h('button.btn' + (E.doc.flipH ? '.on' : ''), { on: { click: () => { E.doc.flipH = !E.doc.flipH; E.changed(); refreshSide(); } } }, '⇋ Mirror'))),
      h('div.section', h('div.label', 'Crop (pixels)'),
        h('div.form-2', nf('X', 'x', rw), nf('Y', 'y', rh), nf('Width', 'w', rw), nf('Height', 'h', rh)),
        h('div.row', h('span.small.muted.grow', `Picture ${rw} × ${rh} px`), h('button.btn.small', { on: { click: () => { E.doc.crop = null; E.doc.aspect = 'free'; E.changed(); refreshSide(); } } }, 'Reset crop'))),
      h('button.btn.primary.block', { on: { click: () => setMode('caption') } }, 'Done → Caption'),
    ];
  }

  // swatches from the picture, for bands and text
  let swatches = null;
  function pictureSwatches() {
    if (swatches) return swatches;
    try {
      const small = makeCanvas(64, 64), x = small.getContext('2d');
      const d = { ...E.doc, band: { top: 0, bottom: 0, left: 0, right: 0 } };
      const F = frameOf(d); x.scale(64 / F.W, 64 / F.H);
      drawPicture(x, d, src.picture(E.doc.trim.a + E.t), F);
      swatches = [...new Set([...paletteOf(small, 6), '#ffffff', '#f7f5ed', '#111111', '#000000'])].slice(0, 10);
    } catch { swatches = ['#ffffff', '#f7f5ed', '#111111', '#000000']; }
    return swatches;
  }
  function swatchRow(value, onPick) {
    const row = h('div.swatches');
    for (const c of pictureSwatches()) row.append(h('button.swatch' + (c.toLowerCase() === String(value).toLowerCase() ? '.on' : ''), { title: c, style: { background: c }, on: { click: () => onPick(c) } }));
    const inp = h('input', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(value) ? value : '#ffffff', title: 'Any colour' });
    inp.addEventListener('input', () => onPick(inp.value, false)); inp.addEventListener('change', () => onPick(inp.value));
    row.append(h('label.swatch.pick', { title: 'Any colour' }, inp, '🎨'));
    return row;
  }

  function bandSection() {
    const B = E.doc.band;
    const sideSlider = (lbl, key) => slider(lbl, 0, 1.2, 0.01, B[key], (v, done) => { B[key] = v; B.style = 'custom'; E.changed(done); }, (v) => Math.round(v * 100) + '%');
    const sec = h('div.section.band-section', h('div.label', 'Caption band'),
      h('div.chip-row', BAND_STYLES.map(([id, l, sides, textStyle]) => h('button.chip' + (B.style === id ? '.on' : ''), { on: { click: () => {
        Object.assign(B, sides, { style: id });
        if (id !== 'none' && id !== 'frame') {
          const dir = ['top', 'bottom', 'left', 'right'].find((d) => sides[d] >= 0.2) || 'top';
          let L = E.doc.layers.find((l) => l.dock);
          if (!L) { L = newLayer('text', { text: 'Your caption', dock: dir }); E.doc.layers.push(L); }
          L.dock = dir;
          L.style = styleFrom(textStyle || 'clean', { color: contrastText(B.color) });
          E.sel = L.id;
        }
        fit(); E.changed(); refreshSide();
      } } }, l))),
      h('div.small.muted', 'Band sizes follow the picture\'s shorter side, so the caption looks the same at any GIF width.'),
      sideSlider('Top', 'top'), sideSlider('Bottom', 'bottom'), sideSlider('Left', 'left'), sideSlider('Right', 'right'),
      h('div.row', h('span.small.muted', 'Colour'), swatchRow(B.color, (c, done = true) => {
        const old = contrastText(B.color); B.color = c;
        // docked captions keep readable
        for (const L of E.doc.layers) if (L.dock && L.style.color === old && !L.style.stroke) L.style.color = contrastText(c);
        E.changed(done); if (done) refreshSide();
      })));
    return sec;
  }

  function captionPanel() {
    const L = E.selLayer();
    const out = [];
    if (L) out.push(...layerPanel(L));
    out.push(layersList());
    out.push(bandSection());
    return out;
  }
  function layersList() {
    const rows = E.doc.layers.map((L, i) => h('div.layer-row' + (L.id === E.sel ? '.sel' : ''), { on: { click: () => E.select(L.id) } },
      h('span.lr-mark' + (L.kind === 'bubble' ? '.bubble' : ''), L.kind === 'bubble' ? '💬' : 'T'),
      h('span.nm', plainText(L.text).split('\n')[0] || '(empty)'),
      L.dock ? h('span.lr-meta', 'in ' + L.dock + ' band') : null,
      L.a != null || L.b != null ? h('span.lr-meta', `${fmtTime(L.a ?? 0)}–${fmtTime(L.b ?? clipLength(E.doc))}`) : null,
      h('button.icon-btn.sm', { title: L.hidden ? 'Show' : 'Hide', on: { click: (e) => { e.stopPropagation(); L.hidden = !L.hidden; E.changed(); refreshSide(); } } }, L.hidden ? '◌' : '●'),
      h('button.icon-btn.sm', { title: 'Bring forward', disabled: i === E.doc.layers.length - 1, on: { click: (e) => { e.stopPropagation(); E.doc.layers.splice(i, 1); E.doc.layers.splice(i + 1, 0, L); E.changed(); refreshSide(); } } }, '▲'),
      h('button.icon-btn.sm', { title: 'Send backward', disabled: i === 0, on: { click: (e) => { e.stopPropagation(); E.doc.layers.splice(i, 1); E.doc.layers.splice(i - 1, 0, L); E.changed(); refreshSide(); } } }, '▼')));
    return h('div.section', h('div.row', h('span.label.grow', 'Text layers'),
      h('button.btn.small', { on: { click: () => addText('text') } }, '＋ Text'), h('button.btn.small', { on: { click: () => addText('bubble') } }, '＋ Bubble')),
    rows.length ? h('div.col', { style: { gap: '2px' } }, rows.reverse()) : h('div.small.muted', 'No text yet. ＋ Text places a caption; pick a band style below for a caption band.'));
  }

  function styleControls(S, onChange, { bubble = false, refreshList } = {}) {
    const ch = (done = true) => { onChange(done); };
    const out = [];
    if (!bubble) out.push(h('div.chip-row', TEXT_STYLES.map(([id, l]) => h('button.chip', { on: { click: () => { Object.assign(S, styleFrom(id), { align: S.align }); ch(); refreshList?.(); } } }, l))));
    // font size in pixels of the picture (it scales with the export's width, like everything else)
    const short = frameOf(E.doc).short, pxOf = () => Math.max(1, Math.round(S.size * short));
    const sizeS = slider('Size', 4, Math.max(40, Math.round(short * 0.4)), 1, pxOf(), (v, d) => { S.size = v / short; ch(d); sizeN.querySelector('input').value = v; }, () => '');
    const sizeN = numField('', pxOf(), (v) => { S.size = v / short; ch(); refreshSize(); }, { min: 2, max: 2000, step: 1, unit: 'px', title: 'Font size in pixels of the picture' });
    const refreshSize = () => { sizeS.querySelector('input').value = pxOf(); sizeN.querySelector('input').value = pxOf(); };
    valueRefreshers.push(refreshSize);
    out.push(h('div.row', select(FONTS, S.font, (v) => { S.font = v; ch(); }, 'Font'),
      h('button.btn.small' + (S.bold ? '.on' : ''), { title: 'Bold', on: { click: (e) => { S.bold = !S.bold; e.currentTarget.classList.toggle('on', S.bold); ch(); } } }, h('b', 'B')),
      h('button.btn.small' + (S.italic ? '.on' : ''), { title: 'Italic', on: { click: (e) => { S.italic = !S.italic; e.currentTarget.classList.toggle('on', S.italic); ch(); } } }, h('i', 'I'))));
    out.push(h('div.row', sizeS, sizeN));
    out.push(h('div.row', h('span.small.muted', 'Text'), swatchRow(S.color, (c, d = true) => { S.color = c; ch(d); if (d) refreshList?.(); })));
    if (!bubble) {
      out.push(h('div.row.wrap', switchEl('Outline', !!S.stroke, (v) => { S.stroke = v ? (S.stroke || '#000000') : null; if (v && !S.strokeW) S.strokeW = 0.08; ch(); refreshList?.(); }),
        S.stroke ? colorField('', S.stroke, (v, d) => { S.stroke = v; ch(d); }) : null,
        switchEl('Shadow', !!S.shadow, (v) => { S.shadow = v; ch(); })));
      if (S.stroke) out.push(slider('Outline width', 0, 0.3, 0.005, S.strokeW, (v, d) => { S.strokeW = v; ch(d); }, (v) => Math.round(v * 100) + '%'));
      out.push(h('div.row.wrap', switchEl('Background box', !!S.bg, (v) => { S.bg = v ? (S.bg || '#000000') : null; ch(); refreshList?.(); }),
        S.bg ? colorField('', S.bg, (v, d) => { S.bg = v; ch(d); }) : null));
      if (S.bg) out.push(slider('Box opacity', 0.1, 1, 0.01, S.bgAlpha ?? 1, (v, d) => { S.bgAlpha = v; ch(d); }, (v) => Math.round(v * 100) + '%'));
      out.push(h('div.row', h('span.small.muted', 'Align'), seg([['left', '⇤'], ['center', '≡'], ['right', '⇥'], ['justify', '☰']], S.align, (v) => { S.align = v; ch(); })));
      out.push(slider('Line spacing', 0.8, 2, 0.01, S.lineH, (v, d) => { S.lineH = v; ch(d); }, (v) => v.toFixed(2)));
      out.push(slider('Letter spacing', -0.05, 0.3, 0.005, S.letter || 0, (v, d) => { S.letter = v; ch(d); }, (v) => (v * 100).toFixed(1) + '%'));
    } else {
      out.push(h('div.row', h('span.small.muted', 'Fill'), swatchRow(S.bg || '#ffffff', (c, d = true) => { S.bg = c; ch(d); if (d) refreshList?.(); })));
      out.push(h('div.row.wrap', switchEl('Outline', !!S.stroke, (v) => { S.stroke = v ? '#111111' : null; ch(); refreshList?.(); }), S.stroke ? colorField('', S.stroke, (v, d) => { S.stroke = v; ch(d); }) : null));
      if (S.stroke) out.push(slider('Outline width', 0.01, 0.2, 0.005, S.strokeW, (v, d) => { S.strokeW = v; ch(d); }, (v) => Math.round(v * 100) + '%'));
    }
    out.push(slider('Opacity', 0.1, 1, 0.01, S.opacity ?? 1, (v, d) => { S.opacity = v; ch(d); }, (v) => Math.round(v * 100) + '%'));
    return out;
  }

  function timingRow(obj, { allowWhole = true } = {}) {
    if (!isTimed(E.doc)) return null;
    const L = clipLength(E.doc);
    const whole = obj.a == null && obj.b == null;
    const tf = (key) => {
      const inp = h('input.input.num', { type: 'number', step: 0.01, min: 0, max: L, value: (obj[key] ?? (key === 'a' ? 0 : L)).toFixed(2) });
      inp.addEventListener('change', () => { obj[key] = clamp(Number(inp.value) || 0, 0, L); if (obj.a == null) obj.a = 0; if (obj.b == null) obj.b = L; if (obj.b <= obj.a) obj.b = Math.min(L, obj.a + 0.1); E.changed(); refreshSide(); });
      return inp;
    };
    return h('div.section', h('div.label', 'Timing'),
      allowWhole ? switchEl('Whole clip', whole, (v) => { if (v) { obj.a = null; obj.b = null; } else { obj.a = E.t; obj.b = Math.min(L, E.t + 2); } E.changed(); refreshSide(); }) : null,
      whole && allowWhole ? null : h('div.row.wrap', h('span.small.muted', 'From'), tf('a'), h('button.btn.small', { title: 'From the playhead', on: { click: () => { obj.a = E.t; if (obj.b == null || obj.b <= obj.a) obj.b = Math.min(L, obj.a + 2); E.changed(); refreshSide(); } } }, '⌖'),
        h('span.small.muted', 'to'), tf('b'), h('button.btn.small', { title: 'To the playhead', on: { click: () => { obj.b = Math.max(E.t, (obj.a ?? 0) + 0.05); if (obj.a == null) obj.a = 0; E.changed(); refreshSide(); } } }, '⌖')));
  }

  /** Box size in picture pixels, like GIMP's text box: set it, or let it follow the text. */
  function boxSizeRow(L, F) {
    const B = layerBox(L, F);
    const wF = numField('Box', Math.round(B.w), (v) => { L.w = Math.max(8, v) / F.W; E.changed(); refreshSide(); }, { min: 8, max: 20000, unit: '×', title: 'Width of the text box (px). The text wraps inside it.' });
    const hF = numField('', L.h ? Math.round(B.h) : 0, (v) => { L.h = v > 0 ? Math.max(8, v) / F.H : null; if (L.h && !L.w) L.w = B.w / F.W; E.changed(); refreshSide(); }, { min: 0, max: 20000, unit: 'px', title: 'Height of the text box (px); 0 = as tall as the text. Text that does not fit is cut off.' });
    valueRefreshers.push(() => { const b = layerBox(L, F); wF.querySelector('input').value = Math.round(b.w); hF.querySelector('input').value = L.h ? Math.round(b.h) : 0; });
    return h('div.col', { style: { gap: '4px' } },
      h('div.row.wrap', wF, hF,
        h('button.btn.small', { title: 'Make the box follow the text again (no wrapping)', on: { click: () => { L.w = null; L.h = null; E.changed(); refreshSide(); } } }, '↺ Fit to text'),
        L.h ? h('button.btn.small', { title: 'Keep the width, let the height follow the text', on: { click: () => { L.h = null; E.changed(); refreshSide(); } } }, 'Auto height') : null),
      h('div.small.muted', L.w ? 'Drag the box\'s corners and sides to resize it; the text wraps inside. Shift + corner also scales the text. Alt: no snapping.' : 'The box follows the text. Drag a corner or side to give it a set size.'));
  }
  function layerPanel(L) {
    const out = [];
    out.push(h('div.section.sel-section',
      h('div.row', h('span.label.grow', L.kind === 'bubble' ? 'Speech bubble' : 'Text'), h('button.btn.small.danger', { on: { click: removeSel } }, '🗑 Delete')),
      E.editing?.L === L
        ? h('div.small.muted', 'Typing in the box on the picture. Select words to make them bold, italic, underlined or coloured with the bar above it. Esc or a click outside finishes.')
        : h('div.edit-hint', h('button.btn.small.primary', { on: { click: () => startEdit(L) } }, '✎ Type in the box'), h('span.small.muted', 'or click the selected caption on the picture.'))));
    if (L.kind === 'bubble') {
      out.push(h('div.section', h('div.label', 'Bubble'),
        h('div.shape-btns', SHAPES.map(([id, ic, tip]) => h('button.icon-btn' + (L.shape === id ? '.on' : ''), { title: tip, on: { click: () => { L.shape = id; E.changed(); refreshSide(); } } }, ic))),
        switchEl('Tail', !!L.tail?.on, (v) => { L.tail.on = v; E.changed(); refreshSide(); }),
        L.tail?.on ? h('div.small.muted', 'Drag the round handle to aim the tail, and the yellow diamond to move where it leaves the bubble (double-click the diamond: from the centre again). The tail stays put when you move the bubble; hold Shift to bring it along.') : null,
        h('div.row.wrap',
          L.w || L.h ? h('button.btn.small', { title: 'Let the bubble take the size of its text again', on: { click: () => { L.w = null; L.h = null; E.changed(); refreshSide(); } } }, '↺ Fit to text') : null,
          L.tail?.root ? h('button.btn.small', { title: 'The tail leaves the bubble on the way from its centre', on: { click: () => { L.tail.root = null; E.changed(); refreshSide(); } } }, '↺ Tail from the centre') : null),
        h('div.small.muted', 'Drag the corners to reshape the bubble; the text rewraps inside (Shift: the text grows with it).'),
        ...styleControls(L.style, (d) => E.changed(d), { bubble: true, refreshList: refreshSide })));
    } else {
      out.push(h('div.section', h('div.label', 'Look'), ...styleControls(L.style, (d) => E.changed(d), { refreshList: refreshSide })));
      const F = frameOf(E.doc);
      const bands = ['top', 'bottom', 'left', 'right'].filter((d) => F.band[d]);
      out.push(h('div.section', h('div.label', 'Place'),
        bands.length ? h('div.row.wrap', h('span.small.muted', 'In band'), seg([['', 'Free'], ...bands.map((d) => [d, d[0].toUpperCase() + d.slice(1)])], L.dock || '', (v) => {
          if (!v && L.dock) undock(E.doc, L, F);
          L.dock = v || null; E.changed(); refreshSide();
        })) : null,
        L.dock ? h('div.small.muted', 'Centred in the band and shrunk to fit it. Drag it out to place it freely.') : h('div.col',
          slider('Turn', -180, 180, 1, L.rot || 0, (v, d) => { L.rot = v; E.changed(d); }, (v) => v + '°'),
          boxSizeRow(L, F),
          h('div.row.wrap',
            h('button.btn.small', { title: 'Centre horizontally', on: { click: () => { L.x = 0.5; E.changed(); } } }, '↔ Centre'),
            h('button.btn.small', { title: 'To the top', on: { click: () => { L.y = 0.12; E.changed(); } } }, '⤒ Top'),
            h('button.btn.small', { title: 'To the bottom', on: { click: () => { L.y = 0.88; E.changed(); } } }, '⤓ Bottom'))),
      ));
    }
    out.push(timingRow(L));
    return out;
  }

  function subsPanel() {
    const SB = E.doc.subs;
    const list = h('div.col.subs-list');
    const sorted = [...SB.items].sort((a, b) => a.a - b.a);
    for (const s of sorted) {
      const sel = E.sel === 'sub:' + s.id;
      const tf = (key) => {
        const inp = h('input.input.num', { type: 'number', step: 0.01, min: 0, max: clipLength(E.doc), value: s[key].toFixed(2), title: key === 'a' ? 'Starts (s)' : 'Ends (s)' });
        inp.addEventListener('change', () => { s[key] = clamp(Number(inp.value) || 0, 0, clipLength(E.doc)); if (s.b <= s.a) s.b = s.a + 0.1; E.changed(); });
        return inp;
      };
      const ta = h('textarea.input.sub-text', { value: s.text, rows: 1, placeholder: 'What is said…' });
      ta.addEventListener('focus', () => { if (E.sel !== 'sub:' + s.id) { E.sel = 'sub:' + s.id; list.querySelectorAll('.sub-row').forEach((r) => r.classList.toggle('sel', r.dataset.sub === s.id)); TL?.rebuild(); } E.pause(); E.seek(s.a + 0.001); });
      ta.addEventListener('input', () => { s.text = ta.value; E.changed(false); TL?.rebuild(); saveDraft(); ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 2 + 'px'; });
      ta.addEventListener('blur', () => E.changed());
      ta.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); E.seek(s.b); E.select(null); addSubAtPlayhead(); }
      });
      list.append(h('div.sub-row' + (sel ? '.sel' : ''), { dataset: { sub: s.id } },
        h('div.row', h('button.btn.small', { title: 'Jump here', on: { click: () => { E.pause(); E.seek(s.a + 0.001); } } }, '▶'), tf('a'), h('span.small.muted', '→'), tf('b'),
          h('span.grow'), h('button.icon-btn.sm', { title: 'Delete', on: { click: () => { SB.items = SB.items.filter((x) => x !== s); E.changed(); refreshSide(); } } }, '✕')),
        ta));
    }
    return [
      h('div.section', h('div.row', h('span.label.grow', `Subtitles · ${SB.items.length}`),
        h('button.btn.small.primary', { title: 'Add a subtitle at the playhead (S)', on: { click: addSubAtPlayhead } }, '＋ At playhead')),
      h('div.small.muted', 'Play, press S where a line starts, type it, press Enter for the next one. Drag the bars on the timeline to adjust.'),
      SB.items.length ? list : null,
      h('div.row.wrap', h('button.btn.small', { on: { click: importSubs } }, '⇩ Import .srt / .vtt'),
        SB.items.length ? h('button.btn.small', { on: { click: exportSrt } }, '⤓ Save .srt') : null,
        SB.items.length ? h('button.btn.small.danger', { on: { click: async () => { if (await confirm('Remove all subtitles?', 'This removes every subtitle line from this clip.', 'Remove all')) { SB.items = []; E.changed(); refreshSide(); } } } }, 'Clear') : null)),
      h('div.section', h('div.label', 'Subtitle look'),
        h('div.small.muted', 'Drag the subtitle on the picture to move it.'),
        slider('Width', 0.3, 1, 0.01, SB.w, (v, d) => { SB.w = v; E.changed(d); }, (v) => Math.round(v * 100) + '%'),
        ...styleControls(SB.style, (d) => E.changed(d), { refreshList: refreshSide })),
    ];
  }
  async function importSubs() {
    let text = null;
    if (D?.openText) { const r = await D.openText('Import subtitles', ['srt', 'vtt']); text = r?.text; }
    else { const [f] = await pickFiles({ accept: '.srt,.vtt,text/vtt,application/x-subrip' }); if (f) text = await f.text(); }
    if (!text) return;
    const items = parseSubs(text);
    if (!items.length) { toast('No subtitles found in that file'); return; }
    // times in the file are source times: shift them into the trimmed clip
    const a = E.doc.trim.a, L = clipLength(E.doc);
    const shifted = items.map((s) => ({ ...s, a: s.a - a, b: s.b - a })).filter((s) => s.b > 0 && s.a < L).map((s) => ({ ...s, a: Math.max(0, s.a), b: Math.min(L, s.b) }));
    E.doc.subs.items = [...E.doc.subs.items, ...shifted].sort((x, y) => x.a - y.a);
    E.changed(); refreshSide();
    toast(`${shifted.length} subtitles imported` + (shifted.length < items.length ? ` (${items.length - shifted.length} outside the trimmed clip)` : ''));
  }
  async function exportSrt() {
    const blob = new Blob([toSrt(E.doc.subs.items)], { type: 'application/x-subrip' });
    const name = item.name.replace(/\.[^.]+$/, '') + '.srt';
    if (D) { const p = await D.saveFile(name, new Uint8Array(await blob.arrayBuffer()), [{ name: 'Subtitles', extensions: ['srt'] }]); if (p) toast('Saved ' + p); }
    else if (isNative) await shareFile(name, blob);
    else { const a = h('a', { href: URL.createObjectURL(blob), download: name }); a.click(); }
  }

  // ------------------------------------------------------------------ keys
  const onKey = (e) => {
    if (document.querySelector('.modal-back')) return;
    const typing = e.target instanceof HTMLTextAreaElement || e.target?.isContentEditable || (e.target instanceof HTMLInputElement && e.target.type !== 'range' && e.target.type !== 'checkbox');
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); return e.shiftKey ? undoRedo(E.redo, E.undo) : undoRedo(E.undo, E.redo); }
    if (mod && e.key.toLowerCase() === 'y' && !typing) { e.preventDefault(); return undoRedo(E.redo, E.undo); }
    if (mod && e.key.toLowerCase() === 'e') { e.preventDefault(); return doExport(); }
    if (mod && e.key.toLowerCase() === 'd' && !typing) { e.preventDefault(); return duplicate(); }
    if (typing) { if (e.key === 'Escape') e.target.blur(); return; }
    if (mod) return;
    const k = e.key;
    if (k === ' ' && isTimed(E.doc)) { e.preventDefault(); E.togglePlay(); }
    else if (k === 'i' || k === 'I') isTimed(E.doc) && E.setTrimAt('a');
    else if (k === 'o' || k === 'O') isTimed(E.doc) && E.setTrimAt('b');
    else if (k === 's' || k === 'S') isTimed(E.doc) && addSubAtPlayhead();
    else if (k === 't' || k === 'T') { e.preventDefault(); addText('text'); } // (the key must not type into the new box)
    else if (k === 'b' || k === 'B') { e.preventDefault(); addText('bubble'); }
    else if (k === 'c' || k === 'C') setMode(E.mode === 'crop' ? 'caption' : 'crop');
    else if (k === 'Delete' || k === 'Backspace') { if (E.sel) { e.preventDefault(); removeSel(); } }
    else if (k === 'Escape') { if (E.sel) E.select(null); else if (E.mode === 'crop') setMode('caption'); }
    else if (k === 'Enter' || k === 'F2') { const L = E.selLayer(); if (L) { e.preventDefault(); startEdit(L); } }
    else if ((k === 'ArrowLeft' || k === 'ArrowRight') && isTimed(E.doc)) {
      e.preventDefault();
      const L = E.selLayer();
      if (L && !L.dock && e.altKey) { L.x += (k === 'ArrowLeft' ? -1 : 1) * 0.005; E.changed(); return; }
      E.pause(); const step = e.shiftKey ? 1 : 1 / (src.fps || 30); E.seek(E.t + (k === 'ArrowLeft' ? -step : step));
    } else if ((k === 'ArrowUp' || k === 'ArrowDown') && E.selLayer() && !E.selLayer().dock) { e.preventDefault(); E.selLayer().y += (k === 'ArrowUp' ? -1 : 1) * (e.shiftKey ? 0.02 : 0.005); E.changed(); }
    else if (k === 'Home' && isTimed(E.doc)) E.seek(0);
    else if (k === 'End' && isTimed(E.doc)) E.seek(clipLength(E.doc) - 0.001);
  };
  addEventListener('keydown', onKey);

  // ------------------------------------------------------------------ start
  refreshTools(); refreshSide(); TL?.rebuild();
  requestAnimationFrame(() => { resize(); });
  E.fit = () => { fit(); redraw(); };
  if (src.kind === 'video') src.video.addEventListener('loadeddata', () => redraw(), { once: true });
  return {
    el: root, E,
    destroy() {
      endEdit();
      E.pause(); snap.flush(); saveDraft.flush();
      removeEventListener('keydown', onKey); ro.disconnect(); TL?.destroy(); compactMQ.removeEventListener?.('change', setCompact);
      src.close?.();
    },
  };
}
// keep a reference so bundlers/linters don't drop the import
void dockBox; void state; void modal;
