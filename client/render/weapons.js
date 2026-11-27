// Weapon, ammo and projectile models: chunky, but loud. Every gun has a
// silhouette you can read at a glance, and moving parts driven by
// animateWeapon() (spinning barrels, pulsing cores, a turning cage). Each
// shot (fireWeapon) kicks off per-gun effects: a muzzle flash star on the
// barrel, smoke wisps, barrels that glow hot under sustained fire, and
// mechanical reactions (pump, jaw, drum).
// Convention: +x is forward, y up, the grip sits around the origin, and
// userData.muzzle marks where shots leave the barrel.
// Built from crisp plain blocks: the detail is in the pieces (split armour
// plates with gaps, rails and their teeth, vent rows, stepped shrouds and
// stocks, sights, bolt heads), and the edges look rounded in the shader
// (render/bevel.js) instead of in the geometry.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { PERF } from '../perf.js';
import { boxGeo, bevelMaterial, bevelOf, tagAll, tagPlain, BOX_ATTRS } from './bevel.js';
import { beastPart, gunMuzzle, gunRig, meshyItemMap, MESHY_GUNS } from './beastmesh.js';
import { patchSkin, gunEnv } from './beastskin.js';

const mats = new Map(), cachedMats = new Set();
function mat(color, { emissive = 0, shiny = 0, opacity = 1 } = {}) {
  // two finishes (satin, gloss) plus chrome / glass: parts of one colour
  // share a material, so they merge into one draw
  shiny = shiny <= 0 ? 0 : shiny <= 60 ? 50 : shiny < 100 ? 80 : shiny;
  const key = `${color}|${emissive}|${shiny}|${opacity}`;
  let m = mats.get(key);
  if (!m) {
    m = shiny
      ? new THREE.MeshPhongMaterial({ color, emissive, shininess: shiny, specular: 0x999999 })
      : new THREE.MeshLambertMaterial({ color, emissive, flatShading: true });
    if (opacity < 1) { m.transparent = true; m.opacity = opacity; m.depthWrite = false; }
    else bevelMaterial(m, 'hard');
    mats.set(key, m);
    cachedMats.add(m);
  }
  return m;
}
function mesh(geo, color, opts) {
  const m = new THREE.Mesh(geo, color instanceof THREE.Material ? bevelMaterial(color, 'hard') : mat(color, opts));
  // held guns are small and move every frame: not worth a pass in the shadow
  // map (pickups turn it back on, see makeAmmo / the world's item models)
  m.castShadow = false;
  if (opts?.glow) m.userData.glow = opts.glow; // base emissive intensity, pulsed by animateWeapon
  if (opts?.heat) m.userData.heat = true;      // glows hot under sustained fire (own material per gun)
  return m;
}
const at = (o, x, y, z) => { o.position.set(x, y, z); return o; };
// plain crisp boxes (the shader rounds their edges, render/bevel.js)
const box = (x, y, z) => boxGeo(x, y, z);
const cyl = (rt, rb, h, s = 8) => new THREE.CylinderGeometry(rt, rb, h, PERF.fast ? Math.max(5, s) : Math.max(12, Math.round(s * 1.8)));
const cone = (r, h, s = 6) => new THREE.ConeGeometry(r, h, PERF.fast ? Math.max(4, s) : Math.max(10, Math.round(s * 1.8)));
const ico = (r, d = 0) => new THREE.IcosahedronGeometry(r, r > 1.2 ? Math.max(1, d) : d);
const torus = (r, t, rs = 4, ts = 10) => (PERF.fast ? new THREE.TorusGeometry(r, t, 3, 8) : new THREE.TorusGeometry(r, t, Math.max(8, rs * 2), Math.max(20, ts * 2)));
// a cylinder lying along x
const xcyl = (rt, rb, h, color, opts, s = 8) => { const m = mesh(cyl(rt, rb, h, s), color, opts); m.rotation.z = -Math.PI / 2; return m; };
// a ring around the x axis
const xring = (r, t, color, opts) => { const m = mesh(torus(r, t), color, opts); m.rotation.y = Math.PI / 2; return m; };
// a block at (x, y, z)
const blk = (g, w, h, d, x, y, z, color, opts) => { const m = at(mesh(box(w, h, d), color, opts), x, y, z); g.add(m); return m; };

const GUNMETAL = 0x2c3036, STEEL = 0x5a616b, DARK = 0x1a1c20, BRASS = 0xc8a040, BONE = 0xe8dcc0;
const hazard = (g, x, r, n, len) => {
  // yellow / black warning bands around the x axis
  for (let i = 0; i < n; i++) g.add(at(xcyl(r, r, len / n, i % 2 ? 0x16161a : 0xf0c020), x + (i - n / 2) * (len / n), 0, 0));
};

// Shared parts for the armory's look: split armour plates, seams, rails,
// vents, glow strips, sights, grips and stocks. `glow` colours are
// [surface, emissive].
const PANEL = 0x3a3f46;
const tilt = (m, a) => { m.rotation.z = a; return m; };
const glowOpts = (em, k = 1.1) => ({ emissive: em, glow: k });
// Blocks tilted together about z around (x, y): parts are [w, h, d, lx, ly,
// lz, color, opts] in the tilted frame. They stay direct children of g, so
// they merge with the rest of it (no extra draw calls).
function tilted(g, x, y, a, parts) {
  const c = Math.cos(a), s = Math.sin(a);
  for (const [w, h, d, lx, ly, lz, col, o] of parts) g.add(at(tilt(mesh(box(w, h, d), col, o), a), x + lx * c - ly * s, y + lx * s + ly * c, lz));
}
// bolt heads: tiny cubes (left out on the Fast preset), in the seams'
// dark by default so they merge with them
function bolt(g, x, y, z, color = DARK, s = 0.42, opts) {
  if (!PERF.fast) blk(g, s, s, s, x, y, z, color, opts);
}
// the same bolt on both flanks of a body `w` wide
function bolts(g, pts, w, color = DARK) { for (const [x, y] of pts) for (const z of [-1, 1]) bolt(g, x, y, z * (w / 2 + 0.12), color); }
// a strip of light on both flanks of a body `w` wide
function glowStrips(g, x, y, len, w, [c, em]) {
  for (const z of [-w / 2, w / 2]) g.add(at(mesh(box(len, 0.4, 0.4), c, glowOpts(em)), x, y, z * 1.02));
}
// armour plates on both flanks, split at `seams` into separate plates with
// gaps between them, each with a raised inner layer and bolted corners
function sidePlates(g, x, y, len, h, w, color, seams = []) {
  const cuts = [x - len / 2, ...seams.filter((s) => s > x - len / 2 && s < x + len / 2).sort((a, b) => a - b), x + len / 2];
  for (let i = 0; i < cuts.length - 1; i++) {
    const x0 = cuts[i] + (i ? 0.2 : 0), x1 = cuts[i + 1] - (i < cuts.length - 2 ? 0.2 : 0), l = x1 - x0, cx = (x0 + x1) / 2;
    for (const z of [-1, 1]) {
      blk(g, l, h, 0.5, cx, y, z * w / 2, color, { shiny: 70 });
      if (l > 1.6 && h > 1.3) blk(g, l - 1, h - 0.7, 0.3, cx, y, z * (w / 2 + 0.35), color, { shiny: 70 });
    }
    if (l > 2.2 && h > 1.5) bolts(g, [[x0 + 0.45, y + h / 2 - 0.4], [x1 - 0.45, y - h / 2 + 0.4]], w + 0.35);
  }
}
// a row of vent slots: `n` small dark blocks along x on both flanks
function vents(g, x, y, n, step, w, { h = 1.6, len = 0.5, rows = 1, rowStep = 0.9, color = DARK } = {}) {
  for (let r = 0; r < rows; r++) for (let i = 0; i < n; i++) for (const z of [-1, 1]) {
    blk(g, len, h, 0.3, x + (i - (n - 1) / 2) * step, y + (r - (rows - 1) / 2) * rowStep, z * (w / 2 + 0.05), color);
  }
}
// a picatinny-style top rail: a base bar with cross teeth along it
function topRail(g, x, y, len, w = 1.8, color = DARK) {
  blk(g, len, 0.5, w, x, y, 0, color, { shiny: 40 });
  const n = Math.max(2, Math.round(len / 1.25));
  for (let i = 0; i < n; i++) blk(g, 0.55, 0.45, w + 0.35, x - len / 2 + (i + 0.5) * (len / n), y + 0.45, 0, color, { shiny: 40 });
}
// a square block collar around the x axis (radius r, thickness t)
function blockCollar(g, x, y, r, t, len, color, opts = { shiny: 60 }) {
  blk(g, len, t, 2 * r + t, x, y + r + t / 2 - 0.05, 0, color, opts);
  blk(g, len, t, 2 * r + t, x, y - r - t / 2 + 0.05, 0, color, opts);
  for (const z of [-1, 1]) blk(g, len, 2 * r, t, x, y, z * (r + t / 2 - 0.05), color, opts);
}
// front sight post and rear notch, from blocks
function ironSights(g, xf, yf, xr, yr, color = DARK) {
  blk(g, 0.9, 0.5, 1.6, xf, yf, 0, color);               // front base
  blk(g, 0.35, 1.1, 0.35, xf, yf + 0.75, 0, color);       // post
  for (const z of [-1, 1]) blk(g, 0.7, 1.0, 0.3, xf, yf + 0.55, z * 0.65, color); // wings
  blk(g, 0.9, 0.5, 1.8, xr, yr, 0, color);               // rear base
  for (const z of [-1, 1]) blk(g, 0.6, 0.8, 0.55, xr, yr + 0.6, z * 0.5, color); // notch
}
// grip with finger ribs and a butt cap, a blocky trigger guard and trigger
function pistolGrip(g, x, color = DARK, guard = PANEL) {
  tilted(g, x, -3.6, 0.3, [
    [2.8, 6.3, 2.5, 0, 0.1, 0, color],
    [1.9, 4.4, 2.85, -0.3, 0.2, 0, guard, { shiny: 40 }],        // grip panels
    [0.5, 0.6, 2.2, 1.55, 1.3, 0, color], [0.5, 0.6, 2.2, 1.55, 0, 0, color], [0.5, 0.6, 2.2, 1.55, -1.3, 0, color], // finger ribs
    [3.1, 0.6, 2.9, 0, -3.2, 0, guard, { shiny: 40 }],           // butt cap
  ]);
  blk(g, 4.4, 0.5, 1.1, x + 2.6, -2.1, 0, guard, { shiny: 60 });   // guard: bottom bar
  blk(g, 0.5, 1.5, 1.1, x + 4.6, -1.5, 0, guard, { shiny: 60 });   // front post
  g.add(at(tilt(mesh(box(0.45, 1.4, 0.5), color), -0.25), x + 2.4, -1.3, 0)); // trigger
}
// an open loop stock: top bar with a cheek riser, stepped butt with a
// segmented rubber butt plate, lower brace
function loopStock(g, x, len, color, pad = DARK) {
  blk(g, len, 2, 3, x - len / 2, 3, 0, color, { shiny: 40 });
  blk(g, len * 0.45, 0.7, 2.4, x - len * 0.68, 4.3, 0, color, { shiny: 40 });  // cheek riser
  blk(g, 2.2, 7, 3.4, x - len - 0.6, 0.8, 0, color, { shiny: 40 });            // butt
  for (let i = 0; i < 4; i++) blk(g, 0.8, 1.75, 3.6, x - len - 1.9, 3.75 - i * 2.05, 0, pad); // butt plate
  g.add(at(tilt(mesh(box(len * 0.9, 1.6, 2.6), color, { shiny: 40 }), 0.32), x - len / 2, -1.2, 0));
  blk(g, 1.2, 1.2, 3.1, x - len / 2 - 1.8, 1.9, 0, pad); // sling mount
}
// a boxy sight: a hollow hood (two walls and a roof) on a base, a glowing
// lens facing forward, an adjustment knob
function holoSight(g, x, y, [c, em]) {
  blk(g, 4, 0.7, 2.4, x, y, 0, PANEL);
  for (const z of [-1, 1]) blk(g, 3.4, 2.2, 0.45, x, y + 1.45, z * 1.2, DARK, { shiny: 40 });
  blk(g, 3.8, 0.5, 2.9, x, y + 2.75, 0, DARK, { shiny: 40 });
  blk(g, 0.8, 1.6, 2.0, x - 1.5, y + 1.3, 0, DARK, { shiny: 40 });
  bolt(g, x + 0.4, y + 1.6, 1.55, DARK, 0.7);
  g.add(at(mesh(box(0.3, 1.5, 2), c, glowOpts(em)), x + 1.8, y + 1.6, 0));
}
const ORANGE = [0xff9a3a, 0xff5a10], RED = [0xff4a3a, 0xc01010], CYAN = [0x7fe0ff, 0x2a9aff], LIME = [0xa0ff70, 0x40d020], GREEN = [0x80ff80, 0x30e040];

// Draw calls: models are built from dozens of little meshes. The ones that
// share a material inside the same group never move relative to each
// other, so they're merged into one mesh per group and material. keep:
// meshes that animate (or glow) on their own. Every box keeps its own
// frame (render/bevel.js) through the merge.
// a mesh's geometry ready to merge: non-indexed, just these attributes, moved by matrix
function mergeable(geometry, keys, matrix) {
  const src = geometry.index ? geometry.toNonIndexed() : geometry.clone();
  const geo = new THREE.BufferGeometry();
  for (const k of keys) geo.setAttribute(k, src.getAttribute(k));
  return geo.applyMatrix4(matrix);
}

export function mergeStatic(root, keep = new Set()) {
  const groups = [];
  root.traverse((o) => { if (!o.isMesh) groups.push(o); });
  for (const g of groups) {
    const byMat = new Map();
    for (const c of g.children) {
      if (!c.isMesh || keep.has(c) || c.children.length || c.userData.glow) continue;
      const list = byMat.get(c.material) || [];
      list.push(c);
      byMat.set(c.material, list);
    }
    for (const [mat, list] of byMat) {
      if (list.length < 2) continue;
      const keys = ['position', 'normal', 'uv'];
      if (list.some((m) => m.geometry.getAttribute('aBoxH'))) keys.push(...BOX_ATTRS);
      // (the sculpted beast parts' skin uv sets: render/beastskin.js)
      for (const k of ['uv1', 'aDetailUv']) {
        if (!list.some((m) => m.geometry.getAttribute(k))) continue;
        keys.push(k);
        for (const m of list) if (!m.geometry.getAttribute(k)) m.geometry.setAttribute(k, new THREE.BufferAttribute(new Float32Array(m.geometry.attributes.position.count * 2), 2));
      }
      const geos = list.map((m) => {
        m.updateMatrix();
        if (keys.includes('aBoxH')) tagPlain(m.geometry);
        // (the box frames are the boxes' own: no transform touches them)
        return mergeable(m.geometry, keys, m.matrix);
      });
      const merged = mergeGeometries(geos);
      if (!merged) continue;
      const mesh = new THREE.Mesh(merged, mat);
      mesh.castShadow = list[0].castShadow;
      mesh.receiveShadow = list[0].receiveShadow;
      for (const m of list) { g.remove(m); m.geometry.dispose(); }
      g.add(mesh);
    }
  }
  return root;
}

// A model that holds still as a whole (a pickup on its pad): every mesh
// under root, at any depth, merged into one mesh per material (and glow
// level) straight under root, so it costs a draw per material and no scene
// nodes for its groups. keep: parts that still move (their subtrees stay as
// they are). Hidden meshes stay too (a flash or smoke shown later).
const BOX_SET = new Set(BOX_ATTRS);
export function bakeRigid(root, keep = new Set()) {
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const byKey = new Map();
  // (meshes merge with others of their material that carry the same
  // vertex attributes: a beast's parts don't all have uvs or colours)
  const attrs = (g) => Object.keys(g.attributes).filter((k) => !BOX_SET.has(k)).sort().join(',');
  const walk = (o) => {
    for (const c of o.children) {
      if (keep.has(c) || !c.visible) continue;
      if (c.isMesh && !c.isSkinnedMesh) {
        const k = `${c.material.uuid}|${c.userData.glow || 0}|${attrs(c.geometry)}`;
        if (!byKey.has(k)) byKey.set(k, []);
        byKey.get(k).push(c);
      }
      walk(c);
    }
  };
  walk(root);
  const m4 = new THREE.Matrix4();
  for (const list of byKey.values()) {
    const keys = Object.keys(list[0].geometry.attributes).filter((k) => !BOX_SET.has(k));
    const boxed = list.some((m) => m.geometry.getAttribute('aBoxH'));
    if (boxed) keys.push(...BOX_ATTRS);
    const geos = list.map((m) => {
      if (boxed) tagPlain(m.geometry);
      return mergeable(m.geometry, keys, m4.multiplyMatrices(inv, m.matrixWorld));
    });
    const merged = mergeGeometries(geos);
    if (!merged) continue;
    const mesh = new THREE.Mesh(merged, list[0].material);
    mesh.castShadow = list[0].castShadow;
    mesh.receiveShadow = list[0].receiveShadow;
    if (list[0].userData.glow) mesh.userData.glow = list[0].userData.glow;
    for (const m of list) {
      m.removeFromParent();
      // (its children were walked: what's kept of them moves up to root as they were)
      for (const c of [...m.children]) root.attach(c);
    }
    root.add(mesh);
  }
  // groups left with nothing to draw go too
  const prune = (o) => {
    for (const c of [...o.children]) {
      prune(c);
      if (!c.isMesh && !c.children.length && !keep.has(c) && c.type === 'Group') c.removeFromParent();
    }
  };
  prune(root);
  root.traverse((o) => { if (o !== root && o.visible && !isUnder(o, keep)) { o.updateMatrix(); o.matrixAutoUpdate = false; } }); // (hidden: smoke that drifts when shown)
  if (root.userData) root.userData.glowMeshes = null; // (animateWeapon collects them again)
  return root;
}
const isUnder = (o, set) => { for (let p = o; p; p = p.parent) if (set.has(p)) return true; return false; };

// A gun far away in someone's hands: the whole thing as one mesh, each part
// in its material's colour (glowing parts brighter), flat lit. One draw
// instead of one per material, for beasts too far off to see the detail.
// Moving parts are taken as they are; see-through and hidden ones are left out.
let lodMat = null;
export function makeGunLod(w) {
  w.updateMatrixWorld(true);
  const inv = w.matrixWorld.clone().invert(), m4 = new THREE.Matrix4(), col = new THREE.Color();
  const shown = (o) => { for (let p = o; p && p !== w; p = p.parent) if (!p.visible) return false; return true; };
  const geos = [];
  w.traverse((o) => {
    if (!o.isMesh || o.material.transparent || !shown(o)) return;
    const src = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', src.getAttribute('position').clone());
    const m = o.material, n = g.attributes.position.count;
    col.copy(m.color || col.set(0xffffff));
    if (m.emissive) _lodGlow.copy(m.emissive).multiplyScalar(m.emissiveIntensity ?? 1);
    else _lodGlow.setRGB(0, 0, 0);
    // (a held gun's merged parts carry their colours per vertex: bakeHeld)
    const vc = m.vertexColors ? src.getAttribute('color') : null;
    const c = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const k = vc ? [vc.getX(i), vc.getY(i), vc.getZ(i)] : null;
      c[i * 3] = col.r * (k ? k[0] : 1) + _lodGlow.r; c[i * 3 + 1] = col.g * (k ? k[1] : 1) + _lodGlow.g; c[i * 3 + 2] = col.b * (k ? k[2] : 1) + _lodGlow.b;
    }
    addHeldGlow(c, src);
    g.setAttribute('color', new THREE.BufferAttribute(c, 3));
    geos.push(g.applyMatrix4(m4.multiplyMatrices(inv, o.matrixWorld)));
  });
  lodMat ??= new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  return new THREE.Mesh(geos.length ? mergeGeometries(geos) : new THREE.BufferGeometry(), lodMat);
}
const _lodGlow = new THREE.Color();

// A small model that only ever moves whole (a rocket, a grenade): its lit,
// opaque, untextured parts as one mesh in their materials' colours (the gun
// LOD's material), the rest (glows, flames) as they are. A group of a few
// draws instead of one per material.
export function bakeColors(root) {
  root.updateMatrixWorld(true);
  const inv = root.matrixWorld.clone().invert(), m4 = new THREE.Matrix4(), col = new THREE.Color();
  const out = new THREE.Group(), geos = [], rest = [];
  const shown = (o) => { for (let p = o; p && p !== root; p = p.parent) if (!p.visible) return false; return true; };
  root.traverse((o) => {
    if (!o.isMesh || !shown(o)) return;
    const m = o.material;
    m4.multiplyMatrices(inv, o.matrixWorld);
    if (m.transparent || m.map || !(m.isMeshLambertMaterial || m.isMeshPhongMaterial || m.isMeshStandardMaterial)) {
      const c = new THREE.Mesh(o.geometry, m);
      m4.decompose(c.position, c.quaternion, c.scale);
      rest.push(c);
      return;
    }
    const src = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', src.getAttribute('position').clone());
    const n = g.attributes.position.count;
    col.copy(m.color);
    if (m.emissive) col.add(_lodGlow.copy(m.emissive).multiplyScalar(m.emissiveIntensity ?? 1));
    const c = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { c[i * 3] = col.r; c[i * 3 + 1] = col.g; c[i * 3 + 2] = col.b; }
    g.setAttribute('color', new THREE.BufferAttribute(c, 3));
    geos.push(g.applyMatrix4(m4));
  });
  lodMat ??= new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  if (geos.length) out.add(new THREE.Mesh(mergeGeometries(geos), lodMat));
  out.add(...rest);
  for (const c of out.children) { c.updateMatrix(); c.matrixAutoUpdate = false; }
  return out;
}

// the parts of a gun that move while nobody holds it (bakeRigid keeps them)
export function idleParts(w) {
  const u = w.userData;
  return new Set([u.orb, u.cage, u.arc, u.saw?.body].filter(Boolean));
}

// everything a model's userData points at (animated parts) stays separate,
// in lists and in records of their own too (the chainsaw's teeth: u.saw)
function animatedParts(g) {
  const keep = new Set();
  const add = (v, deep) => {
    if (v?.isObject3D) keep.add(v);
    else if (Array.isArray(v)) for (const o of v) add(o, false);
    else if (deep && v && typeof v === 'object') for (const o of Object.values(v)) add(o, false);
  };
  for (const v of Object.values(g.userData)) add(v, true);
  return keep;
}

// ------------------------------------------------------------ weapons
// bake: false stops at mergeStatic (how guns were built before bakeRigid: client/optimize.html)
// Each gun is built once (a few ms: geometry, merges, box frames) and every
// one after that is a copy sharing its geometry (sharedGeometry), with its
// own nodes and its own copies of the materials a gun animates by itself
// (flash, smoke, heat, the saw's strobe). Bots switching guns mid-fight
// cost a frame each otherwise.
const templates = new Map();
export function makeWeapon(id, bake = true) {
  if (!bake) return buildWeapon(id, false);
  const key = `${id}|${PERF.fast ? 1 : 0}|${meshyFit(id) ? 'm' : gunRig(id) ? 1 : 0}`; // (the models once they're in)
  let t = templates.get(key);
  if (!t) {
    t = buildWeapon(id, true);
    t.traverse((o) => { if (o.isMesh) o.geometry.userData.shared = true; });
    templates.set(key, t);
  }
  return copyWeapon(t);
}

// A gun in a beast's hands: its still parts that differ only in colour (one
// finish: material type, shine, glow colour, bevel) merged into one mesh, the
// colour per vertex, on a white copy of their material; and its still
// glowing parts likewise, each vertex with its glow colour and its pulse
// (aEmissive, aGlow: strength, phase), pulsed by the gun's own clock and
// flare (u.glowU, animateWeapon) as animateWeapon pulsed their materials.
// Heating, moving and see-through parts stay as they are. A gun's parts are
// a mesh per material after bakeRigid: a dozen draws, now a few.
const heldMats = new Map(); // finish key -> the white vertex-coloured material
export function bakeHeld(w) {
  const u = w.userData, keep = animatedParts(w), heat = new Set(u.heatMats || []);
  const plain = (o) => {
    const m = o.material;
    return o.isMesh && o.parent === w && !keep.has(o) && o.visible && !o.userData.heat && !heat.has(m) && !Array.isArray(m) && !m.map && !m.transparent
      && !m.vertexColors && (m.isMeshLambertMaterial || m.isMeshPhongMaterial || m.isMeshStandardMaterial) && !!o.geometry.getAttribute('normal');
  };
  const finish = (m) => [m.type, m.flatShading, m.side, m.shininess, m.specular?.getHex(), m.metalness, m.roughness, bevelOf(m)?.join(',')].join('|');
  // the glowing parts, as animateWeapon walks them: a material shared by
  // several shows the pulse of the last one it sets (so do their merges);
  // one with a part that can't be merged keeps all its parts as they are
  const glows = [];
  w.traverse((o) => { if (o.isMesh && o.userData.glow) glows.push(o); });
  const pulse = new Map(), stays = new Set();
  for (const o of glows) { pulse.set(o.material, [o.userData.glow, o.id]); if (!plain(o)) stays.add(o.material); }
  const bins = new Map(), glowBins = new Map();
  for (const o of w.children) {
    if (!plain(o)) continue;
    const m = o.material;
    if (o.userData.glow) {
      if (stays.has(m)) continue;
      const k = finish(m);
      if (!glowBins.has(k)) glowBins.set(k, []);
      glowBins.get(k).push(o);
    } else {
      const k = finish(m) + '|' + m.emissive?.getHex() + '|' + m.emissiveIntensity;
      if (!bins.has(k)) bins.set(k, []);
      bins.get(k).push(o);
    }
  }
  for (const [k, list] of bins) {
    if (list.length < 2) continue;
    let mat = heldMats.get(k);
    if (!mat) {
      mat = list[0].material.clone(); // (a bevel material's clone keeps the patch)
      mat.color.set(0xffffff);
      mat.vertexColors = true;
      heldMats.set(k, mat);
    }
    mergeHeld(w, list, mat);
  }
  let U = null;
  for (const list of glowBins.values()) {
    if (list.length < 2) continue;
    U ||= { uGunT: { value: 0 }, uGunBoost: { value: 0 } };
    mergeHeld(w, list, glowMaterial(list[0].material, U), (o, n) => {
      const e = o.material.emissive || _black, [glow, phase] = pulse.get(o.material);
      const E = new Float32Array(n * 3), G = new Float32Array(n * 2);
      for (let i = 0; i < n; i++) { E[i * 3] = e.r; E[i * 3 + 1] = e.g; E[i * 3 + 2] = e.b; G[i * 2] = glow; G[i * 2 + 1] = phase; }
      return { aEmissive: new THREE.BufferAttribute(E, 3), aGlow: new THREE.BufferAttribute(G, 2) };
    });
  }
  if (U) { u.glowU = U; u.glowMeshes = null; }
  return w;
}
const _black = new THREE.Color(0, 0, 0);

// a merged glow's vertices (bakeHeld) as bright as they idle, added into
// colours c baked from geometry src (far guns, gibs)
export function addHeldGlow(c, src) {
  const E = src.getAttribute('aEmissive'), G = src.getAttribute('aGlow');
  if (!E || !G) return c;
  for (let i = 0, n = Math.min(E.count, c.length / 3); i < n; i++) {
    const k = G.getX(i) * 0.75;
    c[i * 3] += E.getX(i) * k; c[i * 3 + 1] += E.getY(i) * k; c[i * 3 + 2] += E.getZ(i) * k;
  }
  return c;
}

// list's parts as one mesh on mat, each vertex in its part's colour (and
// what more(part, vertices) adds), in their place under w
function mergeHeld(w, list, mat, more = null) {
  const boxed = list.some((o) => o.geometry.getAttribute('aBoxH'));
  const uv1 = list.every((o) => o.geometry.getAttribute('uv1')); // (a modelled gun's maps)
  const keys = ['position', 'normal', ...(boxed ? BOX_ATTRS : []), ...(uv1 ? ['uv1'] : [])];
  const geos = list.map((o) => {
    if (boxed) tagPlain(o.geometry);
    const src = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry;
    const geo = new THREE.BufferGeometry();
    for (const a of keys) geo.setAttribute(a, src.getAttribute(a));
    const n = geo.attributes.position.count, c = new Float32Array(n * 3), col = o.material.color;
    for (let i = 0; i < n; i++) { c[i * 3] = col.r; c[i * 3 + 1] = col.g; c[i * 3 + 2] = col.b; }
    geo.setAttribute('color', new THREE.BufferAttribute(c, 3));
    if (more) for (const [a, attr] of Object.entries(more(o, n))) geo.setAttribute(a, attr);
    o.updateMatrix();
    return geo.applyMatrix4(o.matrix);
  });
  const merged = mergeGeometries(geos);
  if (!merged) return;
  const mesh = new THREE.Mesh(merged, mat);
  mesh.castShadow = list[0].castShadow;
  mesh.receiveShadow = list[0].receiveShadow;
  mesh.matrixAutoUpdate = false;
  for (const o of list) o.removeFromParent();
  w.add(mesh);
}

// a merged glow's material: the first part's, white and dark, colour and
// glow from the vertices, pulsed by U (this gun's: GridLight's copies run
// this patch with the same U)
function glowMaterial(src, U) {
  const m = src.clone(); // (a bevel material's clone keeps the patch)
  m.color.set(0xffffff);
  m.vertexColors = true;
  m.emissive?.set(0);
  m.emissiveIntensity = 1;
  const prev = m.onBeforeCompile, prevKey = m.customProgramCacheKey();
  m.onBeforeCompile = function (sh, r) {
    prev.call(this, sh, r);
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uGunT; uniform float uGunBoost;\nattribute vec3 aEmissive; attribute vec2 aGlow; varying vec3 vHeldGlow;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvHeldGlow = aEmissive * aGlow.x * (0.75 + 0.25 * sin(uGunT * 5.0 + aGlow.y) + uGunBoost);');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vHeldGlow;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vHeldGlow;');
  };
  m.customProgramCacheKey = () => prevKey + '|heldglow';
  return m;
}

// a geometry every copy of a gun draws: only goes with the page
export const sharedGeometry = (g) => !!g?.userData.shared;

function copyWeapon(t) {
  const from = [];
  t.traverse((o) => from.push(o));
  // (Object3D.copy deep-copies userData through JSON: it holds nodes here)
  const ud = from.map((o) => o.userData);
  for (const o of from) o.userData = {};
  const g = t.clone();
  from.forEach((o, i) => { o.userData = ud[i]; });
  const to = [];
  g.traverse((o) => to.push(o));
  const node = new Map(from.map((o, i) => [o, to[i]]));
  const own = new Map();
  const matOf = (m) => {
    if (cachedMats.has(m) || m === lodMat) return m; // (shared by every gun as before: mat())
    if (!own.has(m)) own.set(m, m.clone());
    return own.get(m);
  };
  const remap = (v) => {
    if (v === null || typeof v !== 'object') return v;
    if (v.isObject3D) return node.get(v) || v;
    if (v.isMaterial) return matOf(v);
    if (Array.isArray(v)) return v.map(remap);
    if (Object.getPrototypeOf(v) === Object.prototype) {
      const o = {};
      for (const k in v) o[k] = remap(v[k]);
      return o;
    }
    if (v.isVector3 || v.isColor || v.isEuler || v.isQuaternion) return v.clone();
    return v;
  };
  to.forEach((o, i) => {
    if (o.isMesh) o.material = Array.isArray(o.material) ? o.material.map(matOf) : matOf(o.material);
    o.userData = remap(ud[i]);
  });
  return g;
}

function buildWeapon(id, bake) {
  const g = new THREE.Group();
  const muzzle = new THREE.Object3D();
  // (a Meshy gun takes the modelled gun's place: only its muzzle is needed)
  const fit = MESHY_GUNS && meshyFit(id);
  const build = fit ? () => gunMuzzle(id) : gunRig(id) ? (gg) => authoredGun(gg, id) : BUILDERS[id];
  if (build) at(muzzle, ...build(g));
  g.add(muzzle);
  g.userData.muzzle = muzzle;
  g.userData.weapon = id;
  // parts that heat up get this gun's own copy of their material
  const heatMats = new Map();
  g.traverse((o) => {
    if (!o.isMesh || !o.userData.heat) return;
    if (!heatMats.has(o.material)) heatMats.set(o.material, o.material.clone());
    o.material = heatMats.get(o.material);
  });
  g.userData.heatMats = [...heatMats.values()];
  tagAll(g);
  const keep = animatedParts(g);
  mergeStatic(g, keep); // (inside the moving parts too)
  if (bake) bakeRigid(g, keep); // the rest: one mesh per material, whatever group it sat in
  if (MESHY_GUNS) swapMeshyGun(g, id, fit);
  buildShotFx(g, id, muzzle);
  return g;
}

// Where the paws hold each cleaned gun, in its model's own units (x along
// it, a unit long, y up; read off side views): the pistol grip, and the
// forward hand's place under or along the barrel
const MESHY_GRIPS = {
  mg: [[-0.30, -0.06], [0.16, -0.01]], sg: [[-0.28, -0.08], [0.17, 0.01]], gl: [[-0.29, -0.09], [0.33, -0.05]],
  rl: [[-0.29, -0.11], [0.26, -0.06]], lg: [[-0.31, -0.09], [0.05, -0.03]], rg: [[-0.27, -0.07], [0.18, 0.01]],
  pg: [[-0.28, -0.09], [0.17, -0.06]],
};

// The modelled guns' bounds (guns.glb: min xyz, max xyz in the gun's frame,
// as swapMeshyGun measures them off its built meshes): with these and the
// muzzle (beastparts.json) a Meshy gun is fitted without guns.glb, so the
// menu's gun needs only its own model (render/beastmesh.js loadMenuMeshes).
// Re-measure after rebuilding a gun in guns.glb.
const MESHY_FIT = {
  mg: [-12, -6.6201, -5.1002, 22.6137, 6.6002, 4.1493], sg: [-11.5, -6.6197, -3.5844, 22.6, 8.0497, 4.1999],
  gl: [-14.2, -6.6202, -4.5, 17.05, 7.0502, 4.5], rl: [-8.95, -6.6199, -4.4002, 23.6, 8.8361, 4.4002],
  lg: [-12.5, -6.6201, -3.7002, 29.5039, 7.3001, 3.9526], rg: [-16, -7.2001, -3.3497, 29.85, 8.3501, 3.2997],
  pg: [-12, -6.6199, -3.7562, 18.5, 8.1, 3.1002],
};
// a Meshy gun that can be fitted from MESHY_FIT: its model, maps and muzzle in
const meshyFit = (id) => !!(MESHY_FIT[id] && gunMuzzle(id) && beastPart(`item.gun_${id}.body`) && meshyItemMap(`gun_${id}`));

// (?meshyguns=0 shows the old guns) the gun's own meshes out, the Meshy
// model in: as long as the gun was, its muzzle end on the gun's, centred on
// its height; the muzzle, flash and grips stay where the gun had them. The
// gun's bounds come from MESHY_FIT (fit: nothing else was built) or, for a
// gun not listed there, from its built meshes.
function swapMeshyGun(g, id, fit = false) {
  const parts = beastPart(`item.gun_${id}.body`);
  if (!parts || !meshyItemMap(`gun_${id}`)) return;
  // (from the vertices themselves, through each part's own transforms up to
  // the gun: a baked part's stored bounds and world matrix aren't current
  // while the gun is being built)
  const box = new THREE.Box3(), drop = [], v = new THREE.Vector3(), M = new THREE.Matrix4();
  if (fit) { box.min.fromArray(MESHY_FIT[id]); box.max.fromArray(MESHY_FIT[id], 3); }
  if (!fit) g.traverse((o) => {
    if (!o.isMesh) return;
    drop.push(o);
    M.identity();
    for (let q = o; q && q !== g; q = q.parent) {
      if (q.matrixAutoUpdate) q.updateMatrix();
      M.premultiply(q.matrix);
    }
    const p = o.geometry.attributes.position;
    for (let i = 0; i < p.count; i++) box.expandByPoint(v.fromBufferAttribute(p, i).applyMatrix4(M));
  });
  if (box.isEmpty()) return;
  for (const o of drop) o.parent.remove(o);
  // (the model's bounds over all its parts: the bore sits inside the paint)
  const b = new THREE.Box3();
  for (const { geo } of parts) { geo.computeBoundingBox(); b.union(geo.boundingBox); }
  const s = (box.max.x - box.min.x) / (b.max.x - b.min.x);
  const at = new THREE.Vector3(box.max.x - b.max.x * s, (box.min.y + box.max.y) / 2 - ((b.min.y + b.max.y) / 2) * s, (box.min.z + box.max.z) / 2 - ((b.min.z + b.max.z) / 2) * s);
  for (const { region, geo } of parts) {
    geo.userData.shared = true;
    const m = new THREE.Mesh(geo, meshyModelMat(`gun_${id}`, region));
    m.scale.setScalar(s);
    m.position.copy(at);
    g.add(m);
  }
  // the paws' places on it, in the gun's space (models.js: the hands' IK)
  const grips = MESHY_GRIPS[id];
  if (grips) g.userData.grips = grips.map(([x, y]) => new THREE.Vector3(x * s + at.x, y * s + at.y, at.z));
}

// A cleaned model's finish (tools/beastparts/cleanedgun.py), PBR from its
// own maps: "paint" takes its colour map and its occlusion / roughness /
// metal map (bare metal shines with the guns' studio reflection, painted and
// rubber parts stay matte, the creases darker), its lit panels glowing (its
// glow map); "bore" is the barrels' plain dark metal.
let bore = null;
function meshyModelMat(id, region = 'paint') {
  if (region === 'bore') return (bore ??= new THREE.MeshStandardMaterial({ color: 0x0b0e11, metalness: 0.65, roughness: 0.5, envMap: gunEnv() }));
  let mat = meshyMats.get(id);
  if (!mat) {
    const orm = meshyItemMap(id, 'orm'), emissiveMap = meshyItemMap(id, 'e');
    mat = new THREE.MeshStandardMaterial({
      map: meshyItemMap(id), roughnessMap: orm, metalnessMap: orm, aoMap: orm, aoMapIntensity: 0.8,
      // (the maps scale these: 1 = as painted; no map: a dull metal)
      metalness: orm ? 1 : 0.4, roughness: orm ? 1 : 0.55,
      envMap: gunEnv(), envMapIntensity: 1.25,
      emissive: emissiveMap ? 0xffffff : 0x000000, emissiveMap,
    });
    meshyMats.set(id, mat);
  }
  return mat;
}

// A cleaned model as a group: its own frame (x along it, y up), a unit
// long, centred; null when it isn't loaded
export function meshyModel(id) {
  const parts = beastPart(`item.${id}.body`);
  if (!parts || !meshyItemMap(id)) return null;
  const g = new THREE.Group();
  for (const { region, geo } of parts) { geo.userData.shared = true; g.add(new THREE.Mesh(geo, meshyModelMat(id, region))); }
  return g;
}

// ------------------------------------------------------------ modelled guns
// The guns built in Blender (tools/beastparts/guns.py: render/beastmesh.js
// loads them): bevelled, detailed, their normal and shading maps in one
// atlas (render/beastskin.js). Each piece's regions are finishes; the
// moving parts sit at their pivots (gunRig) with the same userData the
// procedural builders below give, so animateWeapon / fireWeapon, the held
// merge and the far LOD treat them alike.
const FINISHES = {
  gunmetal: [0x4a515b, { shiny: 60 }], dark: [0x2a2d33, { shiny: 40 }], steel: [0x9aa2ac, { shiny: 110 }], panel: [0x5a626d, { shiny: 60 }],
  rubber: [0x36322d, {}], brass: [0xc8a040, { shiny: 100 }], bone: [0xe8dcc0, { shiny: 40 }], white: [0xe4e2dc, { shiny: 70 }],
  red: [0xb01c14, { shiny: 60 }], orange: [0xe8761a, { shiny: 60 }], yellow: [0xe8b820, { shiny: 70 }], slate: [0x56657a, { shiny: 60 }],
  armor: [0x2a3a2c, { shiny: 50 }], olive: [0x4a5530, { shiny: 40 }], bore: [0x060606, {}], heat: [0x3a3d44, { shiny: 70, heat: true }],
  glass: [0x88ccff, { shiny: 120, opacity: 0.32 }], chrome: [0xd0d4dc, { shiny: 150 }],
  glow_red: [0xff4a3a, { emissive: 0xc01010, glow: 1.1 }], glow_orange: [0xff9a3a, { emissive: 0xff5a10, glow: 1.1 }],
  glow_lime: [0xa0ff70, { emissive: 0x40d020, glow: 1.1 }], glow_blue: [0x80c8ff, { emissive: 0x2a7ae0, glow: 1.2 }],
  glow_green: [0x9affb8, { emissive: 0x30e060, glow: 1.1 }], glow_cyan: [0x7fe0ff, { emissive: 0x2a9aff, glow: 1.2 }],
  glow_white: [0xd8e8ff, { emissive: 0x8a9aff, glow: 1.4 }],
};
// the items' own colours: g_<hex> glowing, p_<hex> paint, x_<hex> glass, l_<hex> a lit liquid
// the chainsaw's moving parts (the chain's teeth, the glow, a red haze round
// the blade that strobes as it bites: added here) and its bar's path
function sawRig(s, teeth, glowMat, eyeMat) {
  const haze = new THREE.Mesh(ico(1, 1), new THREE.MeshBasicMaterial({ color: 0xff1a0c, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
  haze.scale.set(12, 2.4, 2.4);
  s.add(at(haze, 14, -0.4, 0));
  return { body: s, teeth, glowMat, eyeMat, haze, x0: 3.6, x1: 24, y: -0.4, r: 2.05, offset: 0, rev: 0 };
}

function finishOf(f) {
  if (FINISHES[f]) return FINISHES[f];
  const m = /^([gpxl])_([0-9a-f]{6})$/.exec(f);
  if (!m) return FINISHES.gunmetal;
  const c = parseInt(m[2], 16), dim = new THREE.Color(c).multiplyScalar(0.55).getHex();
  return {
    g: [c, { emissive: dim, glow: 1.1 }], p: [c, { shiny: 80 }], x: [c, { shiny: 120, opacity: 0.28 }], l: [c, { emissive: dim, opacity: 0.5 }],
  }[m[1]];
}
// physically based: how metal and how rough each finish is (paint, polymer,
// bare steel, rubber...), with wear on top (render/beastskin.js)
const PBR = {
  gunmetal: [0.7, 0.38], dark: [0.3, 0.5], steel: [0.95, 0.26], panel: [0.6, 0.4], rubber: [0, 0.85], brass: [1, 0.3], bone: [0, 0.45],
  white: [0.1, 0.32], red: [0.15, 0.4], orange: [0.15, 0.4], yellow: [0.15, 0.4], slate: [0.2, 0.42], armor: [0.3, 0.45], olive: [0.1, 0.55],
  bore: [0.4, 0.8], heat: [0.9, 0.34], glass: [0, 0.04], chrome: [1, 0.1],
};
const pbrOf = (f) => PBR[f] || (f.startsWith('g_') || f.startsWith('glow') ? [0, 0.4] : f.startsWith('x_') ? [0, 0.04] : f.startsWith('l_') ? [0, 0.2] : [0.15, 0.4]);
const gunMats = new Map();
function gunMat(finish) {
  let m = gunMats.get(finish);
  if (m) return m;
  const [color, o] = finishOf(finish);
  const [metalness, roughness] = pbrOf(finish);
  m = new THREE.MeshStandardMaterial({ color, emissive: o.emissive || 0, metalness, roughness, envMap: gunEnv(), envMapIntensity: 1.25 });
  if (o.opacity) { m.transparent = true; m.opacity = o.opacity; m.depthWrite = false; } else patchSkin(m, null, 0, 'gun');
  gunMats.set(finish, m);
  cachedMats.add(m);
  return m;
}
// a piece's meshes (own geometry copies), its finishes' materials; own(f)
// may give a finish its own material (the saw's strobes, a coil's flash)
function gunPiece(name, own = () => null) {
  return (beastPart(name) || []).map(({ region, geo }) => {
    const [, o] = finishOf(region);
    const m = new THREE.Mesh(geo.clone(), own(region) || gunMat(region));
    m.castShadow = false;
    if (o.glow) m.userData.glow = o.glow;
    if (o.heat) m.userData.heat = true;
    return m;
  });
}
function authoredGun(g, id) {
  const rig = gunRig(id), P = rig.parts || {};
  const u = g.userData;
  const place = (part, parent = g, own) => {
    const grp = at(new THREE.Group(), ...(P[part] || [0, 0, 0]));
    for (const m of gunPiece(`gun.${id}.${part}`, own)) grp.add(m);
    parent.add(grp);
    return grp;
  };
  if (id === 'gt') {
    // the saw shakes as a whole (its own group); the chain runs round the bar
    const s = new THREE.Group();
    g.add(s);
    const glowMat = patchSkin(new THREE.MeshPhongMaterial({ color: 0x400404, emissive: 0xff1a0c, emissiveIntensity: 0.6 }), null, 0, 'gun');
    const eyeMat = patchSkin(new THREE.MeshPhongMaterial({ color: 0x400404, emissive: 0xff2a10, emissiveIntensity: 0.8 }), null, 0, 'gun');
    const own = (f) => (f === 'sawglow' ? glowMat : f === 'saweye' ? eyeMat : null);
    for (const m of gunPiece('gun.gt.body', own)) s.add(m);
    const tooth = gunPiece('gun.gt.tooth'), raker = gunPiece('gun.gt.raker');
    const teeth = [];
    for (let k = 0; k < 40; k++) {
      const t = new THREE.Group();
      for (const m of (k % 4 === 0 ? raker : tooth)) t.add(m.clone());
      s.add(t);
      teeth.push(t);
    }
    u.saw = sawRig(s, teeth, glowMat, eyeMat);
    return rig.muzzle;
  }
  for (const m of gunPiece(`gun.${id}.body`)) g.add(m);
  if (id === 'mg') u.spin = place('spin');
  if (id === 'sg') u.pump = place('pump');
  if (id === 'gl') u.drum = place('drum');
  if (id === 'rl') u.jaw = place('jaw');
  if (id === 'bfg') {
    u.cage = place('cage');
    u.orb = place('orb', u.cage);
    u.orb.userData.glow = 1.4;
  }
  if (id === 'lg') {
    const pr = rig.prongs;
    u.prongs = [];
    for (let k = 0; k < pr.n; k++) {
      const root = at(new THREE.Group(), ...pr.root);
      root.rotation.x = (k / pr.n) * Math.PI * 2 + Math.PI / 2;
      const pivot = at(new THREE.Group(), ...pr.pivot);
      for (const m of gunPiece('gun.lg.prong')) pivot.add(m);
      root.add(pivot);
      g.add(root);
      u.prongs.push(pivot);
    }
    // (the arc: one mesh, its glow pulsed by animateWeapon as a glow part)
    const [arc] = gunPiece('gun.lg.arc');
    if (arc) { at(arc, ...P.arc); g.add(arc); u.arc = arc; }
  }
  if (id === 'rg') {
    u.coils = [];
    for (const p of rig.coils) {
      // each winding its own glow (the charge runs breech to muzzle)
      const own = (f) => (f === 'coil' ? patchSkin(new THREE.MeshPhongMaterial({ color: 0x9affb8, emissive: 0x20c050 }), null, 0, 'gun') : null);
      const ms = gunPiece('gun.rg.coil', own);
      for (const m of ms) { at(m, ...p); g.add(m); }
      const c = ms.find((m) => m.material.emissive?.getHex() === 0x20c050);
      if (c) u.coils.push(c);
    }
  }
  return rig.muzzle;
}

// An item modelled in Blender (tools/beastparts/items.py): ammo, health,
// armour, a powerup's core. Built y up (as makeAmmo); upright: stood into
// the map's z-up frame. -> { group, parts: { name: group } } or null; every
// part sits at the item's centre, in the frame its animation expects.
export function itemModel(id, upright = false) {
  if (!beastPart(`item.${id}.body`) && !beastPart(`item.${id}.heart`)) return null;
  const wrap = (part) => {
    const outer = new THREE.Group(), inner = new THREE.Group();
    if (upright) inner.rotation.x = Math.PI / 2;
    for (const m of gunPiece(`item.${id}.${part}`)) inner.add(m);
    outer.add(inner);
    return outer;
  };
  const group = wrap('body'), parts = {};
  for (const part of ['shards', 'eye', 'heart', 'wingR', 'wingL']) {
    if (!beastPart(`item.${id}.${part}`)) continue;
    parts[part] = wrap(part);
    group.add(parts[part]);
  }
  return { group, parts };
}

// A Meshy item (beastmesh.js MESHY_ITEMS): its mesh with its own colour map
// (a tier's, for the armour) and normal map, stood up Z-up like itemModel's;
// lift: how far its middle sits over the item's origin. Null: not loaded.
const meshyMats = new Map();
export function meshyItem(id, tier = '', lift = 0) {
  const map = meshyItemMap(id, tier), parts = beastPart(`item.${id}.body`);
  if (!map || !parts) return null;
  const key = `${id}_${tier}`;
  let mat = meshyMats.get(key);
  if (!mat) {
    // (a soft glow of its own colours: they hold up in a dark corner)
    mat = new THREE.MeshPhongMaterial({ map, normalMap: meshyItemMap(id, 'n'), shininess: 40, specular: 0x404040, emissive: id === 'meshyarmor' ? 0x5a5a5a : 0x000000, emissiveMap: id === 'meshyarmor' ? map : null });
    meshyMats.set(key, mat);
  }
  const outer = new THREE.Group(), inner = new THREE.Group();
  inner.rotation.x = Math.PI / 2; // (exported Y-up)
  inner.position.z = lift;
  for (const { geo } of parts) { geo.userData.shared = true; inner.add(new THREE.Mesh(geo, mat)); } // (one geometry for every copy: sharedGeometry)
  outer.add(inner);
  return outer;
}

// ------------------------------------------------------------ shot effects
const FLASH_COLOR = { mg: 0xffd070, sg: 0xffb050, gl: 0xa8ff60, rl: 0xff8a40, rg: 0x70ff90, pg: 0x6ad8ff, bfg: 0x80ff80 };
const FLASH_SIZE = { mg: 1, sg: 1.5, gl: 1.3, rl: 1.5, rg: 1.1, pg: 0.9, bfg: 1.8 };
let flashTex = null;
function flashTexture() {
  if (flashTex) return flashTex;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const x = c.getContext('2d');
  const r = x.createRadialGradient(64, 64, 0, 64, 64, 64);
  r.addColorStop(0, 'rgba(255,255,255,1)');
  r.addColorStop(0.18, 'rgba(255,240,200,0.9)');
  r.addColorStop(0.5, 'rgba(255,160,60,0.25)');
  r.addColorStop(1, 'rgba(255,120,40,0)');
  x.fillStyle = r;
  x.fillRect(0, 0, 128, 128);
  // spikes
  x.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2 + Math.random() * 0.4;
    const len = 40 + Math.random() * 22;
    x.save();
    x.translate(64, 64);
    x.rotate(a);
    const gr = x.createLinearGradient(0, 0, len, 0);
    gr.addColorStop(0, 'rgba(255,245,210,0.9)');
    gr.addColorStop(1, 'rgba(255,160,60,0)');
    x.fillStyle = gr;
    x.beginPath(); x.moveTo(0, -5); x.lineTo(len, 0); x.lineTo(0, 5); x.fill();
    x.restore();
  }
  flashTex = new THREE.CanvasTexture(c);
  flashTex.colorSpace = THREE.SRGBColorSpace;
  return flashTex;
}

function buildShotFx(g, id, muzzle) {
  const u = g.userData;
  u.shot = 0; u.shotT = 9; u.heat = 0;
  const color = FLASH_COLOR[id];
  if (!color || typeof document === 'undefined') return;
  const size = 6 * (FLASH_SIZE[id] || 1);
  const fm = new THREE.MeshBasicMaterial({
    map: flashTexture(), color, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true, fog: false,
  });
  const flash = new THREE.Group();
  // a star facing down the barrel and two crossed streaks along it
  const face = new THREE.Mesh(new THREE.PlaneGeometry(size, size), fm);
  face.rotation.y = Math.PI / 2;
  flash.add(face);
  for (const r of [0, Math.PI / 2]) {
    const streak = new THREE.Mesh(new THREE.PlaneGeometry(size * 1.6, size * 0.7), fm);
    streak.position.x = size * 0.55;
    streak.rotation.x = r;
    flash.add(streak);
  }
  flash.position.copy(muzzle.position);
  flash.visible = false;
  g.add(flash);
  u.flash = flash;
  u.flashMat = fm;
  // smoke wisps curling off the barrel
  u.puffs = [];
  for (let i = 0; i < 6; i++) {
    const pm = new THREE.MeshBasicMaterial({ color: 0xb8b4ac, transparent: true, opacity: 0, depthWrite: false, fog: false });
    const p = new THREE.Mesh(new THREE.IcosahedronGeometry(0.9, 1), pm);
    p.visible = false;
    p.userData.life = 1;
    g.add(p);
    u.puffs.push(p);
  }
  u.puffCursor = 0;
}

// Called for every shot of this gun (yours and other players').
export function fireWeapon(w) {
  const u = w?.userData;
  if (!u) return;
  u.shot = 1;
  u.shotT = 0;
  u.heat = Math.min(1, (u.heat || 0) + (HEAT_PER_SHOT[u.weapon] ?? 0.1));
  if (u.flash) {
    u.flash.rotation.x = Math.random() * Math.PI * 2;
    u.flash.scale.setScalar(0.8 + Math.random() * 0.5);
  }
  if (u.drum) u.drumTarget = (u.drumTarget ?? u.drum.rotation.x) + Math.PI / 3;
  // a wisp of smoke (every other round for the machinegun)
  if (u.puffs && (u.weapon !== 'mg' || (u.mgPuff = !u.mgPuff))) {
    const p = u.puffs[u.puffCursor++ % u.puffs.length];
    p.position.copy(u.muzzle.position);
    p.userData.life = 0;
    p.userData.vx = 2 + Math.random() * 3;
    p.userData.vy = 3 + Math.random() * 3;
    p.userData.vz = (Math.random() - 0.5) * 2;
    p.visible = true;
  }
}

const HEAT_PER_SHOT = { mg: 0.065, sg: 0.32, rl: 0.25, gl: 0.2, rg: 0.35, pg: 0.06, bfg: 0.4 };

// a foregrip, tilted forward, with finger ribs and a cap
const foregrip = (g, x, y, color = DARK, cap = color) => tilted(g, x, y, -0.15, [
  [2.4, 5, 2.4, 0, 0, 0, color],
  [0.5, 0.6, 2.7, 1.3, 1.1, 0, color], [0.5, 0.6, 2.7, 1.3, -0.1, 0, color], [0.5, 0.6, 2.7, 1.3, -1.3, 0, color],
  [2.8, 0.6, 2.8, 0, -2.6, 0, cap],
]);

const BUILDERS = {
  // Chainsaw: a black two-stroke engine block with cooling fins and blood-red
  // panels, a wrap-around front handle, a long guide bar with a red glow line
  // and a chain of teeth that runs round it. Revving (animateWeapon: u.saw)
  // whips the chain round, shakes the whole saw and strobes it red.
  gt(g) {
    const s = new THREE.Group(); // (shaken by the engine: the rest of the gun code moves g)
    g.add(s);
    const RED = 0x8a1210;
    // own materials (the strobe drives them per saw, not every gun's)
    const glowMat = new THREE.MeshPhongMaterial({ color: 0x400404, emissive: 0xff1a0c, emissiveIntensity: 0.6, flatShading: true });
    const eyeMat = new THREE.MeshPhongMaterial({ color: 0x400404, emissive: 0xff2a10, emissiveIntensity: 0.8, flatShading: true });
    // engine block, a red side panel each side, cooling fins on top
    blk(s, 9, 5.6, 5, -1.6, 0.3, 0, GUNMETAL, { shiny: 40 });
    blk(s, 7.5, 3.2, 0.4, -1.6, 0.6, 2.65, RED, { shiny: 50 });
    blk(s, 7.5, 3.2, 0.4, -1.6, 0.6, -2.65, RED, { shiny: 50 });
    for (let k = 0; k < 6; k++) blk(s, 0.5, 1.3, 4.4, -5.2 + k * 1.25, 3.6, 0, DARK);
    blk(s, 2.4, 1.6, 5.4, 2.4, -2.1, 0, DARK); // the sprocket cover
    // two glowing slits on the side: the thing looks back at you
    for (const z of [2.9, -2.9]) for (const x of [-3.2, -0.6]) s.add(at(new THREE.Mesh(box(1.6, 0.45, 0.2), eyeMat), x, 1.4, z));
    // rear handle loop with a trigger, the starter cord grip, the exhaust
    blk(s, 6, 1.2, 1.5, -8.4, -1.4, 0, DARK);
    blk(s, 1.3, 4.6, 1.5, -11, 0.7, 0, DARK);
    blk(s, 4.4, 1.2, 1.5, -9.3, 2.6, 0, DARK);
    blk(s, 1.2, 1.3, 0.9, -7, -2.4, 0, RED, { shiny: 60 });
    blk(s, 2.6, 0.9, 0.9, -3, 3, 3.1, DARK);
    const pipe = at(xcyl(0.7, 0.9, 2.4, STEEL, { shiny: 80 }), -6.6, -1.6, -2.4);
    s.add(pipe);
    // the wrap-around front handle over the top and down one side, and
    // the chain brake guard in front of it
    const bar = new THREE.Mesh(new THREE.TorusGeometry(4.2, 0.5, 6, 18, Math.PI * 1.25), mat(DARK, { shiny: 30 }));
    bar.rotation.set(0, Math.PI / 2, Math.PI * 0.12);
    s.add(at(bar, 2.2, 0.6, 0));
    blk(s, 0.6, 4.2, 4.6, 3.8, 2.6, 0, RED, { shiny: 50 });
    // guide bar: a long flat steel blade with a round nose and a red glow
    // line down both faces
    blk(s, 20, 3.2, 0.5, 14, -0.4, 0, STEEL, { shiny: 110 });
    const nose = at(mesh(cyl(1.6, 1.6, 0.5, 12), STEEL, { shiny: 110 }), 24, -0.4, 0);
    nose.rotation.x = Math.PI / 2;
    s.add(nose);
    s.add(at(new THREE.Mesh(box(18, 0.4, 0.62), glowMat), 13.6, -0.4, 0));
    // the chain: teeth round the bar's edge (a stadium path), moved along it
    const teethMat = mat(0xb8bcc4, { shiny: 120 });
    const rakerMat = mat(0x5a1010, { shiny: 60 });
    const teeth = [];
    for (let k = 0; k < 40; k++) {
      const t = new THREE.Mesh(k % 2 ? box(1.1, 1.1, 1.1) : cone(0.7, 1.6, 4), k % 4 === 0 ? rakerMat : teethMat);
      s.add(t);
      teeth.push(t);
    }
    g.userData.saw = sawRig(s, teeth, glowMat, eyeMat);
    return [24, -0.4, 0];
  },

  // "Tusker": a rotary cannon. Six barrels spin inside clamp collars under
  // a slotted shroud, fed by a glowing belt from the ammo box; two orange
  // heat-sink tusks sweep forward off the front.
  mg(g) {
    // receiver: a lower block and a narrower upper one, stepped
    blk(g, 12, 3.4, 5.4, 0.5, -0.1, 0, GUNMETAL, { shiny: 40 });
    blk(g, 11.4, 2.5, 5.0, 0.2, 2.9, 0, GUNMETAL, { shiny: 40 });
    g.add(at(tilt(mesh(box(8, 2.4, 4.6), PANEL, { shiny: 40 }), -0.12), -1, 4.6, 0));
    sidePlates(g, 1.5, 2.2, 8, 2.2, 5.4, ORANGE[0], [0, 3.5]);
    glowStrips(g, 0, -0.9, 7, 5.4, ORANGE);
    vents(g, -3.9, 1.6, 4, 0.9, 5.4, { h: 0.5, len: 0.55, rows: 3, rowStep: 0.8 }); // cooling vents
    const spin = at(new THREE.Group(), 7, 1.2, 0);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      spin.add(at(xcyl(0.55, 0.55, 16, 0x3a3d44, { shiny: 60, heat: true }, 6), 8, Math.cos(a) * 1.7, Math.sin(a) * 1.7));
      spin.add(at(xcyl(0.3, 0.3, 0.3, 0x050505), 16.1, Math.cos(a) * 1.7, Math.sin(a) * 1.7)); // bore
    }
    for (const x of [2, 9, 15.5]) blockCollar(spin, x, 0, 2.2, 0.55, 0.9, STEEL); // clamp collars
    spin.add(at(xcyl(0.9, 0.9, 16, DARK), 8, 0, 0));
    g.add(spin);
    g.userData.spin = spin;
    // slotted shroud over the barrels, on side rails, with a front lip
    blk(g, 11, 0.8, 5, 12.5, 4.3, 0, PANEL, { shiny: 40 });
    for (let i = 0; i < 5; i++) blk(g, 1, 0.9, 3.6, 8.8 + i * 1.9, 4.35, 0, DARK);
    for (const z of [-1, 1]) blk(g, 11, 0.6, 0.4, 12.5, 3.7, z * 2.55, GUNMETAL, { shiny: 40 });
    blk(g, 0.8, 1.4, 5.2, 17.9, 4.0, 0, GUNMETAL, { shiny: 40 });
    blk(g, 1.4, 3.2, 5, 7.4, 2.9, 0, PANEL);
    bolts(g, [[7.4, 4.0], [7.4, 1.8]], 5);
    // heat-sink tusks on mounting blocks
    for (const sz of [-1, 1]) {
      const tusk = at(new THREE.Group(), 20, -0.6, sz * 2.8);
      tusk.add(at(tilt(mesh(box(5, 1.1, 0.9), GUNMETAL, { shiny: 60 }), 0.25), 0, 0, 0));
      tusk.add(at(tilt(mesh(box(3.2, 0.8, 0.7), ORANGE[0], glowOpts(ORANGE[1], 1.3)), 0.6), 3.4, 1.2, 0));
      blk(tusk, 1.6, 1.8, 1.3, -2.4, -0.7, 0, GUNMETAL, { shiny: 60 });
      g.add(tusk);
    }
    // ammo box: body, lid, corner protectors, latch and a base band; the
    // glowing belt feeding it
    blk(g, 6.5, 4.6, 3.4, 0, -3.1, 4.4, DARK, { shiny: 30 });
    blk(g, 6.8, 0.8, 3.7, 0, -0.9, 4.4, ORANGE[0], { shiny: 70 });
    blk(g, 6.7, 0.5, 3.6, 0, -5.1, 4.4, GUNMETAL, { shiny: 40 });
    for (const x of [-3.2, 3.2]) blk(g, 0.6, 4.6, 0.6, x, -3.0, 6.05, STEEL, { shiny: 60 });
    blk(g, 0.9, 1.2, 0.45, 0, -1.75, 6.2, STEEL, { shiny: 60 });
    g.add(at(mesh(box(4.4, 0.7, 0.3), ORANGE[0], glowOpts(ORANGE[1])), 0, -3, 6.15));
    for (let i = 0; i < 5; i++) blk(g, 1, 1.5, 0.8, -1.8 + i * 1.1, 0.5 - Math.sin(i * 0.6) * 0.8, 3.1, BRASS, { shiny: 80 });
    // carry handle with a ridged grip, grip, stepped rear stock
    blk(g, 6, 1.2, 1.4, 0.5, 6.8, 0, STEEL, { shiny: 60 });
    for (let i = 0; i < 3; i++) blk(g, 0.5, 0.35, 1.6, -1.5 + i * 2, 7.5, 0, DARK);
    for (const x of [-2, 3]) blk(g, 1, 2, 1, x, 5.9, 0, STEEL, { shiny: 60 });
    pistolGrip(g, -2.5, DARK, ORANGE[0]);
    blk(g, 7, 3.4, 3.4, -8.5, 0.5, 0, GUNMETAL, { shiny: 40 });
    blk(g, 5, 1, 3.0, -9.3, 2.7, 0, GUNMETAL, { shiny: 40 });
    for (let i = 0; i < 3; i++) blk(g, 1.6, 1.5, 3.6, -12.6, 2.35 - i * 1.75, 0, DARK);
    bolts(g, [[-6, 1.4], [-10.8, 1.4]], 3.4);
    return [24, 1.2, 0];
  },

  // "Double Tap": a combat shotgun. Twin barrels in a stepped, vented
  // shroud with a ported brake, shells glowing red in the side saddle, a
  // ribbed pump that racks after every shot over a magazine tube, loop
  // stock, a red-dot sight on a rail and iron sights.
  sg(g) {
    blk(g, 7.5, 5.4, 5.6, 6.25, 1.4, 0, GUNMETAL, { shiny: 40 });   // shroud: rear
    blk(g, 1, 5.9, 6.0, 10.5, 1.4, 0, PANEL, { shiny: 50 });        // collar
    blk(g, 6.5, 4.8, 5.0, 14.25, 1.4, 0, GUNMETAL, { shiny: 40 });  // front, slimmer
    for (let i = 0; i < 3; i++) blk(g, 1.4, 0.4, 3.4, 4 + i * 2.2, 4.15, 0, DARK); // top vents
    for (let i = 0; i < 3; i++) blk(g, 1.2, 0.4, 3, 12.3 + i * 2, 3.85, 0, DARK);
    sidePlates(g, 6.25, 2.6, 7.5, 1.6, 5.6, RED[0], [6.25]);
    vents(g, 14.4, 2.2, 3, 1.8, 5.0, { h: 0.5, len: 1.2 });
    ironSights(g, 16.9, 4.05, 10.5, 4.6);
    for (const y of [2.6, 0.3]) g.add(at(xcyl(1.4, 1.4, 4, 0x33363c, { shiny: 60, heat: true }), 18.8, y, 0));
    blk(g, 0.8, 4.2, 3.2, 19.2, 1.45, 0, PANEL, { shiny: 50 }); // barrel band
    // ported muzzle brake: two plates, bars across, dark ports between
    for (const x of [20.35, 22.05]) blk(g, 0.9, 6, 5.8, x, 1.4, 0, PANEL, { shiny: 50 });
    for (const y of [-1.3, 1.4, 4.1]) blk(g, 2.6, 0.6, 5.8, 21.2, y, 0, PANEL, { shiny: 50 });
    blk(g, 0.8, 5.2, 5.0, 21.2, 1.4, 0, DARK);
    for (const y of [2.6, 0.3]) g.add(at(xcyl(0.9, 0.9, 0.2, 0x050505), 22.55, y, 0)); // bores
    // receiver: body, top cover, ejection port and bolt handle
    blk(g, 9, 5, 5.4, -1, 0.7, 0, PANEL, { shiny: 40 });
    blk(g, 8.4, 1, 4.6, -1, 3.7, 0, GUNMETAL, { shiny: 40 });
    blk(g, 2.6, 1.3, 0.3, 0.5, 2.2, -2.75, DARK);
    blk(g, 0.8, 0.6, 0.9, -0.6, 2.2, -3.2, PANEL, { shiny: 50 });
    bolts(g, [[-4.8, 2.6], [2.8, 2.6]], 5.4);
    // shell saddle
    blk(g, 8.4, 2.4, 0.6, -1, 1.4, 3, DARK);
    for (const y of [2.85, -0.05]) blk(g, 8.8, 0.35, 1.0, -1, y, 3.2, PANEL, { shiny: 50 });
    for (let i = 0; i < 4; i++) {
      const o = at(mesh(cyl(0.85, 0.85, 1.4, 6), RED[0], glowOpts(RED[1], 0.9)), -3.8 + i * 1.9, 1.4, 3.1);
      o.rotation.x = Math.PI / 2;
      g.add(o);
    }
    glowStrips(g, -1, -1.3, 6, 5.4, RED);
    // magazine tube under the barrels, on a bracket, with an end cap
    g.add(at(xcyl(1.1, 1.1, 5, PANEL, { shiny: 50 }), 15.6, -2.0, 0));
    blk(g, 0.8, 2.6, 2.6, 18.2, -2.0, 0, GUNMETAL, { shiny: 50 });
    blk(g, 0.8, 1.6, 2.2, 14.6, -0.9, 0, GUNMETAL, { shiny: 50 });
    const pump = new THREE.Group(); // slides back after every shot
    pump.add(at(mesh(box(8, 2.8, 5), DARK, { shiny: 30 }), 9, -2.4, 0));
    for (let i = 0; i < 5; i++) pump.add(at(mesh(box(0.5, 3, 5.2), PANEL), 6 + i * 1.5, -2.4, 0));
    g.add(pump);
    g.userData.pump = pump;
    topRail(g, 1, 4.45, 8, 2);
    holoSight(g, 1, 5.3, RED);
    pistolGrip(g, -4, DARK, RED[0]);
    loopStock(g, -6, 10, GUNMETAL, RED[0]);
    return [22.6, 1.4, 0];
  },

  // "Thumper": a revolver-drum grenade launcher. Six chambers with glowing
  // lime warheads turn one step per shot inside a strapped frame; a short
  // hexagonal barrel with a lit throat and hazard bands.
  gl(g) {
    const OLIVE = 0x4e5a2c;
    const hex = new THREE.CylinderGeometry(3.4, 3.4, 10, 6);
    const barrel = at(mesh(hex, OLIVE, { shiny: 30 }), 10, 1.8, 0);
    barrel.rotation.z = -Math.PI / 2;
    g.add(barrel);
    g.add(at(xcyl(4.2, 3.8, 2, GUNMETAL, { shiny: 50 }, 10), 15.6, 1.8, 0)); // mouth
    g.add(at(xcyl(2.6, 2.6, 0.5, 0x0a0a0a, { heat: true }, 10), 16.7, 1.8, 0));
    g.add(at(xring(2.7, 0.3, LIME[0], glowOpts(LIME[1], 1.3)), 16.5, 1.8, 0));
    hazard(g, 7, 3.5, 4, 3);
    // a block collar and a bracket bar along the top of the barrel
    blockCollar(g, 12.6, 1.8, 3.45, 0.6, 1, GUNMETAL, { shiny: 50 });
    blk(g, 7, 0.7, 1.6, 10.2, 5.65, 0, GUNMETAL, { shiny: 50 });
    for (const x of [7.4, 13]) blk(g, 0.7, 0.9, 1.2, x, 5.0, 0, GUNMETAL, { shiny: 50 });
    const drum = at(new THREE.Group(), -1.5, 1.8, 0);
    drum.add(xcyl(4.6, 4.6, 5.5, DARK, { shiny: 50 }, 6));
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      drum.add(at(xcyl(1.3, 1.3, 5.7, PANEL), 0, Math.cos(a) * 2.9, Math.sin(a) * 2.9));
      drum.add(at(mesh(ico(1.1, 0), LIME[0], glowOpts(LIME[1], 0.9)), 2.9, Math.cos(a) * 2.9, Math.sin(a) * 2.9));
    }
    g.add(drum);
    g.userData.drum = drum;
    // frame around the drum: bars with a raised spine, bolted posts
    blk(g, 13, 1.2, 4, 1.5, 6.9, 0, GUNMETAL, { shiny: 40 });
    blk(g, 13, 1.2, 4, 1.5, -3.3, 0, GUNMETAL, { shiny: 40 });
    blk(g, 11, 0.6, 2.2, 1, 7.8, 0, PANEL);
    for (const x of [-5, 3]) blk(g, 1.4, 11.4, 4.2, x, 1.8, 0, PANEL, { shiny: 40 });
    bolts(g, [[-5, 6], [-5, -2.4], [3, 6], [3, -2.4]], 4.2);
    glowStrips(g, 1.5, 6.9, 10, 4, LIME);
    // flip-up ladder sight, rear notch, foregrip, grip, stock
    blk(g, 1.4, 0.5, 2.6, 7, 7.75, 0, DARK);
    for (const z of [-1, 1]) blk(g, 0.4, 2.8, 0.4, 7, 9.2, z, DARK);
    for (const y of [8.6, 9.6]) blk(g, 0.4, 0.3, 2.4, 7, y, 0, DARK);
    g.add(at(mesh(box(0.5, 0.5, 2.4), LIME[0], glowOpts(LIME[1])), 7, 10.6, 0));
    for (const z of [-1, 1]) blk(g, 0.6, 0.9, 0.6, -3.6, 8.5, z * 0.55, DARK);
    foregrip(g, 10, -3, DARK, OLIVE);
    pistolGrip(g, -7, DARK, OLIVE);
    loopStock(g, -9, 8, OLIVE);
    return [17, 1.8, 0];
  },

  // "Jaws": a shark-nosed launcher. Armoured tube in slate and white with a
  // hinged lower jaw that snaps open on each shot, steel teeth, a red
  // targeting eye, a fin-shaped sight and a flared exhaust.
  rl(g) {
    const SLATE = 0x4e6072, WHITE = 0xd8dce0;
    g.add(at(xcyl(3.3, 3.5, 24, SLATE, { shiny: 40 }, 10), 5, 1.8, 0));
    // top armour: three plates with gaps, a spine along them
    for (const [x0, x1] of [[-3, 2.8], [3.2, 8.8], [9.2, 15]]) blk(g, x1 - x0, 1.6, 5.6, (x0 + x1) / 2, 5, 0, WHITE, { shiny: 60 });
    blk(g, 17, 0.5, 1.6, 6, 6.0, 0, SLATE, { shiny: 40 });
    sidePlates(g, 6, 1.4, 14, 3, 7.2, WHITE, [2, 9]);
    glowStrips(g, 6, -0.5, 12, 7.3, RED);
    blockCollar(g, -4.6, 1.8, 3.55, 0.6, 1.2, SLATE, { shiny: 40 });
    // the head: a stepped upper snout with nostrils, hinged jaw, teeth
    tilted(g, 18.5, 3.6, -0.12, [
      [7, 2.4, 7.4, 0, -0.3, 0, SLATE, { shiny: 50 }],
      [4.6, 0.9, 6.2, -1, 1.35, 0, SLATE, { shiny: 50 }],
      [2.2, 0.6, 5.2, 2.6, 1.2, 0, SLATE, { shiny: 50 }],
      [0.6, 0.4, 0.8, 3.1, 1.55, 1.2, DARK], [0.6, 0.4, 0.8, 3.1, 1.55, -1.2, DARK],
    ]);
    const jaw = at(new THREE.Group(), 16.5, -1, 0); // hinged at the back: snaps open on a shot
    jaw.add(at(mesh(box(6.4, 1.8, 7.2), WHITE, { shiny: 60 }), 2.6, -0.6, 0));
    blk(jaw, 3.4, 0.8, 6, 2.2, -1.8, 0, WHITE, { shiny: 60 });
    for (let i = 0; i < 5; i++) {
      const t = blk(jaw, 0.55, 1.3, 0.55, 1 + i * 1.2, 0.6, (i % 2 ? 1 : -1) * 2.6, 0xc8ccd4, { shiny: 110 });
      t.rotation.y = Math.PI / 4;
    }
    jaw.rotation.z = -0.18;
    g.add(jaw);
    g.userData.jaw = jaw;
    g.add(at(xcyl(3, 3, 0.6, 0x3a0808, { heat: true }, 10), 21.3, 1.8, 0)); // throat
    { const o = at(mesh(cone(1.1, 2.6, 6), 0xd02a1a, glowOpts(0x801010, 0.6)), 20.5, 1.8, 0); o.rotation.z = -Math.PI / 2; g.add(o); } // warhead
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      if (Math.sin(a) < -0.4) continue; // the jaw has its own
      const tooth = at(mesh(box(0.6, 1.5, 0.6), 0xc8ccd4, { shiny: 110 }), 21.6, 1.8 + Math.cos(a) * 3.1, Math.sin(a) * 3.1);
      tooth.lookAt(tooth.position.x, 1.8, 0); tooth.rotateX(Math.PI / 2); tooth.rotateY(Math.PI / 4);
      g.add(tooth);
    }
    for (const sz of [-1, 1]) { // targeting eyes under a brow, gills
      g.add(at(mesh(box(1.2, 1, 0.4), RED[0], glowOpts(RED[1], 1.4)), 17.5, 4, sz * 3.75));
      blk(g, 2.2, 0.5, 0.7, 17.4, 4.75, sz * 3.7, SLATE, { shiny: 50 });
      for (let k = 0; k < 3; k++) blk(g, 0.3, 2.2, 0.3, 13.6 - k * 1.1, 1.4, sz * 3.75, DARK);
    }
    // fin sight
    const fin = at(mesh(cone(2.6, 5.5, 3), SLATE, { shiny: 40 }), 6, 7.4, 0);
    fin.scale.set(1, 1, 0.25); fin.rotation.z = 0.35; g.add(fin);
    g.add(at(mesh(box(0.3, 0.8, 1.4), RED[0], glowOpts(RED[1])), 7.2, 7.6, 0));
    // exhaust venturi with a flange, grips, layered shoulder pad
    g.add(at(xcyl(3.3, 4.3, 3.2, DARK, { heat: true }, 10), -8.6, 1.8, 0));
    blockCollar(g, -7.2, 1.8, 3.6, 0.6, 0.8, DARK, { shiny: 40 });
    blk(g, 4, 3.2, 7.6, -3, -1.2, 0, WHITE, { shiny: 60 });
    blk(g, 4.2, 0.9, 7.8, -3, -3.2, 0, DARK);
    bolts(g, [[-4, -0.2], [-2, -0.2]], 7.6);
    pistolGrip(g, 0, DARK, RED[0]);
    foregrip(g, 10, -3.2);
    return [22, 1.8, 0];
  },

  // "Stormcaller": a black and hazard-yellow arc projector. Glowing energy
  // cells behind the shroud's windows, a power canister under the body,
  // and a coil emitter held in three claw prongs that flex open while it
  // fires.
  lg(g) {
    const BLACK = 0x17181c, YELLOW = 0xf0b020, blue = 0x7fd0ff;
    const glowBlue = { emissive: 0x2a7aff, glow: 1.1 };
    // receiver in two blocks, a tilted rear hump, yellow armour plates
    blk(g, 9.6, 5, 4.2, -1.2, 1.4, 0, BLACK, { shiny: 40 });
    blk(g, 10, 4.4, 4.2, 8.9, 1.1, 0, BLACK, { shiny: 40 });
    g.add(at(tilt(mesh(box(8, 3, 4), BLACK, { shiny: 40 }), -0.2), -3, 4.3, 0));
    g.add(at(tilt(mesh(box(5, 0.6, 4.2), YELLOW, { shiny: 70 }), -0.2), -2.4, 5.9, 0));
    sidePlates(g, 6.5, 2, 13, 2.6, 4.4, YELLOW, [4, 8.5]);
    for (const z of [-2.2, 2.2]) {
      blk(g, 8, 1.1, 0.5, 9, -0.3, z, YELLOW, { shiny: 70 });
      g.add(at(mesh(box(7, 0.4, 0.4), blue, glowBlue), -1.5, 0.1, z * 1.02)); // glow strips
      g.add(at(mesh(box(3, 0.35, 0.4), blue, glowBlue), 11, 3.5, z * 1.02));
    }
    vents(g, -3.5, 2.0, 4, 0.8, 4.2, { h: 0.5, rows: 3, rowStep: 0.8, color: BLACK });
    topRail(g, 8, 3.55, 9, 1.8, BLACK);
    // barrel shroud with energy cells glowing through its windows
    blk(g, 5.5, 4.6, 4.4, 16, 1.4, 0, BLACK, { shiny: 40 });
    g.add(at(mesh(box(4.4, 2.2, 4.9), blue, { emissive: 0x3a8aff, glow: 1.4 }), 16, 1.4, 0));
    for (const x of [14.7, 16, 17.3]) blk(g, 0.4, 2.5, 5.0, x, 1.4, 0, BLACK);
    blk(g, 5.6, 0.5, 4.5, 16, 3.8, 0, YELLOW, { shiny: 70 });
    // coil emitter on a bracket
    g.add(at(xcyl(2, 2, 4.4, BLACK, { shiny: 50 }), 20.6, 1.4, 0));
    for (let i = 0; i < 3; i++) g.add(at(xring(2.15, 0.35, STEEL, { shiny: 90, heat: true }), 19.1 + i * 1.5, 1.4, 0));
    g.add(at(xcyl(1.2, 1.2, 4.8, 0xd0f0ff, { emissive: 0x4aa0ff, glow: 1.6 }), 20.8, 1.4, 0));
    blk(g, 3.6, 0.9, 1.8, 20.2, -0.9, 0, BLACK, { shiny: 50 });
    blk(g, 0.8, 0.9, 2.0, 22.2, -0.9, 0, YELLOW, { shiny: 70 });
    // three claw prongs around the emitter
    const prongs = [];
    for (let k = 0; k < 3; k++) {
      const root = at(new THREE.Group(), 21.5, 1.4, 0);
      root.rotation.x = (k / 3) * Math.PI * 2 + Math.PI / 2;
      const pivot = at(new THREE.Group(), 0, 2.2, 0);
      pivot.add(at(tilt(mesh(box(4, 0.9, 1.2), BLACK, { shiny: 50 }), 0.3), 1.8, 0.6, 0));
      pivot.add(at(tilt(mesh(box(3.6, 0.8, 1.1), BLACK, { shiny: 50 }), -0.4), 5, 0.8, 0));
      pivot.add(at(tilt(mesh(box(1.5, 0.7, 1), YELLOW, { shiny: 70 }), -0.8), 7, -0.1, 0));
      root.add(pivot);
      g.add(root);
      prongs.push(pivot);
    }
    g.userData.prongs = prongs;
    const arc = at(mesh(ico(1.5, 1), 0xd8e8ff, { emissive: 0x8a9aff, glow: 1.4 }), 25.6, 1.4, 0);
    g.add(arc);
    g.userData.arc = arc;
    // scope on its mounts, with turret knobs
    g.add(at(xcyl(1.4, 1.4, 12, BLACK, { shiny: 60 }), 3.5, 7.6, 0));
    g.add(at(xcyl(1.7, 1.5, 2, BLACK, { shiny: 60 }), 10.2, 7.6, 0));
    g.add(at(xring(1.5, 0.3, YELLOW, { shiny: 70 }), 6.5, 7.6, 0));
    blk(g, 4, 0.5, 1.2, 2, 9, 0, YELLOW, { shiny: 70 });
    blk(g, 1.1, 1, 1.1, 5.2, 9.2, 0, BLACK, { shiny: 60 });
    blk(g, 1.1, 1.1, 1, 5.2, 7.6, 1.7, BLACK, { shiny: 60 });
    { const lens = at(mesh(cyl(1.3, 1.3, 0.3, 8), blue, glowBlue), 11.3, 7.6, 0); lens.rotation.z = Math.PI / 2; g.add(lens); }
    for (const x of [-0.5, 7]) blk(g, 1.3, 2.4, 1.8, x, 5.6, 0, BLACK);
    // power canister slung under the body, its end cap glowing
    const can = at(new THREE.Group(), 6, -3.4, 0);
    can.rotation.z = 0.55;
    can.add(mesh(cyl(1.9, 1.9, 5, 10), BLACK, { shiny: 50 }));
    for (const y of [-1.2, 1.2]) can.add(at(mesh(cyl(2.05, 2.05, 0.5, 10), STEEL, { shiny: 80 }), 0, y, 0));
    can.add(at(mesh(cyl(1.75, 1.75, 1.2, 10), 0xd0ecff, { emissive: 0x3a8aff, glow: 1.5 }), 0, -3, 0));
    g.add(can);
    // grip, trigger guard, skeletal stock with a riser and a butt plate
    pistolGrip(g, -5.5, BLACK, YELLOW);
    blk(g, 11, 1.6, 2.6, -13.5, 3.4, 0, BLACK);
    blk(g, 5, 0.6, 2.2, -15, 4.5, 0, BLACK);
    blk(g, 2, 8, 3.2, -19.8, 0.8, 0, 0x26282e);
    for (let i = 0; i < 4; i++) blk(g, 0.7, 1.8, 3.4, -21.1, 3.9 - i * 2.05, 0, BLACK);
    g.add(at(tilt(mesh(box(12, 1.6, 2.4), BLACK), 0.35), -13.5, -0.8, 0));
    blk(g, 1.2, 4.6, 2.2, -10, 1.4, 0, BLACK);
    bolts(g, [[-10, 2.8], [-10, 0]], 2.2, BLACK);
    blk(g, 2.6, 1, 3.3, -20, 4.4, 0, YELLOW, { shiny: 70 });
    return [26, 1.4, 0];
  },

  // "Longbow": a heavy gunmetal coilgun. A rack of pinched magnetic coil
  // ribs runs down the front between two long rails; each shot ripples a
  // flash from breech to muzzle, then the windings visibly recharge.
  rg(g) {
    const green = 0x40ff70, RIB = 0x6a7078;
    // receiver, top cover, magazine with ribs and a base plate
    blk(g, 18, 6, 4.4, 1, 1.4, 0, GUNMETAL, { shiny: 40 });
    blk(g, 17, 1, 2.8, 2, 4.9, 0, PANEL, { shiny: 40 });
    blk(g, 3, 4.6, 2.6, 2.4, -3.5, 0, DARK);
    for (let i = 0; i < 3; i++) blk(g, 3.2, 0.35, 2.8, 2.4, -2.4 - i * 1.1, 0, PANEL);
    blk(g, 3.4, 0.6, 3.0, 2.4, -5.9, 0, GUNMETAL, { shiny: 40 });
    for (const z of [-2.25, 2.25]) {
      blk(g, 6, 1.6, 0.3, 3, 2.3, z, DARK); // ejection slot
      for (let i = 0; i < 4; i++) blk(g, 0.3, 1.2, 0.35, 0.9 + i * 1.4, 2.3, z * 1.01, PANEL);
      for (const [x, y] of [[-5.4, 0.9], [-4.6, 0.9], [-5.4, 0.1], [-4.6, 0.1]]) blk(g, 0.55, 0.55, 0.3, x, y, z * 1.02, 0x7a818b);
    }
    bolts(g, [[-6.8, 3.6], [8.6, 3.6], [8.6, -0.9]], 4.4);
    // coil rack: pinched rib pairs, glowing windings between them
    const coils = [];
    for (let i = 0; i < 11; i++) {
      const x = 10 + i * 1.65;
      g.add(at(tilt(mesh(box(1.05, 3.4, 5.6), RIB, { shiny: 60, heat: true }), 0.12), x, 3.1, 0));
      g.add(at(tilt(mesh(box(1.05, 3.4, 5.6), RIB, { shiny: 60, heat: true }), -0.12), x, -0.4, 0));
      if (i < 10) {
        const c = at(xcyl(1.8, 1.8, 0.55, new THREE.MeshLambertMaterial({ color: green, emissive: 0x20c050 })), x + 0.83, 1.35, 0);
        g.add(c);
        coils.push(c);
      }
    }
    g.userData.coils = coils;
    g.add(at(xcyl(0.8, 0.8, 18, 0x9affb8, { emissive: 0x30e060, glow: 0.9 }), 18.3, 1.35, 0)); // the rail core
    blk(g, 19.5, 1.1, 3, 18.3, 5.2, 0, PANEL, { shiny: 50 }); // top spine
    blk(g, 19, 1.5, 3.8, 18.3, -2.7, 0, GUNMETAL, { shiny: 40 }); // bottom rail
    for (let i = 0; i < 6; i++) blk(g, 0.35, 1.6, 3.9, 10.5 + i * 3.2, -2.7, 0, DARK);
    // the long side rails the coils ride between
    for (const z of [-1, 1]) for (const y of [4.55, -1.85]) blk(g, 19, 0.6, 0.5, 18.3, y, z * 3.05, PANEL, { shiny: 50 });
    // front cap, stepped, and the muzzle
    blk(g, 1.6, 9, 6, 28, 1.3, 0, GUNMETAL, { shiny: 40 });
    blk(g, 0.6, 6.6, 4.6, 29.1, 1.3, 0, GUNMETAL, { shiny: 40 });
    bolts(g, [[28, 5.1], [28, -2.5]], 6);
    g.add(at(xring(1.3, 0.35, green, { emissive: 0x30ff60, glow: 1.3 }), 29.5, 1.35, 0));
    // sight on a rail
    topRail(g, -1, 5.65, 9, 2.0, PANEL);
    holoSight(g, 0, 6.7, [0x5ad8ff, 0x2a9aff]);
    pistolGrip(g, -5, DARK, PANEL);
    loopStock(g, -8, 10, GUNMETAL);
    return [29.6, 1.35, 0];
  },

  // Plasma gun: a sleek white rifle. A glass canister rides on top, a column
  // of glowing plasma through it round a bright core; the muzzle is a stack
  // of cyan emitter rings inside a split shroud.
  pg(g) {
    const WHITE = 0xe2e8ef;
    blk(g, 8, 4.6, 4.6, -0.5, 0, 0, WHITE, { shiny: 60 });
    blk(g, 1, 3.8, 4.2, 4, 0, 0, DARK);
    blk(g, 8.2, 4.2, 4.4, 8.6, 0.1, 0, WHITE, { shiny: 60 });
    blk(g, 17, 1.4, 4.8, 4, -2.2, 0, DARK);
    sidePlates(g, 5, 0.4, 9, 1.4, 4.6, 0x2a3a5a, [3, 7]);
    glowStrips(g, 4, -1.2, 14, 4.8, CYAN);
    bolts(g, [[-3.8, 1.6], [-3.8, -1.0]], 4.6);
    // split shroud with front lips and vent slots, emitter rings
    for (const z of [-1.9, 1.9]) {
      blk(g, 6, 3.6, 0.8, 15.5, 0.6, z, WHITE, { shiny: 60 });
      blk(g, 1, 4.2, 1.1, 18.3, 0.6, z, WHITE, { shiny: 60 });
      for (let i = 0; i < 3; i++) blk(g, 1, 0.4, 0.3, 13.9 + i * 1.6, 1.6, z * 1.2, DARK);
    }
    g.add(at(xcyl(1.2, 1.6, 6, DARK, { heat: true }), 15, 0.6, 0));
    for (let i = 0; i < 3; i++) g.add(at(xring(1.5, 0.35, CYAN[0], glowOpts(CYAN[1], 1.2)), 13.5 + i * 1.6, 0.6, 0));
    const tank = at(new THREE.Group(), 3, 5, 0);
    tank.add(mesh(cyl(2.8, 2.8, 8, 10), 0x88ccff, { opacity: 0.35, shiny: 100 }));
    tank.rotation.z = Math.PI / 2;
    const core = mesh(ico(1.7, 1), CYAN[0], { emissive: CYAN[1], glow: 1.3 });
    tank.add(core);
    tank.add(mesh(cyl(1.1, 1.1, 7.2, 8), 0xa8e8ff, { emissive: 0x3aa0e8, glow: 0.8 })); // the plasma column
    for (const x of [-4, 4]) tank.add(at(mesh(cyl(3.1, 3.1, 0.8, 10), GUNMETAL, { shiny: 80 }), 0, x, 0));
    tank.add(at(mesh(cyl(0.9, 0.9, 9.6, 6), GUNMETAL, { shiny: 80 }), 0, 0, -2.9)); // spine
    g.add(tank);
    for (const x of [-0.6, 6.6]) blk(g, 1.4, 1.6, 2.4, x, 2.8, 0, WHITE, { shiny: 60 }); // tank mounts
    pistolGrip(g, -1.5, DARK, CYAN[0]);
    loopStock(g, -4.5, 8, WHITE, DARK);
    return [18.5, 0.6, 0];
  },

  // "Greenheart": a heavy orb cannon. Armoured green-black housing with lit
  // seams and heat-sink fins, a caged orb that throbs and spins in front,
  // held by clamp claws out of a square bezel.
  bfg(g) {
    const ARMOR = 0x252a24;
    blk(g, 16, 9, 9, 2, 1.5, 0, ARMOR, { shiny: 40 });
    blk(g, 12, 1, 7, 1, 6.3, 0, ARMOR, { shiny: 40 });
    sidePlates(g, 3, 2.6, 12, 4, 9, 0x3a4a34, [0, 5]);
    glowStrips(g, 2, -1.2, 13, 9.1, GREEN);
    glowStrips(g, 2, 5.2, 13, 9.1, GREEN);
    for (let i = 0; i < 5; i++) blk(g, 0.6, 2.2, 7, -4 + i * 2, 7.6, 0, PANEL, { shiny: 50 }); // fins
    blockCollar(g, 10.4, 1.8, 4.4, 0.9, 0.8, ARMOR, { shiny: 40 }); // bezel
    const cage = at(new THREE.Group(), 15, 1.8, 0);
    const orb = mesh(ico(4, 1), 0xb0ffb0, { emissive: GREEN[1], glow: 1.4 });
    cage.add(orb);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      cage.add(at(mesh(box(10, 0.7, 0.7), STEEL, { shiny: 80 }), 0, Math.cos(a) * 5, Math.sin(a) * 5));
    }
    cage.add(at(xring(5.2, 0.7, STEEL, { shiny: 80 }), -4.5, 0, 0));
    cage.add(at(xring(5.2, 0.7, GREEN[0], glowOpts(GREEN[1])), 4.5, 0, 0));
    g.add(cage);
    g.userData.orb = orb;
    g.userData.cage = cage;
    for (const sy of [-1, 1]) { // clamp claws on knuckle blocks
      const claw = at(new THREE.Group(), 10, 1.8 + sy * 5.2, 0);
      claw.add(at(tilt(mesh(box(6, 1.4, 3.6), ARMOR, { shiny: 40 }), sy * -0.2), 2.6, 0, 0));
      blk(claw, 1.8, 2, 4.2, 0.2, 0, 0, ARMOR, { shiny: 40 });
      claw.add(at(mesh(box(1, 1, 3.8), GREEN[0], glowOpts(GREEN[1])), 5.4, -sy * 0.6, 0));
      g.add(claw);
    }
    blk(g, 8, 1.4, 1.4, 2, 9.4, 0, STEEL, { shiny: 60 }); // top handle
    for (let i = 0; i < 3; i++) blk(g, 0.5, 0.3, 1.6, 0 + i * 2, 10.2, 0, DARK);
    for (const x of [-1.5, 5.5]) blk(g, 1.2, 1.4, 1.2, x, 8.4, 0, STEEL, { shiny: 60 });
    bolts(g, [[-5.4, 5.3], [9.4, 5.3], [-5.4, -2.3], [9.4, -2.3]], 9);
    pistolGrip(g, -1, DARK, GREEN[0]);
    // stepped rear block with an end cap and vent rows
    blk(g, 4, 7, 7, -8, 1, 0, ARMOR, { shiny: 40 });
    blk(g, 1, 5.4, 5.6, -10.4, 1, 0, DARK);
    vents(g, -8, 1.2, 3, 1, 7, { h: 0.5, len: 0.6, rows: 3, rowStep: 1.2 });
    return [21, 1.8, 0];
  },
};

// Moving parts. `firing`: trigger held (barrels spin up), t: seconds.
export function animateWeapon(w, dt, firing, t) {
  const u = w?.userData;
  if (!u) return;
  if (u.spin) {
    u.spinSpeed = Math.max(0, Math.min(40, (u.spinSpeed || 0) + (firing ? 90 : -30) * dt));
    u.spin.rotation.x += u.spinSpeed * dt;
  }
  if (u.drum && u.drumTarget != null) u.drum.rotation.x += (u.drumTarget - u.drum.rotation.x) * Math.min(1, dt * 14);
  shotFx(u, dt);
  if (u.orb) { u.orb.rotation.x += dt * 1.5; u.orb.rotation.y += dt * 2.2; u.orb.scale.setScalar(1 + Math.sin(t * 6) * 0.08); }
  if (u.cage) u.cage.rotation.x += dt * (firing ? 4 : 0.6);
  if (u.arc) u.arc.scale.setScalar(0.8 + Math.random() * (firing ? 0.8 : 0.3));
  // Stormcaller's claws flex open and chatter while it fires
  if (u.prongs) {
    u.open = (u.open || 0) + ((firing ? 1 : 0) - (u.open || 0)) * Math.min(1, dt * 10);
    for (const p of u.prongs) p.rotation.z = u.open * (0.18 + (Math.random() - 0.5) * 0.08);
  }
  // Longbow's windings: a flash runs breech to muzzle, then they recharge
  if (u.coils) {
    const n = u.coils.length, charge = Math.min(1, u.shotT / 1.5);
    u.coils.forEach((c, i) => {
      const k = u.shotT - (i / n) * 0.12;
      const flash = k >= 0 && k < 0.25 ? 1 - k / 0.25 : 0;
      c.material.emissiveIntensity = 0.25 + 0.9 * charge * (0.8 + 0.2 * Math.sin(t * 6 - i * 0.6)) + flash * 3;
    });
  }
  // a held gun's merged glows (bakeHeld): its clock and flare
  if (u.glowU) { u.glowU.uGunT.value = t; u.glowU.uGunBoost.value = (firing ? 0.35 : 0) + (u.shot || 0) * 2.2; }
  // pulse everything that glows (materials may be per-view clones)
  if (!u.glowMeshes) { u.glowMeshes = []; w.traverse((o) => { if (o.isMesh && o.userData.glow) u.glowMeshes.push(o); }); }
  for (const m of u.glowMeshes) {
    if (m.material.emissiveIntensity === undefined) continue;
    m.material.emissiveIntensity = m.userData.glow * (0.75 + 0.25 * Math.sin(t * 5 + m.id) + (firing ? 0.35 : 0) + (u.shot || 0) * 2.2);
  }
  if (u.saw) animateSaw(u.saw, dt, firing, t, u.shot || 0);
}

// The chainsaw: the engine revs up while firing (fast) and dies back to idle
// (slower); the chain runs round the bar with it, the saw shakes, and the
// glow strobes red, flaring on a bite (fireWeapon: u.shot).
function animateSaw(sw, dt, firing, t, shot) {
  sw.rev += ((firing ? 1 : 0) - sw.rev) * Math.min(1, dt * (firing ? 10 : 3));
  const rev = sw.rev;
  // chain: teeth spaced evenly along the loop, moving at up to 90 units/s
  const len = sw.x1 - sw.x0, L = 2 * len + 2 * Math.PI * sw.r;
  sw.offset = (sw.offset + dt * (1.5 + rev * 90)) % L;
  const n = sw.teeth.length;
  sw.teeth.forEach((m, i) => {
    let d = (sw.offset + (i / n) * L) % L, x, y, a;
    if (d < len) { x = sw.x0 + d; y = sw.y + sw.r; a = 0; }                       // along the top, out
    else if ((d -= len) < Math.PI * sw.r) { a = -d / sw.r; x = sw.x1 + Math.sin(-a) * sw.r; y = sw.y + Math.cos(a) * sw.r; } // round the nose
    else if ((d -= Math.PI * sw.r) < len) { x = sw.x1 - d; y = sw.y - sw.r; a = Math.PI; } // back underneath
    else { d -= len; a = Math.PI - d / sw.r; x = sw.x0 - Math.sin(Math.PI - a) * sw.r; y = sw.y - Math.cos(Math.PI - a) * sw.r; } // round the sprocket
    m.position.set(x, y, 0);
    m.rotation.z = a; // (each tooth points out from the bar)
  });
  // the engine shakes the whole saw, hard when revving
  const k = 0.04 + rev * 0.2;
  sw.body.position.set((Math.random() - 0.5) * k, (Math.random() - 0.5) * k, (Math.random() - 0.5) * k);
  sw.body.rotation.z = (Math.random() - 0.5) * k * 0.03;
  // red strobe while it runs; a steady low glow at idle
  const strobe = rev > 0.25 ? ((t * 18) % 1 < 0.5 ? 1 : 0.15) : 0;
  sw.glowMat.emissiveIntensity = 0.5 + 0.2 * Math.sin(t * 3) + rev * strobe * 4 + shot * 5;
  sw.eyeMat.emissiveIntensity = 0.7 + rev * strobe * 3 + shot * 4;
  sw.haze.material.opacity = Math.min(0.3, rev * strobe * 0.13 + shot * 0.2);
  sw.haze.scale.set(12 + Math.random() * rev, 2.4 + rev * strobe * 0.9, 2.4 + rev * strobe * 0.9);
}

// the effects kicked off by fireWeapon, played out over time
const _heat = new THREE.Color();
function shotFx(u, dt) {
  u.shotT = (u.shotT ?? 9) + dt;
  u.shot = Math.max(0, (u.shot || 0) - dt * 9);
  if (u.flash) {
    const on = u.shotT < 0.055;
    u.flash.visible = on;
    if (on) u.flashMat.opacity = 1 - u.shotT / 0.055 * 0.5;
  }
  // barrels cool down slowly; glow from dull red to orange
  if (u.heatMats?.length) {
    u.heat = Math.max(0, (u.heat || 0) - dt * 0.25);
    const h = u.heat ** 1.5;
    _heat.setRGB(h * 1.2, h * 0.32, h * 0.05);
    for (const m of u.heatMats) m.emissive.copy(_heat);
  }
  if (u.pump) {
    // racked back and forward right after the shot
    const k = u.shotT < 0.12 ? 0 : u.shotT < 0.26 ? (u.shotT - 0.12) / 0.14 : Math.max(0, 1 - (u.shotT - 0.26) / 0.14);
    u.pump.position.x = -3 * k;
  }
  if (u.jaw) u.jaw.rotation.z = -0.18 - 0.55 * Math.max(0, 1 - u.shotT / 0.3) ** 2;
  if (u.puffs) {
    for (const p of u.puffs) {
      if (!p.visible) continue;
      const d = p.userData;
      d.life += dt / 0.8;
      if (d.life >= 1) { p.visible = false; continue; }
      p.position.x += d.vx * dt; p.position.y += d.vy * dt; p.position.z += d.vz * dt;
      p.scale.setScalar(0.6 + d.life * 2.4);
      p.material.opacity = 0.35 * (1 - d.life) * Math.min(1, d.life * 8);
    }
  }
}

// ------------------------------------------------------------ ammo pickups
export function makeAmmo(id) {
  const made = itemModel(`ammo_${id}`);
  if (made) { tagAll(made.group); return mergeStatic(made.group, animatedParts(made.group)); }
  const g = new THREE.Group();
  switch (id) {
    case 'mg': { // a belt of big brass rounds on an ammo box: lid, latch, corner protectors
      const OLV = 0x4a5a2e;
      blk(g, 14, 4, 8, 0, -3.5, 0, OLV);
      blk(g, 14.4, 1, 8.4, 0, -1.2, 0, OLV);
      for (const x of [-7, 7]) for (const z of [-4, 4]) blk(g, 1, 5.2, 1, x, -3, z, BRASS, { shiny: 80 }); // corner protectors
      for (const z of [-4.35, 4.35]) blk(g, 1.4, 1.8, 0.5, 0, -1.8, z, BRASS, { shiny: 80 }); // latches
      for (const x of [-7.3, 7.3]) blk(g, 0.5, 0.8, 3.2, x, -3.4, 0, DARK);                  // end handles
      blk(g, 5, 0.6, 0.2, -3.4, -4.2, 4.05, BRASS, { shiny: 80 });                            // stencil band
      for (let i = 0; i < 6; i++) {
        g.add(at(mesh(cyl(0.9, 0.9, 5, 6), BRASS, { shiny: 80 }), -5 + i * 2, 2, 0));
        g.add(at(mesh(cone(0.9, 2, 6), 0xb87333, { shiny: 80 }), -5 + i * 2, 5.5, 0));
      }
      blk(g, 13, 1, 2.4, 0, 0.5, 0, DARK);
      break;
    }
    case 'sg': // standing red shells in a tray with steel corners
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2, r = i ? 3.2 : 0;
        const x = Math.cos(a) * r, z = Math.sin(a) * r;
        g.add(at(mesh(cyl(1.3, 1.3, 7, 8), 0xc02a20, { shiny: 30 }), x, 0.5, z));
        g.add(at(mesh(cyl(1.4, 1.4, 1.6, 8), BRASS, { shiny: 80 }), x, -3.4, z));
      }
      blk(g, 10.5, 1.2, 10.5, 0, -4.8, 0, 0xc02a20, { shiny: 30 });
      for (const x of [-5, 5]) for (const z of [-5, 5]) blk(g, 1.2, 1.6, 1.2, x, -4.7, z, BRASS, { shiny: 80 });
      break;
    case 'gl': // pineapple grenades
      for (let i = 0; i < 3; i++) {
        const gr = at(new THREE.Group(), (i - 1) * 4.6, 0, i === 1 ? 2 : -1);
        const body = mesh(ico(2.4, 1), 0x4a6a2a);
        body.scale.set(1, 1.25, 1); gr.add(body);
        for (let k = 0; k < 3; k++) { const o = at(mesh(torus(2.3, 0.3, 3, 10), 0x2e4418), 0, -1.6 + k * 1.6, 0); o.rotation.x = Math.PI / 2; gr.add(o); }
        gr.add(at(mesh(cyl(0.8, 1, 1.4, 6), 0x5a616b), 0, 3.4, 0));
        gr.add(at(mesh(torus(0.8, 0.2, 3, 8), 0xc8ccd4), 0.9, 3.6, 0));
        blk(gr, 0.6, 2.6, 0.9, 1.2, 2.4, 0, 0x5a616b); // spoon
        g.add(gr);
      }
      break;
    case 'rl': // three little shark rockets in a rack
      for (let i = 0; i < 3; i++) {
        const x = (i - 1) * 4;
        g.add(at(mesh(cyl(1.2, 1.2, 9, 8), 0x5a6e80), x, 0, 0));
        g.add(at(mesh(cone(1.2, 3, 8), 0xd02a1a), x, 6, 0));
        for (let k = 0; k < 3; k++) {
          const fin = at(mesh(box(0.3, 2.6, 2.2), 0xd02a1a), x + Math.cos(k * 2.1) * 1.4, -3.6, Math.sin(k * 2.1) * 1.4);
          fin.rotation.y = -k * 2.1; g.add(fin);
        }
      }
      blk(g, 13, 1, 4.6, 0, -5.6, 0, 0x5a6e80);
      blk(g, 12.6, 0.8, 3.0, 0, 1.2, 0, 0x5a6e80);
      for (const x of [-6.2, 6.2]) blk(g, 0.6, 7.4, 0.8, x, -2, 0, 0x5a6e80);
      break;
    case 'lg': // a battery cell with a glowing crown
      g.add(mesh(cyl(3.4, 3.4, 9, 10), 0x30343a, { shiny: 40 }));
      { const o = at(mesh(torus(3.5, 0.5, 4, 12), 0xb8683a, { shiny: 90 }), 0, 1.5, 0); o.rotation.x = Math.PI / 2; g.add(o); }
      { const o = at(mesh(torus(3.5, 0.5, 4, 12), 0xb8683a, { shiny: 90 }), 0, -1.5, 0); o.rotation.x = Math.PI / 2; g.add(o); }
      for (const z of [-1, 1]) blk(g, 1.6, 7, 0.8, 0, 0, z * 3.5, 0x30343a, { shiny: 40 }); // terminal straps
      g.add(at(mesh(cyl(2.2, 2.6, 2, 10), 0x6fd8ff, { emissive: 0x2a9ad0, glow: 1.2 }), 0, 5.5, 0));
      break;
    case 'rg': // a bundle of glowing slugs
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2;
        g.add(at(mesh(cyl(0.9, 0.9, 11, 6), 0x40ff70, { emissive: 0x20c050, glow: 1 }), Math.cos(a) * 1.8, 0, Math.sin(a) * 1.8));
      }
      for (const y of [-3, 3]) { const o = at(mesh(torus(2.8, 0.5, 4, 10), 0x5a616b), 0, y, 0); o.rotation.x = Math.PI / 2; g.add(o); }
      break;
    case 'pg': { // a plasma canister
      g.add(mesh(cyl(3, 3, 8, 10), 0x88ccff, { opacity: 0.4, shiny: 100 }));
      g.add(mesh(ico(1.9, 1), 0x6ad8ff, { emissive: 0x2aa0e0, glow: 1.3 }));
      for (const y of [-4.3, 4.3]) g.add(at(mesh(cyl(3.3, 3.3, 1, 10), 0x5a616b, { shiny: 60 }), 0, y, 0));
      for (const a of [0, Math.PI / 2, Math.PI, Math.PI * 1.5]) blk(g, 0.8, 8.6, 0.8, Math.cos(a) * 3.1, 0, Math.sin(a) * 3.1, 0x5a616b, { shiny: 60 }); // guard bars
      break;
    }
    case 'bfg': { // a small caged orb
      g.add(mesh(ico(3, 1), 0xb0ffb0, { emissive: 0x60ff60, glow: 1.4 }));
      for (let i = 0; i < 4; i++) {
        const bar = at(mesh(box(0.6, 8, 0.6), 0x5a616b), Math.cos(i * Math.PI / 2) * 3.8, 0, Math.sin(i * Math.PI / 2) * 3.8);
        g.add(bar);
      }
      for (const y of [-4, 4]) { const o = at(mesh(torus(3.8, 0.5, 4, 10), 0x5a616b), 0, y, 0); o.rotation.x = Math.PI / 2; g.add(o); }
      break;
    }
    default:
      g.add(mesh(box(10, 8, 8), 0x4a4f38));
  }
  tagAll(g); // (no sun shadow: see world.js buildItems)
  return mergeStatic(g, animatedParts(g));
}
