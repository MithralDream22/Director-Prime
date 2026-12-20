// Where the app runs: desktop (Electron), Android (Capacitor) or a plain browser — and the few things that differ.

export const isNative = !!window.Capacitor?.isNativePlatform?.();
export const platform = window.desktop ? 'desktop' : isNative ? 'android' : 'web';

/** A Capacitor plugin by name (available in the Android app only). */
export function plugin(name) {
  const C = window.Capacitor;
  if (!C) return null;
  return C.Plugins?.[name] || (C.registerPlugin ? C.registerPlugin(name) : null);
}

function blobToBase64(blob) {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = rej; r.readAsDataURL(blob); });
}
/** Android: write the file to the app's cache and open the share sheet (Files, Drive, a chat app…). */
export async function shareFile(name, blob) {
  const Filesystem = plugin('Filesystem'), Share = plugin('Share');
  const { uri } = await Filesystem.writeFile({ path: name, data: await blobToBase64(blob), directory: 'CACHE' });
  try { await Share.share({ title: name, files: [uri], dialogTitle: 'Save or send ' + name }); }
  catch (e) { if (!/cancel/i.test(String(e?.message || e))) throw e; }
  return name;
}

/** Ask the user for files (every platform: a file input works in Electron, browsers and the Android web view). */
export function pickFiles({ accept = '', multiple = false } = {}) {
  return new Promise((resolve) => {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = accept; inp.multiple = multiple;
    inp.style.position = 'fixed'; inp.style.left = '-9999px';
    document.body.append(inp);
    inp.addEventListener('change', () => { resolve([...inp.files]); inp.remove(); }, { once: true });
    inp.click();
  });
}
