// App-wide settings (theme, text defaults…) and a tiny event bus.
import { lsGet, lsSet } from './util.js';

export const state = {
  settings: Object.assign({
    followSystem: false, fixedId: 'novelai', darkId: 'novelai', lightId: 'lilac', blockMiddlePaste: true,
    hideUsed: false, thumbSize: 180, kindFilter: 'all',
    exportFormat: {}, // per source kind: last chosen format
    gifFps: 15, gifWidth: 480, videoQuality: 'high', maxSide: 0,
  }, lsGet('dprime.settings.v1', {})),
};
export function setSettings(patch) { Object.assign(state.settings, patch); lsSet('dprime.settings.v1', state.settings); events.emit('settings', state.settings); }

const subs = new Map();
export const events = {
  on(ev, fn) { if (!subs.has(ev)) subs.set(ev, new Set()); subs.get(ev).add(fn); return () => subs.get(ev).delete(fn); },
  emit(ev, ...a) { subs.get(ev)?.forEach((fn) => fn(...a)); },
};
