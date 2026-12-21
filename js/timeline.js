// The timeline under the picture (videos and GIFs): play/pause, trim handles, a playhead, and bars for
// timed captions and subtitles that can be dragged and stretched.
// The axis is the whole source; captions and subtitles are timed in output time (0 = trim start).

import { h, clamp } from './util.js';
import { clipLength, FPS_CHOICES } from './doc.js';
import { setSettings } from './state.js';
import { plainText } from './text.js';
import { stamp } from './subs.js';

export const fmtTime = (t) => { t = Math.max(0, t || 0); const m = Math.floor(t / 60), s = t - m * 60; return `${m}:${s.toFixed(2).padStart(5, '0')}`; };

export function timeline(E) {
  const el = h('div.timeline');
  const playBtn = h('button.icon-btn.play', { title: 'Play the trimmed part on a loop (Space)', on: { click: () => E.togglePlay() } }, '▶');
  const timeLbl = h('span.tl-time', '0:00.00');
  const lenLbl = h('span.small.muted.tl-len');
  // speed and frame rate of the export, right here (the size is chosen when exporting)
  const speedInp = h('input.input.num.tl-speed', { type: 'number', min: 10, max: 1000, step: 5, title: 'Speed of the exported clip, in percent (the preview plays at it too). 200 = twice as fast, 50 = half speed.' });
  speedInp.addEventListener('change', () => { const v = clamp(Math.round(Number(speedInp.value) || 100), 10, 1000); speedInp.value = v; E.setSpeed(v / 100); });
  const fpsSel = h('select.input.tl-fps', { title: 'Frames per second of exported GIFs. Fewer frames make smaller files.' });
  fpsSel.addEventListener('change', () => {
    const G = E.doc.out.gif;
    if (fpsSel.value === 'src') G.keepTiming = true;
    else { G.keepTiming = false; G.fps = Number(fpsSel.value); setSettings({ lastGifFps: G.fps }); }
    E.changed(); syncRate();
  });
  function syncRate() {
    const G = E.doc.out.gif, kept = E.doc.src.kind === 'gif' && G.keepTiming;
    const opts = [...new Set([...FPS_CHOICES, G.fps || 12])].sort((a, b) => a - b).map((v) => [String(v), v + ' fps']);
    if (E.doc.src.kind === 'gif') opts.unshift(['src', 'Own timing']);
    fpsSel.replaceChildren(...opts.map(([v, l]) => h('option', { value: v }, l)));
    fpsSel.value = kept ? 'src' : String(G.fps || 12);
    if (document.activeElement !== speedInp) speedInp.value = Math.round((E.doc.speed || 1) * 100);
  }
  const gifFps = h('button.chip', { title: 'Play the preview at the export\'s frame rate, to see how smooth it will be', on: { click: () => { E.gifFpsPreview = !E.gifFpsPreview; gifFps.classList.toggle('on', E.gifFpsPreview); } } }, '◷', h('span.tl-wide', ' Preview fps'));
  const rateBox = h('div.tl-rate', h('label.tl-field', h('span.small.muted.tl-wide', 'Speed'), speedInp, h('span.small.muted', '%')), h('label.tl-field', h('span.small.muted.tl-wide', 'FPS'), fpsSel), gifFps);
  const inBtn = h('button.btn.small', { title: 'Start at the playhead (I)', on: { click: () => E.setTrimAt('a') } }, '[ In');
  const outBtn = h('button.btn.small', { title: 'End at the playhead (O)', on: { click: () => E.setTrimAt('b') } }, 'Out ]');
  const resetBtn = h('button.btn.small', { title: 'Use the whole clip', on: { click: () => { E.doc.trim = { a: 0, b: E.doc.src.duration }; E.changed(); } } }, '↔ Whole');
  const tracksBtn = h('button.chip', { title: 'Show or hide the text and subtitle tracks', on: { click: () => { el.classList.toggle('no-tracks'); tracksBtn.classList.toggle('on', !el.classList.contains('no-tracks')); } } }, '☰ Tracks');
  if (innerHeight < 560) el.classList.add('no-tracks'); else tracksBtn.classList.add('on');
  const transport = h('div.tl-transport', playBtn, timeLbl, lenLbl, h('div.spacer'), rateBox, tracksBtn, inBtn, outBtn, resetBtn);

  const ruler = h('div.tl-ruler');
  const trimZone = h('div.tl-trim');
  const hA = h('div.tl-handle.a', { title: 'Drag to set where the clip starts' });
  const hB = h('div.tl-handle.b', { title: 'Drag to set where the clip ends' });
  const shadeA = h('div.tl-shade'), shadeB = h('div.tl-shade');
  ruler.append(shadeA, shadeB, trimZone, hA, hB);
  const textTrack = h('div.tl-track', h('span.tl-track-name', 'Text'));
  const subTrack = h('div.tl-track', h('span.tl-track-name', 'Subtitles'));
  const head = h('div.tl-playhead');
  const lanes = h('div.tl-lanes', ruler, textTrack, subTrack, head);
  el.append(transport, lanes);

  const dur = () => Math.max(0.01, E.doc.src.duration || 0.01);
  const LEFT = 76; // track name column
  const W = () => Math.max(1, lanes.clientWidth - LEFT - 10);
  const xOf = (srcT) => LEFT + (srcT / dur()) * W();
  const tOf = (clientX) => clamp(((clientX - lanes.getBoundingClientRect().left - LEFT) / W()) * dur(), 0, dur());

  function drag(e, onMove, onUp) {
    e.preventDefault(); e.stopPropagation();
    const move = (ev) => onMove(ev);
    const up = (ev) => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); onUp?.(ev); };
    addEventListener('pointermove', move); addEventListener('pointerup', up);
  }
  // seeking
  ruler.addEventListener('pointerdown', (e) => {
    if (e.target === hA || e.target === hB) return;
    E.pause();
    E.seek(clamp(tOf(e.clientX) - E.doc.trim.a, 0, clipLength(E.doc)));
    drag(e, (ev) => E.seek(clamp(tOf(ev.clientX) - E.doc.trim.a, 0, clipLength(E.doc))));
  });
  head.addEventListener('pointerdown', (e) => { E.pause(); drag(e, (ev) => E.seek(clamp(tOf(ev.clientX) - E.doc.trim.a, 0, clipLength(E.doc)))); });
  // trim handles
  for (const [hd, key] of [[hA, 'a'], [hB, 'b']]) hd.addEventListener('pointerdown', (e) => {
    E.pause();
    drag(e, (ev) => {
      const T = E.doc.trim, t = tOf(ev.clientX), minLen = 0.1;
      if (key === 'a') T.a = clamp(t, 0, T.b - minLen); else T.b = clamp(t, T.a + minLen, dur());
      E.seekSource(key === 'a' ? T.a : T.b - 0.001, true);
      E.changed(false);
    }, () => { E.changed(); E.seek(0); });
  });

  // bars
  function bar(kind, obj, label, sel) {
    const timed = obj.a != null || obj.b != null;
    const b = h('div.tl-bar' + (sel ? '.sel' : '') + (timed ? '' : '.whole'), { title: timed ? `${label}\n${fmtTime(obj.a ?? 0)} – ${fmtTime(obj.b ?? clipLength(E.doc))}` : `${label}\nShown for the whole clip: drag an end to time it` },
      h('span.tl-bar-label', label), h('span.tl-grip.l'), h('span.tl-grip.r'));
    b.addEventListener('pointerdown', (e) => {
      E.select(kind === 'sub' ? 'sub:' + obj.id : obj.id);
      const L = clipLength(E.doc), t0 = tOf(e.clientX);
      const a0 = obj.a ?? 0, b0 = obj.b ?? L;
      const part = e.target.classList.contains('l') ? 'l' : e.target.classList.contains('r') ? 'r' : 'm';
      const x0 = e.clientX;
      let moved = false;
      drag(e, (ev) => {
        if (!moved && Math.abs(ev.clientX - x0) < 4) return; // a click only selects: it never times a whole-clip caption
        moved = true;
        const d = tOf(ev.clientX) - t0;
        if (part === 'm') { const len = b0 - a0, na = clamp(a0 + d, 0, Math.max(0, L - len)); obj.a = na; obj.b = na + len; }
        else if (part === 'l') { obj.a = clamp(a0 + d, 0, b0 - 0.05); obj.b = b0; }
        else { obj.b = clamp(b0 + d, a0 + 0.05, L); obj.a = a0; }
        E.seek(part === 'r' ? obj.b - 0.01 : obj.a);
        E.changed(false); place();
      }, () => {
        if (!moved) return;
        // stretched back over the whole clip: whole-clip again
        if (kind !== 'sub' && obj.a <= 0.02 && obj.b >= L - 0.02) { obj.a = null; obj.b = null; }
        E.changed(); E.refreshSide();
      });
    });
    b.addEventListener('dblclick', () => { if (kind !== 'sub') { obj.a = null; obj.b = null; E.changed(); E.refreshSide(); } });
    b._obj = obj;
    return b;
  }
  function rebuild() {
    textTrack.querySelectorAll('.tl-bar').forEach((x) => x.remove());
    subTrack.querySelectorAll('.tl-bar').forEach((x) => x.remove());
    const LANE = 20;
    E.doc.layers.forEach((L, i) => { const b = bar('layer', L, plainText(L.text).split('\n')[0] || (L.kind === 'bubble' ? 'Bubble' : 'Text'), E.sel === L.id); b.style.top = 2 + i * LANE + 'px'; b.style.height = LANE - 3 + 'px'; b.style.bottom = 'auto'; textTrack.append(b); });
    textTrack.style.height = Math.max(1, E.doc.layers.length) * LANE + 4 + 'px';
    for (const s of E.doc.subs.items) subTrack.append(bar('sub', s, plainText(s.text).split('\n')[0] || '…', E.sel === 'sub:' + s.id));
    place();
  }
  function place() {
    const T = E.doc.trim, L = clipLength(E.doc);
    trimZone.style.left = xOf(T.a) + 'px'; trimZone.style.width = Math.max(1, xOf(T.b) - xOf(T.a)) + 'px';
    hA.style.left = xOf(T.a) - 6 + 'px'; hB.style.left = xOf(T.b) - 6 + 'px';
    shadeA.style.left = LEFT + 'px'; shadeA.style.width = Math.max(0, xOf(T.a) - LEFT) + 'px';
    shadeB.style.left = xOf(T.b) + 'px'; shadeB.style.width = Math.max(0, LEFT + W() - xOf(T.b)) + 'px';
    for (const tr of [textTrack, subTrack]) tr.querySelectorAll('.tl-bar').forEach((b) => {
      const o = b._obj, a = T.a + clamp(o.a ?? 0, 0, L), e = T.a + clamp(o.b ?? L, 0, L);
      b.style.left = xOf(a) + 'px'; b.style.width = Math.max(6, xOf(e) - xOf(a)) + 'px';
    });
    const sp = E.doc.speed || 1;
    lenLbl.textContent = `· ${fmtTime(L)} of ${fmtTime(dur())}` + (Math.abs(sp - 1) > 1e-3 ? ` → plays ${fmtTime(L / sp)}` : '');
    syncRate();
    tick();
  }
  function tick() {
    head.style.left = xOf(E.doc.trim.a + E.t) + 'px';
    timeLbl.textContent = fmtTime(E.t);
    playBtn.textContent = E.playing ? '❚❚' : '▶';
  }
  const ro = new ResizeObserver(() => place());
  ro.observe(lanes);
  return { el, rebuild, place, tick, destroy: () => ro.disconnect(), stamp };
}
