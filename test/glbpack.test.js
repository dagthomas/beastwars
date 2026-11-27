// The models' download packing (tools/beastparts/pack.mjs) read back by the
// game's reader (client/render/beastmesh.js readParts): the same pieces,
// regions and triangles, the attributes within their 16-bit steps; the
// sculpted beasts' own pieces split off beastparts.glb into beastbody.glb.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MeshoptEncoder } from 'meshoptimizer';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { packGlb } from '../tools/beastparts/pack.mjs';
import { readParts } from '../client/render/beastmesh.js';

// a GLB as Blender writes it: float attributes, 16-bit indices, a node per piece
function glb(pieces) {
  const json = { asset: { version: '2.0' }, scenes: [{ nodes: [] }], nodes: [], meshes: [], accessors: [], bufferViews: [], materials: [{ name: 'region:fur' }, { name: 'region:claw' }] };
  const bins = [];
  let off = 0;
  const add = (arr, type, target, minmax) => {
    json.bufferViews.push({ buffer: 0, byteOffset: off, byteLength: arr.byteLength, target });
    const n = { SCALAR: 1, VEC2: 2, VEC3: 3 }[type];
    const a = { bufferView: json.bufferViews.length - 1, componentType: arr instanceof Float32Array ? 5126 : 5123, count: arr.length / n, type };
    if (minmax) {
      a.min = [0, 1, 2].map((c) => Math.min(...arr.filter((_, i) => i % 3 === c)));
      a.max = [0, 1, 2].map((c) => Math.max(...arr.filter((_, i) => i % 3 === c)));
    }
    json.accessors.push(a);
    const b = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
    bins.push(b, Buffer.alloc((4 - (b.length % 4)) % 4));
    off += b.length + ((4 - (b.length % 4)) % 4);
    return json.accessors.length - 1;
  };
  for (const { name, prims } of pieces) {
    json.meshes.push({ primitives: prims.map((p) => ({
      material: p.material,
      attributes: { POSITION: add(p.pos, 'VEC3', 34962, true), NORMAL: add(p.nrm, 'VEC3', 34962), TEXCOORD_0: add(p.uv, 'VEC2', 34962), TEXCOORD_1: add(p.uv1, 'VEC2', 34962) },
      indices: add(p.idx, 'SCALAR', 34963),
    })) });
    json.scenes[0].nodes.push(json.nodes.push({ name, mesh: json.meshes.length - 1 }) - 1);
  }
  json.buffers = [{ byteLength: off }];
  const pad = (b, f) => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4, f)]);
  const j = pad(Buffer.from(JSON.stringify(json)), 0x20), bin = Buffer.concat(bins);
  const h = Buffer.alloc(28);
  h.writeUInt32LE(0x46546c67, 0); h.writeUInt32LE(2, 4); h.writeUInt32LE(28 + j.length + 8 + bin.length, 8);
  h.writeUInt32LE(j.length, 12); h.writeUInt32LE(0x4e4f534a, 16);
  const bh = Buffer.alloc(8);
  bh.writeUInt32LE(bin.length, 0); bh.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([h.subarray(0, 20), j, bh, bin]);
}

// a random piece: a strip of n vertices, its own size and place
function prim(n, scale, shift, material, seed) {
  let s = seed;
  const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const pos = new Float32Array(n * 3).map((_, i) => (r() - 0.5) * scale + shift[i % 3]);
  const nrm = new Float32Array(n * 3);
  for (let v = 0; v < n; v++) {
    const x = r() - 0.5, y = r() - 0.5, z = r() - 0.5, l = Math.hypot(x, y, z) || 1;
    nrm.set([x / l, y / l, z / l], v * 3);
  }
  const uv = new Float32Array(n * 2).map(r), uv1 = new Float32Array(n * 2).map(r);
  const idx = new Uint16Array((n - 2) * 3);
  for (let t = 0; t < n - 2; t++) idx.set(t % 2 ? [t, t + 2, t + 1] : [t, t + 1, t + 2], t * 3);
  return { pos, nrm, uv, uv1, idx, material };
}

const ab = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
const maxDiff = (a, b) => a.reduce((m, x, i) => Math.max(m, Math.abs(x - b[i])), 0);

test('packed models read back as the pieces Blender wrote', async () => {
  await MeshoptEncoder.ready;
  await MeshoptDecoder.ready;
  const pieces = [
    { name: 'gear|mech|knee|L', prims: [prim(40, 6, [1, 2, 3], 0, 7), prim(25, 2, [-4, 0, 1], 1, 11)] },
    { name: 'arm|slim|fore|L', prims: [prim(60, 30, [0, 10, -5], 0, 13)] },
  ];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-pack-'));
  try {
    const file = path.join(dir, 'beastparts.glb');
    const raw = glb(pieces);
    fs.writeFileSync(file, raw);
    const plain = readParts(ab(raw)); // (an unpacked export reads as before)
    const written = packGlb(file);
    assert.deepEqual(written.map((w) => path.basename(w.file)).sort(), ['beastbody.glb', 'beastparts.glb']);
    assert.ok(fs.statSync(file).size < raw.length);
    assert.equal(packGlb(file), null, 'packing twice leaves it alone');
    const parts = readParts(ab(fs.readFileSync(file)));
    const body = readParts(ab(fs.readFileSync(path.join(dir, 'beastbody.glb'))));
    assert.deepEqual([...parts.keys()], ['gear.mech.knee.L']);
    assert.deepEqual([...body.keys()], ['arm.slim.fore.L']);
    for (const [name, list] of plain) {
      const got = (parts.get(name) || body.get(name));
      assert.equal(got.length, list.length);
      // (a step is 1/65534 of the whole piece's size)
      const b = list[0].geo.boundingBox.clone();
      for (const { geo } of list) b.union(geo.boundingBox);
      const size = Math.max(b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z);
      list.forEach(({ region, geo }, k) => {
        const g = got[k].geo;
        assert.equal(got[k].region, region);
        assert.ok(maxDiff(geo.attributes.position.array, g.attributes.position.array) <= size / 65534, `${name} positions`);
        assert.ok(maxDiff(geo.attributes.normal.array, g.attributes.normal.array) <= 1 / 32767, `${name} normals`);
        for (const a of ['uv', 'uv1']) assert.ok(maxDiff(geo.attributes[a].array, g.attributes[a].array) <= 1 / 65535, `${name} ${a}`);
        for (const a of Object.values(g.attributes)) assert.ok(a.array instanceof Float32Array);
        // the same triangles in the same order (a triangle's corners may turn round)
        const A = geo.index.array, B = g.index.array;
        assert.equal(B.length, A.length);
        for (let t = 0; t < A.length; t += 3) {
          const tri = [A[t], A[t + 1], A[t + 2]], got3 = [B[t], B[t + 1], B[t + 2]];
          assert.ok([0, 1, 2].some((r) => tri.every((v, c) => v === got3[(c + r) % 3])), `${name} triangle ${t / 3}`);
        }
      });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
