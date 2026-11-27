// Copy CPMA's alternative item layouts (maps/*.map entity files inside the
// CPMA pk3, e.g. cpm13a.map for the cpm13 BSP) into maps/layouts/, for the
// Q3 maps this server hosts. Each becomes an extra entry in the map list.
//   node scripts/import-cpma-layouts.js <path to z-cpma-pak*.pk3> [--all]
import fs from 'node:fs';
import path from 'node:path';
import { Pk3 } from '../server/pk3.js';
import { mapDirs } from '../server/maplib.js';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')), '..');
const [src, flag] = process.argv.slice(2);
if (!src) { console.error('usage: node scripts/import-cpma-layouts.js <cpma pk3> [--all]'); process.exit(1); }

// BSP names we host
const hosted = new Set();
for (const d of mapDirs(root)) {
  for (const f of fs.readdirSync(d)) {
    if (!/\.pk3$/i.test(f)) continue;
    try { for (const b of new Pk3(path.join(d, f)).list('maps/', '.bsp')) hosted.add(path.basename(b, '.bsp').toLowerCase()); } catch { /* skip */ }
  }
}

const out = path.join(root, 'maps', 'layouts');
fs.mkdirSync(out, { recursive: true });
const pak = new Pk3(src);
let n = 0;
for (const name of pak.list('maps/', '.map')) {
  const text = pak.read(name).toString('latin1');
  // the first line names the BSP it belongs to: // "cpm13" ...
  const bsp = /^\s*\/\/\s*"([^"]+)"/.exec(text)?.[1]?.toLowerCase();
  if (!bsp || (flag !== '--all' && !hosted.has(bsp))) continue;
  fs.writeFileSync(path.join(out, path.basename(name).toLowerCase()), text);
  console.log(`${path.basename(name)} -> ${bsp}`);
  n++;
}
console.log(`${n} layout(s) in ${out}`);
