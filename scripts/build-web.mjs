// Copies the app into www/ for the Android build (Capacitor). The app itself needs no bundling.
import { cpSync, rmSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
const out = 'www';
rmSync(out, { recursive: true, force: true });
mkdirSync(out);
for (const d of ["css", "js", "vendor", "fonts", "icons"]) cpSync(d, `${out}/${d}`, { recursive: true });
cpSync('node_modules/@capacitor/core/dist/capacitor.js', `${out}/capacitor.js`);
const html = readFileSync('index.html', 'utf8')
  .replace('<script type="module" src="js/main.js"></script>', '<script src="capacitor.js"></script>\n  <script type="module" src="js/main.js"></script>')
  .replace('content="width=device-width, initial-scale=1"', 'content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover"');
writeFileSync(`${out}/index.html`, html);
console.log('www/ ready');
