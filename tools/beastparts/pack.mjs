// Packs the GLBs Blender writes (build.py: beastparts.glb, guns.glb; the
// Meshy / cleaned items: item_*.glb) for the download, in place:
//   node tools/beastparts/pack.mjs [file.glb ...]   (none: every client/models/*.glb)
// - positions: 16-bit integers, per mesh, its node's scale and offset turning
//   them back (KHR_mesh_quantization); a step is 1/65534 of the mesh's size
// - normals: 16-bit normalized; uvs (all in 0..1): 16-bit unsigned normalized
// - indices and positions: meshopt-coded (EXT_meshopt_compression) on top.
//   The server brotlis .glb files: the normals and uvs pack smaller through
//   brotli alone, so they stay plain.
// render/beastmesh.js (readParts) decodes it back into the same float
// attributes; a file that's already packed is left alone. The sculpted
// beasts' slots move out of beastparts.glb into beastbody.glb (SPLIT below).
// Blender's exports run it (lib.export_glb and the item scripts); needs the
// meshoptimizer dev dependency (npm install).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MeshoptEncoder } from 'meshoptimizer';

const N = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const FLOAT = 5126, SHORT = 5122, USHORT = 5123, UINT = 5125;
const MO = 'EXT_meshopt_compression', Q = 'KHR_mesh_quantization';

function readGlb(file) {
  const buf = fs.readFileSync(file);
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error(`${file}: not a GLB`);
  const jsonLen = buf.readUInt32LE(12);
  const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
  const bin = buf.subarray(20 + jsonLen + 8, 20 + jsonLen + 8 + buf.readUInt32LE(20 + jsonLen));
  return { json, bin };
}

function writeGlb(file, json, bin) {
  const pad = (b, fill) => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4, fill)]);
  const j = pad(Buffer.from(JSON.stringify(json)), 0x20), b = pad(bin, 0);
  const head = Buffer.alloc(12), jh = Buffer.alloc(8), bh = Buffer.alloc(8);
  head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + j.length + 8 + b.length, 8);
  jh.writeUInt32LE(j.length, 0); jh.writeUInt32LE(0x4e4f534a, 4);
  bh.writeUInt32LE(b.length, 0); bh.writeUInt32LE(0x004e4942, 4);
  fs.writeFileSync(file, Buffer.concat([head, jh, j, bh, b]));
}

// an accessor's values (floats or integers), tightly packed
function values(json, bin, i) {
  const a = json.accessors[i], v = json.bufferViews[a.bufferView], n = N[a.type];
  const T = { [FLOAT]: Float32Array, [UINT]: Uint32Array, [USHORT]: Uint16Array }[a.componentType];
  if (!T || a.normalized || a.sparse) throw new Error(`accessor ${i}: unexpected type ${a.componentType}`);
  const size = n * T.BYTES_PER_ELEMENT, stride = v.byteStride || size, off = (v.byteOffset || 0) + (a.byteOffset || 0);
  if (stride === size) return new T(bin.buffer.slice(bin.byteOffset + off, bin.byteOffset + off + a.count * size));
  const out = new T(a.count * n);
  for (let k = 0; k < a.count; k++) out.set(new T(bin.buffer.slice(bin.byteOffset + off + k * stride, bin.byteOffset + off + k * stride + size)), k * n);
  return out;
}

// The pieces a file's nodes go to instead of it, by name: the sculpted
// beasts' own slots (render/beastmesh.js BEAST_SLOT) out of beastparts.glb
// into beastbody.glb, which the game only loads while the sculpted beasts
// are on; the gear and the anchors' pieces stay
const SPLIT = { 'beastparts.glb': [['beastbody.glb', /^(body|arm|leg|hand|foot|tail|head|ears|neck|skin)\|/]] };

// json keeping only the nodes keep(node) picks (and their meshes and
// accessors; the materials stay as they were)
function subset(src, keep) {
  const json = structuredClone(src);
  const meshMap = new Map(), accMap = new Map(), nodeMap = new Map();
  json.nodes = src.nodes.filter((n, i) => keep(n) && nodeMap.set(i, nodeMap.size)).map((n) => ({ ...n }));
  if (json.nodes.some((n) => n.children?.length)) throw new Error('splitting nested nodes is not handled');
  json.meshes = [];
  for (const n of json.nodes) {
    if (n.mesh == null) continue;
    if (!meshMap.has(n.mesh)) {
      const mesh = structuredClone(src.meshes[n.mesh]);
      const acc = (i) => (accMap.has(i) ? accMap.get(i) : (accMap.set(i, accMap.size), accMap.size - 1));
      for (const p of mesh.primitives) {
        for (const k of Object.keys(p.attributes)) p.attributes[k] = acc(p.attributes[k]);
        if (p.indices != null) p.indices = acc(p.indices);
      }
      meshMap.set(n.mesh, json.meshes.push(mesh) - 1);
    }
    n.mesh = meshMap.get(n.mesh);
  }
  json.accessors = [...accMap.keys()].map((i) => json.accessors[i]);
  for (const sc of json.scenes || []) sc.nodes = (sc.nodes || []).filter((i) => nodeMap.has(i)).map((i) => nodeMap.get(i));
  return json;
}

// -> [{ file, before, after }] (the files written), or null: packed already
export function packGlb(file) {
  const { json, bin } = readGlb(file);
  if (json.extensionsUsed?.includes(MO) || json.extensionsUsed?.includes(Q)) return null;
  const before = fs.statSync(file).size;
  const out = [];
  const write = (to, j) => {
    const packed = pack(j, bin, to);
    writeGlb(to, packed.json, packed.bin);
    out.push({ file: to, before: to === file ? before : 0, after: fs.statSync(to).size });
  };
  const split = SPLIT[path.basename(file)] || [];
  for (const [name, re] of split) write(path.join(path.dirname(file), name), subset(json, (n) => re.test(n.name || '')));
  write(file, split.length ? subset(json, (n) => !split.some(([, re]) => re.test(n.name || ''))) : json);
  return out;
}

// what each accessor is (a mesh's POSITION / NORMAL / TEXCOORD_n, or
// 'indices') and which mesh it belongs to
function roles(json, file) {
  const role = new Map(), meshOf = new Map();
  for (const [m, mesh] of json.meshes.entries()) {
    for (const p of mesh.primitives) {
      for (const [k, i] of Object.entries(p.attributes)) {
        if (role.has(i) && meshOf.get(i) !== m) throw new Error(`${file}: accessor ${i} shared between meshes`);
        role.set(i, k);
        meshOf.set(i, m);
      }
      if (p.indices != null) role.set(p.indices, 'indices');
    }
  }
  return { role, meshOf };
}

// each mesh's 16-bit step and middle, from its bounds: its node carries them
// (scale, translation), so the node may have no transform of its own
function quantize(json, file) {
  const quant = json.meshes.map((mesh) => {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const p of mesh.primitives) {
      const a = json.accessors[p.attributes.POSITION];
      for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], a.min[c]); hi[c] = Math.max(hi[c], a.max[c]); }
    }
    const ext = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 1;
    return { s: ext / 65534, t: lo.map((l, c) => (l + hi[c]) / 2) };
  });
  for (const node of json.nodes || []) {
    if (node.mesh == null) continue;
    if (node.matrix || node.rotation || node.scale || node.translation || node.children?.length) throw new Error(`${file}: node ${node.name} has a transform`);
    const { s, t } = quant[node.mesh];
    node.translation = t;
    node.scale = [s, s, s];
  }
  return quant;
}

// The binary chunk: a buffer view per accessor, raw (buffer 0) or
// meshopt-coded (its uncompressed fallback in buffer 1, which has no data)
class Views {
  views = [];
  chunks = [];
  binLen = 0;
  fallbackLen = 0;
  add(bytes, { stride, target, mode, count }) {
    const align4 = (x) => (x + 3) & ~3;
    const view = { buffer: 0, byteLength: bytes.length };
    if (target) view.target = target;
    if (stride && target === 34962) view.byteStride = stride;
    if (mode) {
      const coded = MeshoptEncoder.encodeGltfBuffer(bytes, count, stride, mode, 0);
      Object.assign(view, { buffer: 1, byteOffset: this.fallbackLen });
      this.fallbackLen = align4(this.fallbackLen + bytes.length);
      view.extensions = { [MO]: { buffer: 0, byteOffset: this.binLen, byteLength: coded.length, byteStride: stride, mode, count } };
      bytes = coded;
    } else view.byteOffset = this.binLen;
    this.chunks.push(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), Buffer.alloc(align4(bytes.length) - bytes.length));
    this.binLen = align4(this.binLen + bytes.length);
    return this.views.push(view) - 1;
  }
}

// accessor a (values src, role r) re-encoded into views -> its buffer view
const bytesOf = (arr) => new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
function encode(a, r, src, q, views) {
  if (r === 'POSITION') {
    const out = new Int16Array(a.count * 4); // (padded to 8 bytes a vertex)
    const lo = [32767, 32767, 32767], hi = [-32767, -32767, -32767];
    for (let k = 0; k < a.count; k++) {
      for (let c = 0; c < 3; c++) {
        const x = Math.round((src[k * 3 + c] - q.t[c]) / q.s);
        out[k * 4 + c] = x;
        lo[c] = Math.min(lo[c], x);
        hi[c] = Math.max(hi[c], x);
      }
    }
    Object.assign(a, { componentType: SHORT, min: lo, max: hi });
    return views.add(bytesOf(out), { stride: 8, target: 34962, mode: 'ATTRIBUTES', count: a.count });
  }
  if (r === 'NORMAL') {
    const out = new Int16Array(a.count * 4);
    for (let k = 0; k < a.count; k++) for (let c = 0; c < 3; c++) out[k * 4 + c] = Math.round(Math.max(-1, Math.min(1, src[k * 3 + c])) * 32767);
    Object.assign(a, { componentType: SHORT, normalized: true, min: undefined, max: undefined });
    return views.add(bytesOf(out), { stride: 8, target: 34962 });
  }
  if (r?.startsWith('TEXCOORD_') && src.every((x) => x >= 0 && x <= 1)) {
    const out = Uint16Array.from(src, (x) => Math.round(x * 65535));
    Object.assign(a, { componentType: USHORT, normalized: true, min: undefined, max: undefined });
    return views.add(bytesOf(out), { stride: 4, target: 34962 });
  }
  if (r === 'indices' && a.count % 3 === 0) return views.add(bytesOf(src), { stride: src.BYTES_PER_ELEMENT, target: 34963, mode: 'TRIANGLES', count: a.count });
  // (anything else as it was)
  return views.add(bytesOf(src), { stride: N[a.type] * src.BYTES_PER_ELEMENT, target: r === 'indices' ? 34963 : r ? 34962 : undefined });
}

function pack(json, bin, file) {
  if (json.images?.length) throw new Error(`${file}: has images (not handled)`);
  const { role, meshOf } = roles(json, file);
  const quant = quantize(json, file);
  const views = new Views();
  json.accessors.forEach((a, i) => {
    const src = values(json, bin, i);
    delete a.byteOffset;
    a.bufferView = encode(a, role.get(i), src, quant[meshOf.get(i)], views);
  });
  json.bufferViews = views.views;
  json.buffers = [{ byteLength: views.binLen }];
  if (views.fallbackLen) json.buffers.push({ byteLength: views.fallbackLen, extensions: { [MO]: { fallback: true } } });
  json.extensionsUsed = [...new Set([...(json.extensionsUsed || []), MO, Q])];
  json.extensionsRequired = [...new Set([...(json.extensionsRequired || []), MO, Q])];
  return { json, bin: Buffer.concat(views.chunks) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await MeshoptEncoder.ready;
  const models = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../client/models');
  const files = process.argv.length > 2 ? process.argv.slice(2) : fs.readdirSync(models).filter((f) => f.endsWith('.glb')).map((f) => path.join(models, f));
  for (const f of files) {
    const r = packGlb(f);
    if (!r) console.log(path.basename(f), 'packed already');
    for (const { file, before, after } of r || []) console.log(path.basename(file), before ? `${before} -> ${after} bytes` : `${after} bytes (split off)`);
  }
}
