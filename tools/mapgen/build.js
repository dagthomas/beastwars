// Builds a Beastwars arena through the q3edit live MCP bridge.
//
//   node tools/mapgen/build.js beastwars1on1_1 [--session <id>] [--no-compile] [--shots <dir>]
//
// Needs the q3edit bridge (`npm run bridge` in the q3edit checkout, MCP at
// http://127.0.0.1:8765/mcp) with a Q3Edit tab connected. The map module
// (tools/mapgen/maps/<name>.js) builds an Arena; this sends its operations,
// runs q3edit's gameplay and route lints, captures editor views, saves the
// editable .map to tools/mapgen/src/, compiles it (BSP, VIS, LIGHT, AAS) and
// packs maps/<name>.pk3.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { packMap } from './pack.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const q3edit = process.env.Q3EDIT_DIR || path.resolve(root, '../q3edit');
const req = (m) => import(pathToFileURL(path.join(q3edit, 'node_modules', m)).href);

const args = process.argv.slice(2);
const name = args[0];
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const flag = (k) => args.includes(k);

const { Client } = await req('@modelcontextprotocol/sdk/dist/esm/client/index.js');
const { StreamableHTTPClientTransport } = await req('@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js');
const client = new Client({ name: 'beastwars-mapgen', version: '1.0.0' });
await client.connect(new StreamableHTTPClientTransport(new URL(process.env.Q3EDIT_MCP || 'http://127.0.0.1:8765/mcp')));
const sessionId = opt('--session');
const call = async (tool, a = {}, images) => {
  const r = await client.callTool({ name: tool, arguments: sessionId ? { sessionId, ...a } : a }, undefined, { timeout: 1200000 });
  if (r.isError) throw new Error(`${tool}: ${(r.content || []).map((c) => c.text).join('\n').slice(0, 3000)}`);
  const imgs = (r.content || []).filter((c) => c.type === 'image');
  if (images) imgs.forEach((im, k) => fs.writeFileSync(`${images}${imgs.length > 1 ? `_${k}` : ''}.png`, Buffer.from(im.data, 'base64')));
  return r.structuredContent ?? JSON.parse(r.content.find((c) => c.type === 'text')?.text ?? 'null');
};

const { default: make } = await import(pathToFileURL(path.join(here, 'maps', `${name}.js`)).href);
const arena = make();
const ops = arena.operations();
console.log(`${name}: ${ops.length} operations`);
for (const e of arena.embedded()) console.log('  ! embedded:', e);

// Structural shell brushes must be opaque: a see-through material (surfaceparm
// trans / nonsolid, e.g. grates and some trims) makes its brush translucent and
// the world leaks. Swap those for the theme's opaque material on the shell.
{
  const seeThrough = new Map();
  const clear = async (tex) => {
    if (!seeThrough.has(tex)) {
      const r = await call('texture_inspect', { name: tex }).catch(() => null);
      const sem = r?.shaderMetadata?.semantics;
      seeThrough.set(tex, !!sem && (sem.transparent || sem.nonsolid) && !sem.sky);
    }
    return seeThrough.get(tex);
  };
  const fallback = { top: arena.theme.floor, bottom: arena.theme.ceiling, sides: arena.theme.wall };
  const swapped = new Set();
  for (const op of ops) {
    if (op.type !== 'create_box' || op.id || !op.textures) continue; // shell boxes carry no id
    for (const slot of ['top', 'bottom', 'sides']) {
      const tex = op.textures[slot];
      if (tex && tex !== 'common/caulk' && await clear(tex)) { swapped.add(tex); op.textures[slot] = fallback[slot]; }
    }
  }
  if (swapped.size) console.log('  ! see-through materials kept off the shell:', [...swapped].join(', '));
}

let rev = (await call('map_status')).snapshot.revision;
await call('map_new', {
  expectedRevision: rev, template: 'empty', fileName: `${name}.map`,
  worldspawnProperties: { message: arena.title, ...arena.worldspawn },
});
rev = (await call('map_status')).snapshot.revision;

// batches of up to 120 operations; detail brushes are classified per batch
// (an operation that refers to an earlier one by alias stays in its batch)
const batches = [];
for (const op of ops) {
  const dependent = op.parent || op.type === 'chamfer_brushes' || op.type === 'set_brush_classification';
  if (!batches.length || (batches[batches.length - 1].length >= 110 && !dependent)) batches.push([]);
  batches[batches.length - 1].push(op);
}
for (const [k, batch] of batches.entries()) {
  const detail = batch.filter((o) => arena.detailIds.has(o.id)).map((o) => `@${o.id}`);
  const operations = detail.length ? [...batch, { type: 'set_brush_classification', targets: detail, classification: 'detail' }] : batch;
  const r = await call('map_apply', { expectedRevision: rev, label: `${name} ${k + 1}`, operations, responseDetail: 'compact' });
  rev = r.revision;
}
const status = (await call('map_status')).snapshot;
console.log('map:', JSON.stringify({ entities: status.mapInfo.entities, brushes: status.mapInfo.brushes, diagnostics: status.mapInfo.diagnostics }));

const gl = await call('map_gameplay_lint');
const gi = gl.issues || [];
console.log(`gameplay lint: ${gi.length} issue(s)`);
for (const i of gi.slice(0, 20)) console.log('  -', i.code || i.category, i.message?.slice(0, 160), (i.refs || []).slice(0, 3).join(','));
const rl = await call('map_route_lint', { responseDetail: 'issuesOnly' });
const ri = rl.issues || [];
console.log(`route lint: ${ri.length} issue(s)`, rl.summary ? JSON.stringify(rl.summary).slice(0, 400) : '');
for (const i of ri.slice(0, 20)) console.log('  -', i.code || i.category, i.message?.slice(0, 200));

const shots = opt('--shots');
if (shots) {
  fs.mkdirSync(shots, { recursive: true });
  await call('editor_capture', { mode: 'top', width: 1400, height: 1400, hideSkyBrushes: true, showEntityLabels: true, layoutOverlay: true }, path.join(shots, `${name}_top`));
  await call('editor_review', { width: 1000, height: 700, hideSkyBrushes: true }, path.join(shots, `${name}_review`));
}

const src = path.join(here, 'src', `${name}.map`);
const buildDir = path.join(root, 'cache', 'mapgen');
fs.mkdirSync(path.dirname(src), { recursive: true });
fs.mkdirSync(path.join(buildDir, 'maps'), { recursive: true });
if (flag('--no-compile')) {
  await call('map_save', { path: src });
} else {
  const t = Date.now();
  const r = await call('map_save_and_compile', {
    expectedRevision: rev, path: src, quality: 'full', artifactPath: path.join(buildDir, 'maps', `${name}.bsp`),
  });
  const c = r.compile;
  console.log(`compile: ${c.success ? 'ok' : 'FAILED'} in ${((Date.now() - t) / 1000).toFixed(1)} s, leaked=${c.leaked}, stages=${JSON.stringify(c.stages)}, bsp=${c.bspBytes} aas=${c.aasBytes}`);
  for (const d of (c.diagnostics || []).filter((x) => x.severity !== 'info').slice(0, 15)) console.log('  -', d.severity, d.code, d.message.slice(0, 200));
  if (!c.success || c.leaked) process.exitCode = 1;
  else console.log('pack:', JSON.stringify(packMap({ name, buildDir, out: path.join(root, 'maps', `${name}.pk3`), shaders: [...arena.shaders.values()].join('\n') })));
}
await client.close();
