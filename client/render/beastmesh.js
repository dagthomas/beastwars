// Authored beast parts (tools/beastparts: sculpted in Blender, shipped as
// one GLB): low-poly trunks, limbs, hands, feet, tails and heads that fill
// the procedural model's slots (render/models.js). Each piece is stored in
// its joint's frame for the reference proportions and split by region
// (fur, front, paw, sole, claw...: the model picks the material). Loaded
// once up front; until then, or for a slot with no authored piece, the
// model builds the procedural one.
import * as THREE from 'three';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { preloadSkins } from './beastskin.js';

const URL_ = '/models/beastparts.glb';
// The sculpted beasts are switched off for now: the beasts are built in code
// (render/models.js, googly eyes and all). Off, only the armour gear and the
// anchors are read from the parts; the guns and items load either way. (The
// beasts' own pieces are in beastbody.glb: loaded only while they're on.)
const BEAST_MESHES = { on: false };
const BEAST_SLOT = /^(body|arm|leg|hand|foot|tail|head|ears|neck|skin)\./;
let parts = null; // name -> [{ region, geo }]
let rigs = {}; // the anchors (beastparts.json): heads' eyes, ears, jaws
let loading = null;

// Item models made from Meshy AI models (tools/beastparts/meshyitem.py and
// meshyitemtex.py): item_<id>.glb (item.<id>.body) and its texture maps,
// loaded and decoded up front with the rest (no upload hitch mid-match)
const MESHY_ITEMS = { meshyarmor: ['green', 'yellow', 'red'], meshyheart: [''] };
// the guns as Meshy models (render/weapons.js swapMeshyGun; tools/beastparts/
// meshygun.py); ?meshyguns=0 shows the old ones
export const MESHY_GUNS = typeof location !== 'undefined' && !/[?&]meshyguns=0/.test(location.search);
if (MESHY_GUNS) for (const g of ['mg', 'sg', 'gl', 'rl', 'lg', 'rg', 'pg']) MESHY_ITEMS[`gun_${g}`] = [''];
// rockets and grenades in flight (render/effects.js)
MESHY_ITEMS.missile_rocket = [''];
MESHY_ITEMS.missile_grenade = [''];
// The cleaned models (tools/beastparts/cleanedgun.py: guns and missiles)
// have no normal map; an occlusion / roughness / metal map (_orm), and a glow
// map when they have lit panels
const CLEANED = /^(gun|missile)_/;
const GLOWS = new Set(['gun_mg', 'gun_gl', 'gun_rl', 'gun_rg', 'gun_pg', 'missile_rocket']);
const itemMaps = new Map(); // 'meshyarmor_red' / 'meshyheart' / '..._n' -> texture
function loadTex(name, srgb) {
  return new Promise((res) => {
    new THREE.TextureLoader().load(`/models/item_${name}.webp`, (t) => {
      if (srgb) t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = 4;
      itemMaps.set(name, t);
      (t.image?.decode?.() || Promise.resolve()).catch(() => {}).then(() => res(t));
    }, undefined, () => res(null));
  });
}
// one Meshy item's model and maps (fetched once) -> its GLB's bytes or null
const meshyLoads = new Map();
function loadMeshyItem(base, id) {
  if (!meshyLoads.has(id)) {
    const tiers = MESHY_ITEMS[id] || [''];
    const glb = fetch(base + `item_${id}.glb`).then((r) => (r.ok ? r.arrayBuffer() : null)).catch(() => null);
    const maps = typeof document === 'undefined' ? [] : [
      ...(CLEANED.test(id) ? [loadTex(`${id}_orm`, false), ...(GLOWS.has(id) ? [loadTex(`${id}_e`, true)] : [])] : [loadTex(`${id}_n`, false)]),
      ...tiers.map((t) => loadTex(t ? `${id}_${t}` : id, true))];
    meshyLoads.set(id, Promise.all([glb, Promise.all(maps)]).then(([buf]) => buf));
  }
  return meshyLoads.get(id);
}
const loadMeshyItems = (base) => Promise.all(Object.keys(MESHY_ITEMS).map((id) => loadMeshyItem(base, id)));
// a Meshy item's map: (id, tier) -> its colour map, (id, 'n' / 's' / 'e') ->
// its normal / occlusion-roughness-metal / glow map
export function meshyItemMap(id, tier = '') {
  return itemMaps.get(tier ? `${id}_${tier}` : id) || null;
}

// Loaded in two steps. First what the menu's beast is made of: the parts
// (its gear, the anchors), its gear's skin maps and the Meshy gun it holds
// (menuGun; fitted without guns.glb: weapons.js MESHY_FIT); loadMenuMeshes
// resolves then. Then the rest the match needs, once those are in (they'd only
// slow the menu's download): guns.glb (the modelled guns, pickups and
// powerups), the other Meshy items and the skin maps; loadBeastMeshes
// resolves once everything is in (the warm-up waits for it before a match).
// The parts map fills in place: built before the rest is in, a gun or item
// falls back to its scripted model.
const get = (u, how) => fetch(u).then((r) => (r.ok ? r[how]() : Promise.reject(new Error(`${u}: ${r.status}`))));
let menuLoading = null, gunsLoading = null;
const readIn = new Set(); // (the menu's: not read again)
// (the guns: tools/beastparts/guns.py, in the same map as gun.<id>.<part>)
const loadGuns = (base) => (gunsLoading ??= get(base + 'guns.glb', 'arrayBuffer').catch(() => null));
export function loadMenuMeshes(menuGun = null, url = URL_) {
  if (!menuLoading) {
    const base = url.replace(/beastparts\.glb$/, '');
    const body = BEAST_MESHES.on ? get(base + 'beastbody.glb', 'arrayBuffer').catch(() => null) : null;
    // (?meshyguns=0: the menu's gun is a modelled one, from guns.glb)
    const gun = !menuGun ? null : MESHY_GUNS && MESHY_ITEMS[`gun_${menuGun}`] ? loadMeshyItem(base, `gun_${menuGun}`) : loadGuns(base);
    menuLoading = Promise.all([get(url, 'arrayBuffer'), get(url.replace(/\.glb$/, '.json'), 'json'), gun, body, preloadSkins(true).catch(() => {}), MeshoptDecoder.ready])
      .then(([buf, json, gbuf, bbuf]) => {
        parts = readParts(buf);
        if (bbuf) for (const [k, v] of readParts(bbuf)) parts.set(k, v);
        if (!BEAST_MESHES.on) for (const k of [...parts.keys()]) if (BEAST_SLOT.test(k)) parts.delete(k);
        if (gbuf) { readIn.add(gbuf); for (const [k, v] of readParts(gbuf)) parts.set(k, v); }
        rigs = json || {};
        return parts;
      })
      .catch((e) => { console.warn('beast parts:', e.message); parts = new Map(); return parts; });
  }
  return menuLoading;
}

export function loadBeastMeshes(url = URL_) {
  if (!loading) {
    const base = url.replace(/beastparts\.glb$/, '');
    loading = loadMenuMeshes(null, url).then(() => {
      return Promise.all([loadGuns(base), preloadSkins().catch(() => {}), loadMeshyItems(base).catch(() => [])]);
    }).then(([gbuf, , mbufs]) => {
      for (const b of [gbuf, ...(mbufs || [])]) if (b && !readIn.has(b)) for (const [k, v] of readParts(b)) parts.set(k, v);
      return parts;
    }).catch((e) => { console.warn('beast parts:', e.message); return parts || new Map(); });
  }
  return loading;
}

// an authored head's anchors: { eye: [x, y, z, r], eyeYaw, ear: [x, z, topY],
// jaw: [x, y, how], pivot } or null
export function beastHeadRig(kind) {
  return BEAST_MESHES.on && (parts?.size && rigs.heads?.[kind]) || null;
}

// an authored gun's anchors: { muzzle, parts: { name: pivot }, ... } or null
export function gunRig(id) {
  return (parts?.has(`gun.${id}.body`) && rigs.guns?.[id]) || null;
}

// a modelled gun's muzzle ([x, y, z]; the anchors are in with the menu's
// parts, before guns.glb) or null
export function gunMuzzle(id) {
  return rigs.guns?.[id]?.muzzle || null;
}

// a piece's regions ([{ region, geo }]) or null; the geometries are shared:
// clone before changing them
export function beastPart(name) {
  return parts?.get(name) || null;
}

// The GLB the build script writes: a node per piece (`slot|variant|piece`),
// a primitive per region (its material: `region:<name>`) with POSITION,
// NORMAL, TEXCOORD_0..2 and indices. Packed for the download
// (tools/beastparts/pack.mjs): 16-bit positions (their node's scale and
// offset turn them back), normals and uvs, the indices and positions
// meshopt-coded; read back into float attributes as Blender wrote them.
const COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const ARRAYS = { 5126: Float32Array, 5125: Uint32Array, 5123: Uint16Array, 5122: Int16Array, 5121: Uint8Array, 5120: Int8Array };
const UNIT = { 5123: 65535, 5122: 32767, 5121: 255, 5120: 127 }; // (normalized integers: 1.0)
// A GLB's json and read(accessor, floats = true, node = null): the
// accessor's values in a new array, indices as they are, anything else as
// floats (normalized integers to -1..1 / 0..1; with node, its scale and
// offset applied: positions)
function openGlb(buf) {
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error('not a GLB');
  const jsonLen = dv.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, jsonLen)));
  const binStart = 20 + jsonLen + 8;
  const views = new Map(); // buffer view -> its bytes (a meshopt-coded one decoded once)
  const view = (i) => {
    if (views.has(i)) return views.get(i);
    const v = json.bufferViews[i], mo = v.extensions?.EXT_meshopt_compression;
    let bytes;
    if (mo) {
      bytes = new Uint8Array(mo.count * mo.byteStride);
      MeshoptDecoder.decodeGltfBuffer(bytes, mo.count, mo.byteStride, new Uint8Array(buf, binStart + (mo.byteOffset || 0), mo.byteLength), mo.mode, mo.filter);
    } else bytes = new Uint8Array(buf, binStart + (v.byteOffset || 0), v.byteLength);
    views.set(i, bytes);
    return bytes;
  };
  const read = (i, floats = true, node = null) => {
    const a = json.accessors[i], n = COMPONENTS[a.type], T = ARRAYS[a.componentType];
    const bytes = view(a.bufferView), step = (json.bufferViews[a.bufferView].byteStride || n * T.BYTES_PER_ELEMENT) / T.BYTES_PER_ELEMENT;
    const src = new T(bytes.buffer, bytes.byteOffset + (a.byteOffset || 0), (a.count - 1) * step + n);
    if (!floats) return src.slice(0, a.count * n);
    const out = new Float32Array(a.count * n), u = a.normalized ? 1 / UNIT[a.componentType] : 1;
    const s = node?.scale || [1, 1, 1], t = node?.translation || [0, 0, 0];
    for (let c = 0; c < n; c++) {
      const k = u * s[c], o = t[c];
      for (let v = 0; v < a.count; v++) out[v * n + c] = src[v * step + c] * k + o;
    }
    return out;
  };
  return { json, read };
}

// a primitive of node's mesh as a geometry
function primGeometry(prim, node, read) {
  const geo = new THREE.BufferGeometry();
  const at = prim.attributes;
  geo.setAttribute('position', new THREE.BufferAttribute(read(at.POSITION, true, node), 3));
  if (at.NORMAL != null) geo.setAttribute('normal', new THREE.BufferAttribute(read(at.NORMAL), 3));
  // (glTF's v runs down: back to the build's)
  for (const [k, name] of [['TEXCOORD_0', 'uv'], ['TEXCOORD_1', 'uv1'], ['TEXCOORD_2', 'aDetailUv']]) {
    if (at[k] == null) continue;
    const uv = read(at[k]);
    for (let i = 1; i < uv.length; i += 2) uv[i] = 1 - uv[i];
    geo.setAttribute(name, new THREE.BufferAttribute(uv, 2));
  }
  if (prim.indices != null) geo.setIndex(new THREE.BufferAttribute(read(prim.indices, false), 1));
  if (!geo.attributes.normal) geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

export function readParts(buf) {
  const { json, read } = openGlb(buf);
  const out = new Map();
  for (const node of json.nodes || []) {
    if (node.mesh == null || !node.name) continue;
    const name = node.name.split('|').join('.');
    const list = out.get(name) || [];
    for (const prim of json.meshes[node.mesh].primitives) {
      const region = (json.materials?.[prim.material]?.name || 'region:fur').replace(/^region:/, '');
      list.push({ region, geo: primGeometry(prim, node, read) });
    }
    out.set(name, list);
  }
  return out;
}
