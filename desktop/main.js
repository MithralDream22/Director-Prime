// Director Prime — desktop shell (Electron).
// Serves the app from a private app:// origin, streams media files through media://, and keeps the library
// in one plain folder (default ~/Videos/Director Prime):
//   Inbox/        ← drop images, GIFs and videos here (sub-folders included)
//   Exports/      ← finished, captioned files land here
//   library.json  ← which sources are used, projects, export records, drafts
// Extra source folders can be added in the library; they are scanned the same way as Inbox.

const { app, BrowserWindow, protocol, shell, ipcMain, dialog, Menu, clipboard, net } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');

const ROOT = path.join(__dirname, '..');
const APP_NAME = 'Director Prime';
app.setName(APP_NAME);

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
  { scheme: 'media', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, bypassCSP: true } },
]);

if (!app.requestSingleInstanceLock()) app.quit();

// ------------------------------------------------------------------ prefs + log

const prefsFile = () => path.join(app.getPath('userData'), 'prefs.json');
let prefs = {};
function loadPrefs() { try { prefs = JSON.parse(fs.readFileSync(prefsFile(), 'utf8')); } catch { prefs = {}; } }
function savePrefs() { try { fs.writeFileSync(prefsFile(), JSON.stringify(prefs, null, 1)); } catch { /* ignore */ } }
const logFile = () => path.join(app.getPath('userData'), 'director-prime.log');
function log(...parts) {
  try {
    const f = logFile();
    try { if (fs.statSync(f).size > 1_000_000) fs.renameSync(f, f + '.old'); } catch { /* no log yet */ }
    fs.appendFileSync(f, `[${new Date().toISOString()}] ${parts.join(' ')}\n`);
  } catch { /* ignore */ }
}

// ------------------------------------------------------------------ folders

const rootDir = () => prefs.rootDir || path.join(app.getPath('videos'), APP_NAME);
const inboxDir = () => path.join(rootDir(), 'Inbox');
const exportDir = () => prefs.exportDir || path.join(rootDir(), 'Exports');
const libraryFile = () => path.join(rootDir(), 'library.json');
const extraDirs = () => (prefs.extraDirs || []).filter((d) => typeof d === 'string');
function ensureDirs() { for (const d of [rootDir(), inboxDir(), exportDir()]) fs.mkdirSync(d, { recursive: true }); }

const MEDIA = /\.(png|jpe?g|webp|bmp|avif|gif|mp4|m4v|webm|mov|mkv)$/i;
const kindOf = (name) => (/\.gif$/i.test(name) ? 'gif' : /\.(mp4|m4v|webm|mov|mkv)$/i.test(name) ? 'video' : 'image');
const safeFile = (n) => path.basename(String(n || '')).replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').replace(/^\.+/, '') || 'file';

// fingerprint: sha1 over the size and the first and last 64 KB. Same recipe in the app (web/Android) and here,
// so a file is recognised as "used" wherever it turns up again, copied or renamed.
const FP_CHUNK = 65536;
const fpCacheFile = () => path.join(app.getPath('userData'), 'fingerprints.json');
let fpCache = null;
function fpLoad() { if (fpCache) return; try { fpCache = JSON.parse(fs.readFileSync(fpCacheFile(), 'utf8')); } catch { fpCache = {}; } }
let fpDirty = false;
function fpSave() { if (!fpDirty) return; fpDirty = false; try { fs.writeFileSync(fpCacheFile(), JSON.stringify(fpCache)); } catch { /* ignore */ } }
async function fingerprint(file, st) {
  fpLoad();
  const hit = fpCache[file];
  if (hit && hit[0] === st.size && hit[1] === Math.round(st.mtimeMs)) return hit[2];
  const fh = await fs.promises.open(file, 'r');
  try {
    const h = crypto.createHash('sha1');
    h.update(String(st.size) + ':');
    const a = Buffer.alloc(Math.min(FP_CHUNK, st.size));
    await fh.read(a, 0, a.length, 0);
    h.update(a);
    if (st.size > FP_CHUNK) {
      const n = Math.min(FP_CHUNK, st.size - FP_CHUNK), b = Buffer.alloc(n);
      await fh.read(b, 0, n, st.size - n);
      h.update(b);
    }
    const fp = h.digest('hex').slice(0, 20);
    fpCache[file] = [st.size, Math.round(st.mtimeMs), fp]; fpDirty = true;
    return fp;
  } finally { await fh.close(); }
}

async function walk(dir, out, skip, depth = 0) {
  let ents;
  try { ents = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    if (e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { if (depth < 8 && !skip.has(path.resolve(full))) await walk(full, out, skip, depth + 1); }
    else if (e.isFile() && MEDIA.test(e.name)) out.push(full);
  }
}
async function describe(file, folder) {
  try {
    const st = await fs.promises.stat(file);
    const label = path.resolve(folder) === path.resolve(inboxDir()) ? 'Inbox' : path.resolve(folder) === path.resolve(exportDir()) ? 'Exports' : path.basename(folder);
    return { id: await fingerprint(file, st), name: path.basename(file), path: file, folder: label, folderPath: folder, rel: path.relative(folder, path.dirname(file)), kind: kindOf(file), size: st.size, mtime: Math.round(st.mtimeMs), url: mediaUrl(file) };
  } catch (err) { log('describe failed', file, err.message); return null; }
}
const mediaUrl = (file) => 'media://f/' + encodeURIComponent(Buffer.from(file).toString('base64url'));
const fileOfUrl = (url) => { try { return Buffer.from(decodeURIComponent(new URL(url).pathname.slice(1)), 'base64url').toString(); } catch { return null; } };
const allowed = (file) => {
  const f = path.resolve(file);
  return [rootDir(), inboxDir(), exportDir(), ...extraDirs()].some((d) => f === path.resolve(d) || f.startsWith(path.resolve(d) + path.sep));
};

ipcMain.handle('lib:info', () => { ensureDirs(); return { root: rootDir(), inbox: inboxDir(), exports: exportDir(), extra: extraDirs() }; });
ipcMain.handle('lib:scan', async () => {
  ensureDirs();
  const skip = new Set([path.resolve(exportDir())]);
  const sources = [];
  for (const folder of [inboxDir(), ...extraDirs()]) {
    const files = [];
    await walk(folder, files, skip);
    for (const f of files) { const d = await describe(f, folder); if (d) sources.push(d); }
  }
  const exportFiles = [];
  await walk(exportDir(), exportFiles, new Set());
  const exports = [];
  for (const f of exportFiles) { const d = await describe(f, exportDir()); if (d) exports.push(d); }
  fpSave();
  return { sources, exports };
});
ipcMain.handle('lib:read-meta', async () => { try { return await fs.promises.readFile(libraryFile(), 'utf8'); } catch { return null; } });
ipcMain.handle('lib:write-meta', async (_e, text) => { ensureDirs(); await writeAtomic(libraryFile(), text); return true; });
ipcMain.handle('lib:import', async (_e, files) => {
  // copies into Inbox (bytes from the app: drag & drop or the file picker)
  ensureDirs();
  const out = [];
  for (const { name, data } of files) {
    const target = uniqueFile(inboxDir(), safeFile(name));
    await fs.promises.writeFile(target, Buffer.from(data));
    out.push(target);
  }
  return out;
});
ipcMain.handle('lib:import-paths', async () => {
  const res = await dialog.showOpenDialog(win, {
    title: 'Import into Inbox', defaultPath: prefs.lastImportDir || app.getPath('videos'), properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Images, GIFs and videos', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'avif', 'gif', 'mp4', 'm4v', 'webm', 'mov', 'mkv'] }],
  });
  if (res.canceled || !res.filePaths?.length) return [];
  prefs.lastImportDir = path.dirname(res.filePaths[0]); savePrefs();
  ensureDirs();
  const out = [];
  for (const f of res.filePaths) { const t = uniqueFile(inboxDir(), safeFile(path.basename(f))); await fs.promises.copyFile(f, t); out.push(t); }
  return out;
});
ipcMain.handle('lib:write-export', async (_e, name, data) => {
  ensureDirs();
  const target = uniqueFile(exportDir(), safeFile(name));
  await writeAtomic(target, Buffer.from(data));
  const d = await describe(target, exportDir());
  fpSave();
  return d;
});
ipcMain.handle('lib:read', async (_e, file) => {
  if (!allowed(file)) throw new Error('outside the library');
  return fs.promises.readFile(file);
});
ipcMain.handle('lib:trash', async (_e, file) => {
  if (!allowed(file)) return false;
  try { await shell.trashItem(file); return true; } catch (err) { log('trash failed', err.message); return false; }
});
ipcMain.handle('lib:open', (_e, which) => {
  ensureDirs();
  const d = which === 'exports' ? exportDir() : which === 'root' ? rootDir() : which === 'inbox' ? inboxDir() : which;
  if (!allowed(d)) return null;
  return shell.openPath(d);
});
ipcMain.handle('lib:show', (_e, file) => { if (allowed(file)) shell.showItemInFolder(file); });
ipcMain.handle('lib:choose', async (_e, which) => {
  const titles = { root: 'Director Prime folder (holds Inbox, Exports and library.json)', exports: 'Export folder', extra: 'Add a source folder' };
  const res = await dialog.showOpenDialog(win, { title: titles[which] || 'Choose a folder', defaultPath: which === 'exports' ? exportDir() : rootDir(), properties: ['openDirectory', 'createDirectory'] });
  if (res.canceled || !res.filePaths?.[0]) return null;
  const d = res.filePaths[0];
  if (which === 'root') { prefs.rootDir = d; }
  else if (which === 'exports') { prefs.exportDir = d; }
  else if (which === 'extra') { prefs.extraDirs = [...new Set([...extraDirs(), d])]; }
  savePrefs(); restartWatch();
  return d;
});
ipcMain.handle('lib:reset-exports', () => { delete prefs.exportDir; savePrefs(); restartWatch(); return exportDir(); });
ipcMain.handle('lib:remove-extra', (_e, d) => { prefs.extraDirs = extraDirs().filter((x) => x !== d); savePrefs(); restartWatch(); return true; });
ipcMain.handle('dialog:save-file', async (_e, { name, data, filters }) => {
  const res = await dialog.showSaveDialog(win, { defaultPath: path.join(prefs.lastSaveDir || exportDir(), safeFile(name)), filters });
  if (res.canceled || !res.filePath) return null;
  prefs.lastSaveDir = path.dirname(res.filePath); savePrefs();
  await fs.promises.writeFile(res.filePath, Buffer.from(data));
  return res.filePath;
});
ipcMain.handle('dialog:open-text', async (_e, { title, extensions }) => {
  const res = await dialog.showOpenDialog(win, { title, properties: ['openFile'], filters: [{ name: extensions.join(', '), extensions }] });
  if (res.canceled || !res.filePaths?.[0]) return null;
  return { name: path.basename(res.filePaths[0]), text: await fs.promises.readFile(res.filePaths[0], 'utf8') };
});
// ------------------------------------------------------------------ Gifski (optional, if installed)

const { execFile } = require('node:child_process');
const os = require('node:os');
function gifskiPath() {
  const dirs = (process.env.PATH || '/usr/bin:/bin').split(path.delimiter).concat(['/usr/bin', '/usr/local/bin', path.join(os.homedir(), '.cargo', 'bin')]);
  for (const d of dirs) { const f = path.join(d, 'gifski'); try { fs.accessSync(f, fs.constants.X_OK); return f; } catch { /* next */ } }
  return null;
}
ipcMain.handle('gifski:available', () => !!gifskiPath());
ipcMain.handle('gifski:encode', async (_e, { frames, fps, quality, lossy, loop, width }) => {
  const bin = gifskiPath();
  if (!bin) throw new Error('gifski was not found. Install it (sudo pacman -S gifski) or use the built-in encoder.');
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'director-prime-'));
  try {
    const files = [];
    for (let i = 0; i < frames.length; i++) { const f = path.join(dir, `f${String(i).padStart(5, '0')}.png`); await fs.promises.writeFile(f, Buffer.from(frames[i])); files.push(f); }
    const out = path.join(dir, 'out.gif');
    // gifski: --repeat 0 = forever, -1 = once, n = n repeats
    const base = ['--quiet', '--fps', String(Math.max(1, Math.min(50, fps))), '--quality', String(quality || 90), '--repeat', String(loop ?? 0), '--width', String(width), '-o', out];
    // lossy (0–100 in Director Prime) → gifski's --lossy-quality (100 = none); older gifski versions don't know it
    const lossyArgs = lossy > 0 ? ['--lossy-quality', String(Math.max(1, Math.round(100 - lossy * 0.8)))] : [];
    const run = (args) => new Promise((res, rej) => execFile(bin, args, { maxBuffer: 1 << 24 }, (err, _so, se) => (err ? rej(new Error('gifski failed: ' + (se || err.message))) : res())));
    try { await run([...base, ...lossyArgs, ...files]); }
    catch (e) { if (!lossyArgs.length || !/lossy/i.test(e.message)) throw e; await run([...base, ...files]); }
    return await fs.promises.readFile(out);
  } finally { fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {}); }
});
// ------------------------------------------------------------------ downloading posts with yt-dlp
// Uses your system's yt-dlp (sudo pacman -S yt-dlp), or one Director Prime downloads from yt-dlp's GitHub
// releases into its own data folder (and can update). Files go straight into the Inbox.

const { spawn } = require('node:child_process');
const YT_ASSET = process.platform === 'win32' ? 'yt-dlp.exe' : process.platform === 'darwin' ? 'yt-dlp_macos' : 'yt-dlp_linux';
const ownYtdlp = () => path.join(app.getPath('userData'), 'bin', process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
function onPath(name) {
  const dirs = (process.env.PATH || '/usr/bin:/bin').split(path.delimiter).concat(['/usr/bin', '/usr/local/bin', path.join(os.homedir(), '.local', 'bin')]);
  for (const d of dirs) { const f = path.join(d, name); try { fs.accessSync(f, fs.constants.X_OK); return f; } catch { /* next */ } }
  return null;
}
function ytdlpPath() {
  if (prefs.ytdlpPath) { try { fs.accessSync(prefs.ytdlpPath, fs.constants.X_OK); return { path: prefs.ytdlpPath, own: false }; } catch { /* gone */ } }
  const sys = onPath(process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
  if (sys) return { path: sys, own: false };
  try { fs.accessSync(ownYtdlp(), fs.constants.X_OK); return { path: ownYtdlp(), own: true }; } catch { return null; }
}
const runText = (bin, args) => new Promise((res) => execFile(bin, args, { timeout: 15000 }, (err, so) => res(err ? null : String(so).trim())));
ipcMain.handle('dl:status', async () => {
  const y = ytdlpPath();
  return { ytdlp: y?.path || null, own: !!y?.own, version: y ? await runText(y.path, ['--version']) : null, ffmpeg: !!onPath('ffmpeg'), cookies: prefs.dlCookies || '' };
});
ipcMain.handle('dl:set-cookies', (_e, browser) => { prefs.dlCookies = browser || ''; savePrefs(); return true; });
ipcMain.handle('dl:install', async () => {
  // the official standalone build from yt-dlp's GitHub releases
  const url = `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${YT_ASSET}`;
  const r = await net.fetch(url);
  if (!r.ok) throw new Error(`Download failed (${r.status})`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length < 1_000_000) throw new Error('The download looks incomplete.');
  fs.mkdirSync(path.dirname(ownYtdlp()), { recursive: true });
  await writeAtomic(ownYtdlp(), buf);
  fs.chmodSync(ownYtdlp(), 0o755);
  return runText(ownYtdlp(), ['--version']);
});
ipcMain.handle('dl:update', async () => {
  const y = ytdlpPath();
  if (!y) throw new Error('yt-dlp is not installed.');
  if (!y.own) throw new Error('This yt-dlp comes from your system: update it there (sudo pacman -Syu).');
  await new Promise((res, rej) => execFile(y.path, ['-U'], { timeout: 120000 }, (err, so, se) => (err ? rej(new Error(String(se || err.message).slice(-400))) : res(so))));
  return runText(y.path, ['--version']);
});
const jobs = new Map();
ipcMain.handle('dl:start', async (e, id, url) => {
  const y = ytdlpPath();
  if (!y) throw new Error('yt-dlp is not installed.');
  ensureDirs();
  const args = [
    '--newline', '--no-colors', '--no-simulate', '--progress', '--no-mtime', '--no-part',
    '--progress-template', 'download:DPPROG %(progress._percent_str)s',
    '--print', 'after_move:DPFILE %(filepath)s',
    '-f', 'bv*+ba/b', '--merge-output-format', 'mp4', '--playlist-items', '1:20',
    '--trim-filenames', '140',
    '-o', path.join(inboxDir(), '%(extractor_key)s %(uploader_id,uploader,channel|post)s %(id)s.%(ext)s'),
  ];
  if (prefs.dlCookies) args.push('--cookies-from-browser', prefs.dlCookies);
  args.push('--', url);
  const sender = e.sender;
  return new Promise((resolve, reject) => {
    const p = spawn(y.path, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    jobs.set(id, p);
    const files = [], errs = [];
    let item = 0;
    const onLine = (line) => {
      line = line.trim();
      if (!line) return;
      let m;
      if ((m = /^DPFILE (.+)$/.exec(line))) { files.push(m[1]); item++; }
      else if ((m = /DPPROG\s+([\d.]+)%/.exec(line))) { if (!sender.isDestroyed()) sender.send('dl:progress', id, { pct: Number(m[1]), item }); }
      else if (/^ERROR:/.test(line)) errs.push(line.replace(/^ERROR:\s*/, ''));
      else if (/^WARNING:/.test(line)) log('yt-dlp', line);
    };
    for (const st of [p.stdout, p.stderr]) { let buf = ''; st.on('data', (d) => { buf += d; const parts = buf.split(/\r?\n|\r/); buf = parts.pop(); parts.forEach(onLine); }); st.on('end', () => onLine(buf)); }
    p.on('error', (err) => { jobs.delete(id); reject(err); });
    p.on('close', (code, signal) => {
      jobs.delete(id);
      if (signal) return reject(new Error('Cancelled.'));
      if (files.length) return resolve({ files, warnings: errs });
      reject(new Error(errs.join('\n') || `yt-dlp stopped (code ${code}).`));
    });
  });
});
// plain web requests for the light route (X via fxtwitter, Bluesky's API): from here, so no CORS rules apply
const NET_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 DirectorPrime';
const httpsOnly = (u) => { const x = new URL(u); if (x.protocol !== 'https:' && x.protocol !== 'http:') throw new Error('Only web links can be downloaded.'); return x.href; };
ipcMain.handle('net:text', async (_e, url) => {
  const r = await net.fetch(httpsOnly(url), { headers: { 'User-Agent': NET_UA } });
  return { status: r.status, text: await r.text() };
});
const netJobs = new Map();
ipcMain.handle('net:download', async (e, id, url, name) => {
  ensureDirs();
  const ctl = new AbortController();
  netJobs.set(id, ctl);
  const target = uniqueFile(inboxDir(), safeFile(name));
  try {
    const r = await net.fetch(httpsOnly(url), { headers: { 'User-Agent': NET_UA }, signal: ctl.signal });
    if (!r.ok) throw new Error(`The server answered ${r.status}`);
    const total = Number(r.headers.get('content-length')) || 0;
    // the server knows best what it sent (a Tenor "gif" link can be an MP4)
    const ext = { 'video/mp4': '.mp4', 'video/webm': '.webm', 'image/gif': '.gif', 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' }[(r.headers.get('content-type') || '').split(';')[0].trim()];
    const file = ext && path.extname(target).toLowerCase() !== ext ? uniqueFile(inboxDir(), path.basename(target, path.extname(target)) + ext) : target;
    const out = fs.createWriteStream(file);
    let loaded = 0;
    const reader = r.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        loaded += value.length;
        if (!out.write(value)) await new Promise((res) => out.once('drain', res));
        if (total && !e.sender.isDestroyed()) e.sender.send('dl:progress', id, { pct: (loaded / total) * 100, item: 0 });
      }
    } finally { await new Promise((res) => out.end(res)); }
    return { path: file, size: loaded };
  } catch (err) {
    throw new Error(ctl.signal.aborted ? 'Cancelled.' : err.message);
  } finally { netJobs.delete(id); }
});
ipcMain.handle('dl:cancel', (_e, id) => { const p = jobs.get(id); if (p) p.kill('SIGTERM'); netJobs.get(id)?.abort(); return !!p; });

ipcMain.on('clipboard:clear-selection', (e) => { try { clipboard.clear('selection'); } catch { /* not on this platform */ } e.returnValue = true; });
ipcMain.handle('log', (_e, msg) => log('app:', String(msg).slice(0, 2000)));

function uniqueFile(dir, name) {
  const ext = path.extname(name), base = name.slice(0, name.length - ext.length);
  let t = path.join(dir, name);
  for (let i = 2; fs.existsSync(t); i++) t = path.join(dir, `${base} (${i})${ext}`);
  return t;
}
async function writeAtomic(file, data) {
  const tmp = file + '.tmp';
  await fs.promises.writeFile(tmp, data);
  await fs.promises.rename(tmp, file);
}

// ------------------------------------------------------------------ live folders: tell the app when files appear

let watchers = [], watchT = 0;
function restartWatch() {
  for (const w of watchers) try { w.close(); } catch { /* ignore */ }
  watchers = [];
  ensureDirs();
  for (const d of [inboxDir(), exportDir(), ...extraDirs()]) {
    try {
      watchers.push(fs.watch(d, { recursive: true }, (_ev, name) => {
        if (name && !MEDIA.test(String(name))) return;
        clearTimeout(watchT);
        watchT = setTimeout(() => { if (win && !win.isDestroyed()) win.webContents.send('lib:changed'); }, 900);
      }));
    } catch (err) { log('watch failed', d, err.message); }
  }
}

// ------------------------------------------------------------------ media:// — files with Range support, so videos seek

const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', bmp: 'image/bmp', avif: 'image/avif', gif: 'image/gif', mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska' };
async function serveMedia(req) {
  const file = fileOfUrl(req.url);
  if (!file || !allowed(file)) return new Response('Forbidden', { status: 403 });
  let st;
  try { st = await fs.promises.stat(file); } catch { return new Response('Not found', { status: 404 }); }
  const type = MIME[path.extname(file).slice(1).toLowerCase()] || 'application/octet-stream';
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.get('range') || '');
  const head = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-cache' };
  if (range && st.size) {
    let start = range[1] ? Number(range[1]) : st.size - Number(range[2]);
    let end = range[1] && range[2] ? Number(range[2]) : st.size - 1;
    start = Math.max(0, Math.min(start, st.size - 1)); end = Math.max(start, Math.min(end, st.size - 1));
    const body = Readable.toWeb(fs.createReadStream(file, { start, end }));
    return new Response(body, { status: 206, headers: { ...head, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': String(end - start + 1) } });
  }
  return new Response(Readable.toWeb(fs.createReadStream(file)), { status: 200, headers: { ...head, 'Content-Length': String(st.size) } });
}

// ------------------------------------------------------------------ window

let win = null;
function createWindow() {
  const st = prefs.window || { width: 1500, height: 940 };
  win = new BrowserWindow({
    x: st.x, y: st.y, width: st.width || 1500, height: st.height || 940, minWidth: 900, minHeight: 560,
    title: APP_NAME, icon: path.join(ROOT, 'icons', 'icon-512.png'),
    backgroundColor: '#13152C', autoHideMenuBar: true, show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, spellcheck: true },
  });
  if (st.maximized) win.maximize();
  win.once('ready-to-show', () => win.show());
  let flushed = false;
  win.on('close', (e) => {
    try { prefs.window = { ...win.getNormalBounds(), maximized: win.isMaximized() }; savePrefs(); } catch { /* ignore */ }
    if (flushed) return;
    e.preventDefault();
    const done = () => { if (flushed) return; flushed = true; if (!win.isDestroyed()) win.close(); };
    ipcMain.once('app:flushed', done);
    setTimeout(done, 4000);
    win.webContents.send('app:flush');
  });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('app://')) { e.preventDefault(); if (/^https?:/i.test(url)) shell.openExternal(url); } });
  win.webContents.on('console-message', (e, ...old) => {
    const level = e.level ?? old[0], msg = e.message ?? old[1];
    if (level === 'error' || level === 'warning' || level === 3 || level === 2) log('renderer', level, msg);
  });
  win.webContents.on('render-process-gone', (_e, d) => {
    log('RENDERER GONE:', d.reason, d.exitCode);
    if (d.reason !== 'clean-exit') setTimeout(() => { if (!win.isDestroyed()) win.webContents.reload(); }, 300);
  });
  log('start', app.getVersion(), process.versions.electron);
  win.loadURL('app://director/index.html');
}

function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'File', submenu: [
      { label: 'Open Inbox folder', click: () => { ensureDirs(); shell.openPath(inboxDir()); } },
      { label: 'Open Exports folder', click: () => { ensureDirs(); shell.openPath(exportDir()); } },
      { type: 'separator' }, { role: 'quit' }] },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: 'View', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    { label: 'Help', submenu: [{ label: 'Project page', click: () => shell.openExternal('https://github.com/MithralDream22/Director-Prime') }, { label: 'Show log file', click: () => shell.showItemInFolder(logFile()) }] },
  ]));
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

app.whenReady().then(() => {
  loadPrefs();
  protocol.handle('app', async (req) => {
    const url = new URL(req.url);
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    const file = path.normalize(path.join(ROOT, rel));
    if (!file.startsWith(ROOT + path.sep)) return new Response('Forbidden', { status: 403 });
    try {
      const data = await fs.promises.readFile(file);
      const ext = path.extname(file).slice(1).toLowerCase();
      const type = { html: 'text/html', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', png: 'image/png', woff2: 'font/woff2', json: 'application/json' }[ext] || 'application/octet-stream';
      return new Response(data, { headers: { 'Content-Type': type } });
    } catch { return new Response('Not found', { status: 404 }); }
  });
  protocol.handle('media', serveMedia);
  buildMenu();
  createWindow();
  restartWatch();
});

app.on('window-all-closed', () => { fpSave(); app.quit(); });
