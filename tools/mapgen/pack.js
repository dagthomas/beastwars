// Packs a compiled Beastwars map into a self-contained .pk3: the BSP (and
// AAS), the shader blocks it uses, and every image those shaders (or plain
// textures) reference, pulled from the OpenArena packs q3edit compiles with.
//
//   node tools/mapgen/pack.js <name> <dir with maps/<name>.bsp> <out.pk3> [assets dir]
//
// The assets dir holds OpenArena's pak0.pk3 / pak4-textures.pk3 (default:
// ../q3edit/public/openarena next to this repo).

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { Pk3 } from '../../server/pk3.js';
import { parseBsp } from '../../server/bsp.js';

const here = path.dirname(fileURLToPath(import.meta.url));

// ------------------------------------------------------------ shader scripts

// name (lower case) -> shader block text, from every scripts/*.shader in the paks
function loadShaderBlocks(paks) {
  const blocks = new Map();
  for (const pak of paks) {
    for (const f of pak.list('scripts/', '.shader')) {
      for (const [k, v] of parseShaderText(pak.read(f).toString('latin1'))) if (!blocks.has(k)) blocks.set(k, v);
    }
  }
  return blocks;
}

// shader script text -> Map(lower-case name -> block text)
function parseShaderText(raw) {
  const out = new Map();
  const text = raw.replace(/\/\/[^\n]*/g, '');
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf('{', i);
    if (open < 0) break;
    const name = text.slice(i, open).trim().split(/\s+/).pop();
    let depth = 0, j = open;
    for (; j < text.length; j++) {
      if (text[j] === '{') depth++;
      else if (text[j] === '}' && --depth === 0) break;
    }
    if (name && !out.has(name.toLowerCase())) out.set(name.toLowerCase(), `${name}\n${text.slice(open, j + 1)}\n`);
    i = j + 1;
  }
  return out;
}

// image paths a shader block references (stages, editor/light images, sky boxes)
function shaderImages(block) {
  const out = new Set();
  for (const m of block.matchAll(/^\s*(?:map|clampmap|qer_editorimage|q3map_lightimage)\s+(\S+)/gim)) if (!m[1].startsWith('$')) out.add(m[1]);
  for (const m of block.matchAll(/^\s*animmap\s+[\d.]+\s+([^\n]+)/gim)) m[1].trim().split(/\s+/).forEach((p) => out.add(p));
  for (const m of block.matchAll(/^\s*skyparms\s+(\S+)/gim)) {
    if (m[1] !== '-') for (const s of ['rt', 'lf', 'bk', 'ft', 'up', 'dn']) out.add(`${m[1]}_${s}`);
  }
  return out;
}

// ------------------------------------------------------------ zip writer

function zip(files) {
  const locals = [], central = [];
  let offset = 0;
  for (const [name, data] of files) {
    const nameBuf = Buffer.from(name, 'latin1');
    const packed = zlib.deflateRawSync(data, { level: 9 });
    const stored = packed.length >= data.length;
    const body = stored ? data : packed;
    const crc = zlib.crc32(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(stored ? 0 : 8, 8);
    head.writeUInt32LE(crc, 14); head.writeUInt32LE(body.length, 18); head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(nameBuf.length, 26);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(20, 4); dir.writeUInt16LE(20, 6); dir.writeUInt16LE(stored ? 0 : 8, 10);
    dir.writeUInt32LE(crc, 16); dir.writeUInt32LE(body.length, 20); dir.writeUInt32LE(data.length, 24);
    dir.writeUInt16LE(nameBuf.length, 28); dir.writeUInt32LE(offset, 42);
    locals.push(head, nameBuf, body);
    central.push(dir, nameBuf);
    offset += 30 + nameBuf.length + body.length;
  }
  const cdSize = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cdSize, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...central, end]);
}

// ------------------------------------------------------------ pack

export function packMap({ name, buildDir, out, assetsDir = path.resolve(here, '../../../q3edit/public/openarena'), extra = [], shaders = '' }) {
  const paks = ['pak0.pk3', 'pak4-textures.pk3'].map((f) => new Pk3(path.join(assetsDir, f)));
  const find = (p) => {
    const base = p.replace(/\.(tga|jpg|png)$/i, '');
    for (const ext of ['.tga', '.jpg', '.png']) for (const pak of paks) if (pak.has(base + ext)) return [pak.entries.get((base + ext).toLowerCase()).name, pak.read(base + ext)];
    return null;
  };
  const bspFile = path.join(buildDir, 'maps', `${name}.bsp`);
  const bspBuf = fs.readFileSync(bspFile);
  const bsp = parseBsp(bspBuf);
  const blocks = loadShaderBlocks(paks);
  // the map's own shaders (e.g. fading lamps) win over the packs'
  for (const [k, v] of parseShaderText(shaders)) blocks.set(k, v);
  const files = new Map([[`maps/${name}.bsp`, bspBuf]]);
  const aas = path.join(buildDir, 'maps', `${name}.aas`);
  if (fs.existsSync(aas)) files.set(`maps/${name}.aas`, fs.readFileSync(aas));
  const script = [], missing = [];
  const addImage = (p) => {
    const hit = find(p);
    if (hit) files.set(hit[0], hit[1]); else missing.push(p);
  };
  const names = new Set([...bsp.shaders.map((s) => s.name), ...extra]);
  for (const s of names) {
    const key = s.toLowerCase();
    if (key === 'noshader' || key.startsWith('common/')) continue;
    const block = blocks.get(key);
    if (block) { script.push(block); for (const img of shaderImages(block)) addImage(img); } else addImage(s);
  }
  // flare shaders referenced by lamps are engine sprites; nothing to ship
  if (script.length) files.set(`scripts/${name}.shader`, Buffer.from(`// shaders used by ${name} (from OpenArena, GPLv2)\n\n${script.join('\n')}`, 'latin1'));
  const buf = zip([...files]);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, buf);
  return { files: files.size, bytes: buf.length, shaders: script.length, missing: missing.filter((m) => !/flare/i.test(m)) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [name, buildDir, out, assetsDir] = process.argv.slice(2);
  console.log(packMap({ name, buildDir, out, assetsDir }));
}
