// The service worker's PRECACHE (client/sw.js) against the client's import
// graph: every module a solo game can load (main.js's static imports, the
// workers and worklet it starts, and what it imports on demand) is
// precached, so the game still starts offline after a first visit; and
// every precached path is a real file. Also the page's boot-fetch preloads
// (tools/bootpreload.mjs) are files that exist.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { moduleGraph } from '../server/preload.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
// as server/app.js serves them
const MOUNTS = [
  ['/vendor/three/', path.join(ROOT, 'node_modules/three/build')],
  ['/vendor/three-addons/', path.join(ROOT, 'node_modules/three/examples/jsm')],
  ['/vendor/fonts/', path.join(ROOT, 'node_modules/@fontsource')],
  ['/shared/', path.join(ROOT, 'shared')],
  ['/', path.join(ROOT, 'client')],
];
const toFile = (url) => {
  if (url === '/') url = '/index.html';
  for (const [prefix, dir] of MOUNTS) if (url.startsWith(prefix)) return path.join(dir, url.slice(prefix.length));
  return null;
};
const html = fs.readFileSync(path.join(ROOT, 'client/index.html'), 'utf8');
const importMap = JSON.parse(html.match(/<script type="importmap">([\s\S]*?)<\/script>/)[1]).imports;

function precache() {
  const src = fs.readFileSync(path.join(ROOT, 'client/sw.js'), 'utf8');
  return new Function(`return ${src.match(/const PRECACHE = (\[[\s\S]*?\n\]);/)[1]}`)();
}

// main.js's graph and, from every module in it, the workers, worklets and
// dynamic imports it starts (new URL('./x.js', import.meta.url), import('./x.js')), recursively
function everyModule() {
  const all = new Set(), entries = ['/main.js'];
  const LATE = /new URL\(\s*['"]([^'"]+\.js)['"]\s*,\s*import\.meta\.url\s*\)|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;
  while (entries.length) {
    const entry = entries.pop();
    if (all.has(entry)) continue;
    for (const url of [entry, ...moduleGraph(MOUNTS, importMap, entry)]) {
      if (all.has(url) && url !== entry) continue;
      all.add(url);
      const file = toFile(url);
      if (!file?.endsWith('.js') || !fs.existsSync(file)) continue;
      for (const m of fs.readFileSync(file, 'utf8').matchAll(LATE)) entries.push(new URL(m[1] || m[2], 'http://x' + url).pathname);
    }
  }
  return [...all];
}

test('every module a solo game loads is in the service worker PRECACHE', () => {
  const cached = new Set(precache());
  const modules = everyModule();
  assert.ok(modules.length > 50 && modules.includes('/local/worker.js') && modules.includes('/mouse/panel.js'), 'the graph walk found the game');
  const missing = modules.filter((u) => !cached.has(u));
  assert.deepEqual(missing, [], `add these to PRECACHE in client/sw.js (offline play needs them): ${missing.join(' ')}`);
});

test('every PRECACHE entry is a file the server has', () => {
  const gone = precache().filter((u) => !fs.existsSync(toFile(u) ?? ''));
  assert.deepEqual(gone, [], `PRECACHE lists files that aren't there: ${gone.join(' ')}`);
});

test("the page's boot-fetch preloads are files the server has", () => {
  const hrefs = [...html.matchAll(/<link rel="preload" href="([^"]+)" as="fetch"/g)].map((m) => m[1]);
  const gone = hrefs.filter((u) => !fs.existsSync(toFile(u) ?? ''));
  assert.deepEqual(gone, [], `preloaded but not there (run node tools/bootpreload.mjs): ${gone.join(' ')}`);
});
