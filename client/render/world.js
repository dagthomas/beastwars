// Builds the renderable arena from the shared map definition.
import * as THREE from 'three';
import { makeWeapon, flatMat, makeAmmo, animateWeapon } from './models.js';
import { ITEMS, WEAPONS, POWERUPS, dropPosition, DROP_TIME } from '/shared/game.js';
import { PERF } from '../perf.js';
import { settings } from '../settings.js';
import { buildLamps, disposeLamps, buildPortals, buildLiquids, buildPadIndicators, buildLightCones, buildFlames, updateWorldFx } from './fx-world.js';
import { makeWorldMaterial, MAT } from './materials.js';
import { GroundFog } from './groundfog.js';
import { GridLight } from './gridlight.js';
import { ItemBatch, ITEM_SPIN, ITEM_BOB } from './itembatch.js';
import { SimpleItems } from './simpleitems.js';
import { updateAmbience, disposeAmbience } from './ambience.js';
import { Pvs } from './pvs.js';
import { smoothColors, smoothNormals, faceLayout, derivedFor, setDerived } from './bspderive.js'; // (moved out so a worker can run them)
import { buildMovers } from './movers.js';
import { mergeStatic, bakeRigid, idleParts, sharedGeometry, makeGunLod, itemModel, meshyItem } from './weapons.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { boxGeo, bevelMaterial, tagAll } from './bevel.js';

THREE.Object3D.DEFAULT_UP.set(0, 0, 1);

// ---- pickup models, in the armory's style: steel and glass, glowing cores,
// crisp blocks whose edges the shader rounds (render/bevel.js)
const DROP_LOD_DIST = 450; // farther: a dropped gun is one flat-coloured mesh (as held guns: game.js GUN_LOD_DIST)
const STEEL = 0x5a616b, DARK = 0x1a1c20;
const ITEM_BEVEL = { radius: 1.4, frac: 0.35, strength: 1, kind: 0 };
const shiny = (color, emissive = 0, e = 0) => bevelMaterial(new THREE.MeshPhongMaterial({ color, emissive, emissiveIntensity: e, shininess: 100, specular: 0xbbbbbb, flatShading: true }), ITEM_BEVEL);
const glow = (color, k = 1.6) => new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(k), fog: false });
const zcyl = (rt, rb, h, seg, mat) => { const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), mat); m.rotation.x = Math.PI / 2; return m; };
const block = (w, d, h, mat, x = 0, y = 0, z = 0) => { const m = new THREE.Mesh(boxGeo(w, d, h), mat); m.position.set(x, y, z); return m; };
// A wireframe copy of everything drawn under `spin`, as one mesh in spin's
// place (the respawn ghost: one material, so one draw)
function ghostMesh(spin, mat) {
  spin.updateMatrixWorld(true);
  const inv = spin.matrixWorld.clone().invert(), m4 = new THREE.Matrix4();
  const geos = [];
  spin.traverseVisible((o) => {
    if (!o.isMesh) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', (o.geometry.index ? o.geometry.toNonIndexed() : o.geometry).getAttribute('position').clone());
    geos.push(g.applyMatrix4(m4.multiplyMatrices(inv, o.matrixWorld)));
  });
  const m = new THREE.Mesh(geos.length ? mergeGeometries(geos) : new THREE.BufferGeometry(), mat);
  m.position.copy(spin.position);
  m.quaternion.copy(spin.quaternion);
  return m;
}

// Every pickup's respawn ghost in one draw: the ghosts' wireframes merged,
// each vertex with its item's index; each item's ghost transform (its
// group and spinning mesh, as they would have been placed) and opacity in a
// float texture (4 texels an item: three rows of the matrix, then the
// opacity), the ghost's vertices moved by it on the GPU. A hidden ghost
// collapses to a point. The ghosts' own meshes stay as the state they
// animate (WorldView.updateGhost), out of the scene.
class GhostBatch {
  constructor(parent, views) {
    this.views = views;
    const n = views.length;
    this.data = new Float32Array(n * 16);
    this.tex = new THREE.DataTexture(this.data, n * 4, 1, THREE.RGBAFormat, THREE.FloatType);
    this.tex.needsUpdate = true;
    const geos = [];
    views.forEach((v, i) => {
      const src = v.gspin.geometry;
      if (!src?.attributes.position) return;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', src.attributes.position);
      g.setAttribute('aItem', new THREE.Float32BufferAttribute(new Float32Array(src.attributes.position.count).fill(i), 1));
      geos.push(g);
    });
    const U = { uGhosts: { value: this.tex } };
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.1, wireframe: true, depthWrite: false, fog: false });
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, U);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aItem; uniform highp sampler2D uGhosts; varying float vGhostA;')
        .replace('#include <begin_vertex>', `int gi = int(aItem + 0.5) * 4;
vec4 g0 = texelFetch(uGhosts, ivec2(gi, 0), 0), g1 = texelFetch(uGhosts, ivec2(gi + 1, 0), 0), g2 = texelFetch(uGhosts, ivec2(gi + 2, 0), 0);
vec4 gp = vec4(position, 1.0);
vec3 transformed = vec3(dot(g0, gp), dot(g1, gp), dot(g2, gp));
vGhostA = texelFetch(uGhosts, ivec2(gi + 3, 0), 0).x;`);
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vGhostA;')
        .replace('vec4 diffuseColor = vec4( diffuse, opacity );', 'vec4 diffuseColor = vec4( diffuse, vGhostA );');
    };
    mat.customProgramCacheKey = () => 'ghostbatch';
    this.mesh = new THREE.Mesh(geos.length ? mergeGeometries(geos) : new THREE.BufferGeometry(), mat);
    this.mesh.frustumCulled = false; // (its vertices move in the shader)
    this.mesh.matrixAutoUpdate = false;
    parent.add(this.mesh);
  }

  // after the ghosts animated and the PVS was applied
  update() {
    const d = this.data;
    let dirty = false;
    for (let i = 0; i < this.views.length; i++) {
      const v = this.views[i], o = i * 16;
      if (!v.ghost.visible || !v.holder.visible) {
        if (d[o + 12] !== 0 || d[o] !== 0) { d.fill(0, o, o + 16); dirty = true; }
        continue;
      }
      dirty = true;
      v.ghost.updateMatrix();
      v.gspin.updateMatrix();
      const e = _gm.multiplyMatrices(v.ghost.matrix, v.gspin.matrix).elements; // (column-major)
      for (let r = 0; r < 3; r++) { d[o + r * 4] = e[r]; d[o + r * 4 + 1] = e[4 + r]; d[o + r * 4 + 2] = e[8 + r]; d[o + r * 4 + 3] = e[12 + r]; }
      d[o + 12] = v.gmat.opacity;
    }
    if (dirty) this.tex.needsUpdate = true;
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.tex.dispose();
  }
}
const _gm = new THREE.Matrix4();

// static parts of one material drawn as one (weapons.js mergeStatic)
const finish = (g) => mergeStatic(tagAll(g));

// Health: +5 a glowing vial in a steel ring; +25 / +50 a glass medical
// canister with steel caps and a bright cross floating in its liquid core
function healthModel(amount, color) {
  const g = new THREE.Group();
  if (amount === 5) {
    const vial = new THREE.Mesh(new THREE.CapsuleGeometry(3, 7, 3, 8), shiny(color, color, 0.6));
    vial.rotation.x = Math.PI / 2; // standing up
    g.add(vial);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(5.5, 0.8, 5, 16), shiny(STEEL));
    g.add(ring);
    g.add(new THREE.Mesh(new THREE.SphereGeometry(1.6, 8, 6), glow(0xffffff, 1.2)));
    return g;
  }
  const s = amount === 50 ? 1.25 : 1;
  const glass = new THREE.MeshPhongMaterial({ color: 0xcfe8ff, transparent: true, opacity: 0.28, shininess: 120, specular: 0xffffff, depthWrite: false });
  g.add(zcyl(8 * s, 8 * s, 18 * s, 12, glass));
  g.add(zcyl(5.5 * s, 5.5 * s, 16 * s, 12, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.35, fog: false }))); // the liquid
  const steel = shiny(STEEL), band = glow(color, 1.3);
  for (const z of [-1, 1]) {
    const cap = zcyl(9 * s, 9 * s, 3.5 * s, 12, steel);
    cap.position.z = z * 10.5 * s;
    g.add(cap);
    g.add(block(7 * s, 7 * s, 1.2 * s, steel, 0, 0, z * 12.8 * s)); // a stepped block on each cap
    const b = zcyl(9.3 * s, 9.3 * s, 1.1 * s, 12, band);
    b.position.z = z * 8.3 * s;
    g.add(b);
  }
  // four guard bars round the glass, clamped at the caps
  for (let i = 0; i < 4; i++) {
    const a = (i + 0.5) * Math.PI / 2, x = Math.cos(a) * 8.3 * s, y = Math.sin(a) * 8.3 * s;
    const bar = block(1.5 * s, 1.5 * s, 18 * s, steel, x, y, 0);
    bar.rotation.z = a;
    g.add(bar);
  }
  // the cross, floating in the core
  const cm = glow(0xffffff, 1.4);
  g.add(new THREE.Mesh(new THREE.BoxGeometry(2.6 * s, 2.6 * s, 11 * s), cm));
  g.add(new THREE.Mesh(new THREE.BoxGeometry(11 * s, 2.6 * s, 2.6 * s), cm));
  return finish(g);
}

// Mega health: a big polished steel M standing in a glass ball of blue
function megaModel() {
  const g = new THREE.Group();
  const m = new THREE.Shape([[-10, -10], [-10, 10], [-5.5, 10], [0, 3], [5.5, 10], [10, 10], [10, -10], [5, -10], [5, 2.5], [0, -4], [-5, 2.5], [-5, -10]].map(([x, y]) => new THREE.Vector2(x, y)));
  const geo = new THREE.ExtrudeGeometry(m, { depth: 4, bevelEnabled: true, bevelThickness: 1, bevelSize: 0.8, bevelSegments: 2 });
  geo.center();
  const letter = new THREE.Mesh(geo, new THREE.MeshPhongMaterial({ color: 0xc4cad4, emissive: 0x1a2a44, shininess: 90, specular: 0xffffff }));
  letter.rotation.x = Math.PI / 2; // standing up
  g.add(letter);
  // the ball: a faint blue shell, inside faces first so the rim reads thick
  for (const side of [THREE.BackSide, THREE.FrontSide]) {
    g.add(new THREE.Mesh(new THREE.SphereGeometry(18, 32, 20), new THREE.MeshPhongMaterial({
      color: 0x3a8cff, emissive: 0x1450c0, emissiveIntensity: 0.4, transparent: true, opacity: side === THREE.BackSide ? 0.12 : 0.22,
      shininess: 120, specular: 0xffffff, depthWrite: false, side,
    })));
  }
  return g;
}

// Armor: a shard is a glowing crystal in a rim; combat (yellow) and heavy
// (red) armor are chest plates with angled pauldrons and a glowing core
function armorModel(amount, color) {
  const g = new THREE.Group();
  const plate = shiny(color, color, 0.15);
  if (amount === 5) {
    const shard = new THREE.Mesh(new THREE.OctahedronGeometry(7, 0), shiny(color, color, 0.45));
    shard.scale.set(0.6, 0.6, 1.3);
    g.add(shard);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(6, 0.7, 4, 12), shiny(DARK));
    g.add(rim);
    g.add(new THREE.Mesh(new THREE.OctahedronGeometry(2.4, 0), glow(color, 1.8)));
    return finish(g);
  }
  const heavy = amount === 100;
  const s = heavy ? 1.15 : 1;
  const steel = shiny(STEEL), dark = shiny(DARK);
  // chest, front facing +x: a core block under layered plates, three bands
  // down the front with gaps between them (wider towards the shoulders),
  // side plates, a ridge down the middle
  g.add(block(11 * s, 16 * s, 15.4 * s, dark, -1.5 * s, 0, 0));
  for (let i = 0; i < 3; i++) {
    const w = (14.5 + i * 2.4) * s, z = (-5.2 + i * 4.9) * s;
    g.add(block(3 * s, w, 4.3 * s, plate, 5 * s, 0, z));
    g.add(block(1.2 * s, w - 3 * s, 3.1 * s, plate, 7 * s, 0, z)); // the plate's raised face
  }
  for (const side of [-1, 1]) g.add(block(9 * s, 1.6 * s, 12.5 * s, plate, -1.5 * s, side * 8.6 * s, -0.5 * s));
  g.add(block(1.2 * s, 2.2 * s, 15 * s, steel, 7.9 * s, 0, -0.4 * s));
  // a belt round the waist with a buckle
  g.add(block(12.5 * s, 17.6 * s, 2.4 * s, steel, -1 * s, 0, -9 * s));
  g.add(block(1.4 * s, 3.4 * s, 3 * s, steel, 5.6 * s, 0, -9 * s));
  // pauldrons: angled boxes on the shoulders, stepped up in two more layers
  for (const side of [-1, 1]) {
    const a = side * 0.45, up = (d) => [side * 12 * s - Math.sin(a) * d, 9 * s + Math.cos(a) * d];
    const pd = block(12 * s, 8 * s, 6 * s, plate, 0, side * 12 * s, 9 * s);
    pd.rotation.x = a;
    g.add(pd);
    for (const [w, d, h, off] of [[10 * s, 6.4 * s, 1.2 * s, 3.5 * s], [7.6 * s, 4.4 * s, 1 * s, 4.5 * s]]) {
      const [y, z] = up(off);
      const l = block(w, d, h, plate, 0, y, z);
      l.rotation.x = a;
      g.add(l);
    }
    const trim = block(12.4 * s, 1.2, 1.2, steel, 0, side * 13.5 * s, 6 * s);
    trim.rotation.x = a;
    g.add(trim);
    if (heavy) { // extra plating and a spike on the heavy armor
      const sp = new THREE.Mesh(new THREE.ConeGeometry(2, 6, 4), steel);
      sp.position.set(0, side * 14 * s, 13 * s);
      sp.rotation.x = side * -0.6;
      g.add(sp);
    }
  }
  if (heavy) {
    g.add(block(10, 16, 3, plate, 0, 0, 13 * s));
    g.add(block(8, 12, 1.4, plate, 0.6, 0, 15 * s));
  }
  // the core emblem on the chest, in a square steel frame
  const cx = 8.4 * s;
  const core = new THREE.Mesh(new THREE.CylinderGeometry(3.2 * s, 3.2 * s, 1.4, 6), glow(color, 1.8));
  core.rotation.z = Math.PI / 2;
  core.position.set(cx, 0, 3 * s);
  g.add(core);
  for (const d of [-1, 1]) {
    g.add(block(1.2, 8.4 * s, 1.2 * s, steel, cx - 0.2, 0, 3 * s + d * 3.6 * s));
    g.add(block(1.2, 1.2 * s, 6 * s, steel, cx - 0.2, d * 3.6 * s, 3 * s));
  }
  return finish(g);
}


// the haste boot's exhaust: three nested additive cones blowing backwards
function hasteFlames() {
  const flames = new THREE.Group();
  for (let i = 0; i < 3; i++) {
    const fl = new THREE.Mesh(new THREE.ConeGeometry(2.2 - i * 0.5, 9 - i * 2, 8), new THREE.MeshBasicMaterial({ color: i ? 0xffd060 : 0xff6a20, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
    fl.rotation.z = Math.PI / 2; fl.position.set(-11 - i, 0, -3);
    flames.add(fl);
  }
  return flames;
}

// the colour an item reads as (respawn swirl): weapons and their ammo in the
// weapon's colour, health green (mega blue), armor yellow (heavy red),
// powerups their own
function itemColor(def) {
  if (!def) return 0xffd060;
  if (def.kind === 'weapon' || def.kind === 'ammo') return WEAPONS[def.weapon]?.color ?? 0xffd060;
  if (def.kind === 'health') return def.amount === 100 ? 0x6ab8ff : 0x7dff9a;
  if (def.kind === 'armor') return def.amount === 100 ? 0xff6a5a : def.tier === 1 ? 0x7ee07e : 0xffd166;
  if (def.kind === 'powerup') return POWERUPS[def.powerup]?.color ?? 0xffd060;
  return 0xffd060;
}

// a circle of runes for powerup pedestals (drawn once, shared)
let runeTex = null;
function runeTexture() {
  if (runeTex) return runeTex;
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const x = c.getContext('2d');
  x.translate(128, 128);
  x.strokeStyle = '#fff'; x.fillStyle = '#fff';
  x.lineWidth = 4; x.beginPath(); x.arc(0, 0, 120, 0, Math.PI * 2); x.stroke();
  x.lineWidth = 2; x.beginPath(); x.arc(0, 0, 92, 0, Math.PI * 2); x.stroke();
  x.beginPath(); x.arc(0, 0, 60, 0, Math.PI * 2); x.stroke();
  // runes between the rings
  x.font = 'bold 22px serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
  const glyphs = 'ᚠᚢᚦᚨᚱᚲᚷᚹᚺᚾᛁᛃᛇᛈᛉᛊᛏᛒᛖᛗᛚᛜᛞᛟ';
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    x.save(); x.rotate(a); x.translate(0, -106); x.fillText(glyphs[i % glyphs.length], 0, 0); x.restore();
  }
  // a star inside
  x.lineWidth = 2; x.beginPath();
  for (let i = 0; i <= 5; i++) { const a = (i * 2 / 5) * Math.PI * 2 - Math.PI / 2; x[i ? 'lineTo' : 'moveTo'](Math.cos(a) * 58, Math.sin(a) * 58); }
  x.stroke();
  runeTex = new THREE.CanvasTexture(c);
  return runeTex;
}

export class WorldView {
  constructor(scene, map) {
    this.scene = scene;
    this.map = map;
    this.lightGrid = map.lightGrid || null; // Q3 maps: lights players and items (render/gridlight.js)
    this.group = new THREE.Group();
    scene.add(this.group);
    this.time = 0;
    const th = map.theme;

    scene.background = new THREE.Color(th.sky);
    scene.fog = new THREE.Fog(th.fog, th.fogNear, th.fogFar);

    // sky dome with a vertical gradient
    const skyGeo = new THREE.SphereGeometry(6000, 16, 10);
    const sc = [], top = new THREE.Color(th.skyTop), bot = new THREE.Color(th.sky);
    const sp = skyGeo.attributes.position;
    for (let i = 0; i < sp.count; i++) {
      const t = Math.max(0, Math.min(1, sp.getY(i) / 6000 * 1.6 + 0.1));
      const c = bot.clone().lerp(top, t);
      sc.push(c.r, c.g, c.b);
    }
    skyGeo.setAttribute('color', new THREE.Float32BufferAttribute(sc, 3));
    const sky = new THREE.Mesh(skyGeo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false }));
    sky.rotation.x = Math.PI / 2; // sphere's Y to world Z
    sky.renderOrder = -1;
    this.sky = sky;
    this.sunDir = new THREE.Vector3(700, 400, 1400).normalize().multiplyScalar(500);
    this.group.add(sky);

    // lights
    const hemi = new THREE.HemisphereLight(th.ambient, th.ground, 0.95);
    hemi.position.set(0, 0, 1);
    this.group.add(hemi);
    const sun = new THREE.DirectionalLight(th.sun, 1.55);
    sun.position.set(700, 400, 1400);
    sun.target.position.set(0, 0, 0);
    this.group.add(sun, sun.target);

    // a converted Quake 3 map: baked-light colours per triangle, flat shaded
    this.buildBspMesh(map, hemi, sun);
    this.buildItems();
  }

  buildBspMesh(map, hemi, sun) {
    // the world in visibility chunks: each is frustum culled on its own, and
    // the PVS hides the ones the camera's cluster can't see (render/pvs.js)
    const { positions } = map.mesh;
    // smooth lighting: average the baked light where triangles of the same
    // flat surface meet, so the triangulation doesn't show as a patchwork
    const mats = map.mesh.mats || new Uint8Array(positions.length / 3);
    // (derived once per map: by the menu warm-up's worker, or here the first time)
    let d = derivedFor(map.mesh);
    if (!d) {
      const normals = smoothNormals(positions, mats, MAT.smooth); // flat, except curved (smooth) surfaces
      d = { normals, colors: settings.smoothLight !== false ? smoothColors(positions, map.mesh.colors, mats, normals, MAT.smooth) : null, faces: faceLayout(positions, mats) };
      if (d.colors) setDerived(map.mesh, d);
    }
    const normals = d.normals;
    const colors = settings.smoothLight !== false ? d.colors : map.mesh.colors;
    const faces = d.faces; // per-surface pattern anchoring
    // animated Q3 stages (render/fx-world.js): per-vertex index into map.anims
    const anims = map.mesh.anims?.length === positions.length / 3 ? map.mesh.anims : null;
    // r_fullbright colours (materials.js setFullbright), when the map has them
    const full = map.mesh.fullColors?.length === positions.length ? map.mesh.fullColors : null;
    const ranges = map.vis?.chunks?.length ? map.vis.chunks : [[0, positions.length / 3]];
    const mat = makeWorldMaterial();
    // lava, slime and water go into one see-through mesh of their own, so
    // players are visible in them
    const isLiquid = (m) => m >= 1 && m <= 3;
    const liquid = { pos: [], col: [], full: [], mat: [], face: [] };
    this.chunks = ranges.map(([first, count]) => {
      let P = positions.subarray(first * 3, (first + count) * 3), C = colors.subarray(first * 3, (first + count) * 3), M = mats.subarray(first, first + count), F = faces.subarray(first * 4, (first + count) * 4);
      let N = normals.subarray(first * 3, (first + count) * 3);
      let A = anims ? anims.subarray(first, first + count) : null;
      let L = full ? full.subarray(first * 3, (first + count) * 3) : null;
      let wet = 0;
      for (let v = 0; v < count; v += 3) if (isLiquid(M[v])) wet++;
      if (wet) {
        const keep = count - wet * 3;
        const P2 = new Float32Array(keep * 3), C2 = new C.constructor(keep * 3), M2 = new M.constructor(keep), F2 = new Float32Array(keep * 4), N2 = new Float32Array(keep * 3);
        const A2 = A ? new Uint8Array(keep) : null;
        const L2 = L ? new Uint8Array(keep * 3) : null;
        let o = 0;
        for (let v = 0; v < count; v += 3) {
          if (isLiquid(M[v])) {
            for (let k = 0; k < 3; k++) {
              liquid.pos.push(P[(v + k) * 3], P[(v + k) * 3 + 1], P[(v + k) * 3 + 2]);
              liquid.col.push(C[(v + k) * 3], C[(v + k) * 3 + 1], C[(v + k) * 3 + 2]);
              if (L) liquid.full.push(L[(v + k) * 3], L[(v + k) * 3 + 1], L[(v + k) * 3 + 2]);
              liquid.mat.push(M[v + k]);
              for (let c = 0; c < 4; c++) liquid.face.push(F[(v + k) * 4 + c]);
            }
            continue;
          }
          P2.set(P.subarray(v * 3, v * 3 + 9), o * 3); C2.set(C.subarray(v * 3, v * 3 + 9), o * 3); M2.set(M.subarray(v, v + 3), o); F2.set(F.subarray(v * 4, v * 4 + 12), o * 4);
          N2.set(N.subarray(v * 3, v * 3 + 9), o * 3);
          if (A2) A2.set(A.subarray(v, v + 3), o);
          if (L2) L2.set(L.subarray(v * 3, v * 3 + 9), o * 3);
          o += 3;
        }
        P = P2; C = C2; M = M2; F = F2; N = N2; A = A2; L = L2;
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(P, 3));
      g.setAttribute('color', new THREE.BufferAttribute(C, 3, true));
      g.setAttribute('aMat', new THREE.BufferAttribute(M, 1));
      g.setAttribute('aFace', new THREE.BufferAttribute(F, 4));
      g.setAttribute('normal', new THREE.BufferAttribute(N, 3));
      if (A && A.some(Boolean)) g.setAttribute('aAnim', new THREE.BufferAttribute(A, 1));
      if (L) g.setAttribute('aFull', new THREE.BufferAttribute(L, 3, true));
      g.computeBoundingSphere();
      const m = new THREE.Mesh(g, mat);
      m.receiveShadow = true;
      m.matrixAutoUpdate = false;
      this.group.add(m);
      return m;
    });
    if (liquid.mat.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(liquid.pos, 3));
      g.setAttribute('color', new THREE.BufferAttribute(new colors.constructor(liquid.col), 3, true));
      g.setAttribute('aMat', new THREE.BufferAttribute(new mats.constructor(liquid.mat), 1));
      if (liquid.full.length) g.setAttribute('aFull', new THREE.BufferAttribute(new Uint8Array(liquid.full), 3, true));
      g.setAttribute('aFace', new THREE.Float32BufferAttribute(liquid.face, 4));
      g.computeVertexNormals();
      g.computeBoundingSphere();
      const lm = new THREE.Mesh(g, makeWorldMaterial({ liquid: true }));
      lm.matrixAutoUpdate = false;
      lm.renderOrder = 1; // after the other see-through things at the same depth
      this.group.add(lm);
      this.liquidMesh = lm;
    }
    this.pvs = map.vis?.rows && map.tree ? new Pvs(map.vis, map.tree) : null;
    this.worldMesh = this.chunks[0];
    // the colours already carry the map's lightmaps: light them softly
    // so faces still read as low-poly facets
    hemi.intensity = 1.35;
    sun.intensity = 0.5;
    const b = map.bounds;
    const c = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
    sun.position.set(c[0] + 800, c[1] + 500, c[2] + 2000);
    sun.target.position.set(c[0], c[1], c[2]);
    this.fx = {
      lamps: buildLamps(this.group, map),
      portals: buildPortals(this.group, map.teleports, map.world, map.mesh),
      pads: buildPadIndicators(this.group, map.jumppads),
      flames: buildFlames(this.group, map.mesh),
      liquids: buildLiquids(map.mesh),
      cones: buildLightCones(this.group, map.glowSprites),
    };
    this.movers = buildMovers(this.group, map); // rotating / bobbing / swinging brush models
  }

  buildItems() {
    this.itemViews = [];
    // Pro: flat icons instead of models (render/simpleitems.js, Q3's cg_simpleItems)
    const simple = !!settings.simpleItems;
    for (const it of this.map.items) {
      const def = ITEMS[it.type];
      const g = new THREE.Group();
      g.position.set(it.origin[0], it.origin[1], it.origin[2]);
      const spin = new THREE.Group();
      g.add(spin);
      let model;
      if (simple) {
        // (nothing to build: SimpleItems draws its icon)
      } else if (def.kind === 'weapon') {
        model = makeWeapon(def.weapon);
        model.rotation.x = Math.PI / 2;
        model.scale.setScalar(1.6);
        model.position.x = -8;
        spin.add(model);
        g.userData.animated = model;
        // it holds still on its pad (spin and bob move it whole): one mesh
        // per material, once the jaw / pump are in their idle pose
        animateWeapon(model, 0, false, 0);
        bakeRigid(model, idleParts(model));
      } else if (def.kind === 'ammo') {
        // each ammo type has its own look (weapons.js makeAmmo), stood up in z
        const ammo = makeAmmo(def.weapon);
        bakeRigid(ammo, idleParts(ammo));
        ammo.rotation.x = Math.PI / 2;
        ammo.scale.setScalar(1.3);
        spin.add(ammo);
        spin.position.z = -6;
        g.userData.animated = ammo;
      } else if (def.kind === 'health') {
        const colors = { 5: 0x6aff6a, 25: 0xffe040, 50: 0xff9a30, 100: 0x40a0ff };
        const c = colors[def.amount];
        if (def.amount === 100) {
          // mega health: a steel M in a blue glass ball, in a soft glow
          // (the anatomical heart, red and blue: a Meshy model, else the crafted one)
          const heart = meshyItem('meshyheart', '', 2) || itemModel('mega', true)?.group || megaModel();
          spin.add(heart);
          spin.position.z = 6; // (bigger: lift it clear of the floor)
          const glow = new THREE.Mesh(new THREE.SphereGeometry(24, 24, 16), new THREE.MeshBasicMaterial({ color: 0x3a8cff, transparent: true, opacity: 0.16, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
          spin.add(glow);
          const light = new THREE.PointLight(0x4a90ff, 0, 240, 1.8); // always visible: see buildPowerup
          light.position.set(g.position.x, g.position.y, g.position.z + 20);
          this.group.add(light);
          g.userData.mega = { glow, light, heart };
        } else {
          spin.add(itemModel(`health${def.amount}`, true)?.group || healthModel(def.amount, c));
        }
      } else if (def.kind === 'powerup') {
        g.userData.aura = this.buildPowerup(spin, g, def.powerup);
      } else if (def.kind === 'armor') {
        const c = def.amount === 100 ? 0xe0302a : def.amount === 50 ? 0xf0c020 : 0x60c060;
        // the spiked cuirass in the tier's colour (a Meshy model); shards stay crafted
        const tier = def.amount === 100 ? 'red' : def.amount === 50 ? 'yellow' : 'green';
        const meshy = def.amount !== 5 && meshyItem('meshyarmor', tier, 5);
        if (meshy) meshy.scale.setScalar(def.amount === 100 ? 1.15 : 1);
        spin.add(meshy || itemModel(def.amount === 5 ? 'shard' : `armor${def.amount}`, true)?.group || armorModel(def.amount, c));
      }
      // (no sun shadow: the shadow map is redrawn every frame, and only the
      // world and the beasts' bodies are worth drawing into it)
      const holder = new THREE.Group(); // hidden by the PVS when out of sight
      this.group.add(holder);
      holder.add(g);

      // respawn "ghost": a see-through copy that fills in as the item returns
      const ghost = new THREE.Group();
      ghost.position.copy(g.position);
      const gmat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.1, wireframe: true, depthWrite: false, fog: false });
      const gspin = simple ? new THREE.Group() : ghostMesh(spin, gmat); // (one wireframe mesh of the whole item)
      ghost.add(gspin);
      ghost.visible = false;
      holder.add(ghost);
      // lit by the map's light grid where it sits (it never moves)
      const light = this.lightGrid && !simple ? new GridLight().apply(spin) : null;
      light?.update(this.lightGrid, it.origin);
      this.itemViews.push({ holder, origin: it.origin, group: g, spin, base: it.origin[2], phase: Math.random() * 6, ghost, gspin, gmat, def, type: it.type, respawnAt: 0, color: itemColor(def), swirl: 0, light });
    }
    if (simple) {
      this.itemBatch = null;
      this.simpleItems = new SimpleItems(this.group, this.itemViews);
      return;
    }
    // the respawn ghosts: one draw for all of them (GhostBatch)
    this.ghostBatch = new GhostBatch(this.group, this.itemViews);
    for (const v of this.itemViews) v.ghost.remove(v.gspin);
    // the plain ones' still parts spin and bob on the GPU, a few draws for
    // the lot (render/itembatch.js); powerups and the mega keep their show
    this.itemBatch = new ItemBatch(this.group);
    const pivot = new THREE.Vector3();
    this.itemViews.forEach((v, i) => {
      const u = v.group.userData;
      if (u.aura) return;
      v.spin.getWorldPosition(pivot);
      const leave = u.animated ? idleParts(u.animated) : new Set();
      if (u.mega) { leave.add(u.mega.glow); leave.add(u.mega.heart); } // (the heart beats: it stays its own)
      v.batched = this.itemBatch.add(i, v.spin, pivot, v.phase, v.light, leave) > 0;
      // a gun with nothing left that moves needs no animating
      if (u.animated) {
        u.animated.userData.glowMeshes = null; // (collected again from what's left)
        let left = false;
        u.animated.traverse((o) => { if (o.isMesh) left = true; });
        if (!left) u.animated = null;
      }
    });
    this.itemBatch.build();
  }

  // Powerup pickups: a detailed emblem inside a rim-lit energy shield, over
  // a spinning rune circle, in a tall scrolling energy beam, lighting up
  // the floor around it, with sparks spiralling up.
  buildPowerup(spin, g, kind) {
    const color = POWERUPS[kind].color;
    const col = new THREE.Color(color);
    const bright = (m = 1.6) => new THREE.MeshBasicMaterial({ color: col.clone().multiplyScalar(m), fog: false });
    const glossy = (c = color, e = 0.45, opts = {}) => new THREE.MeshPhongMaterial({ color: c, emissive: new THREE.Color(c).multiplyScalar(e), shininess: 110, specular: 0xffffff, ...opts });
    const core = new THREE.Group();
    let parts = {};
    const made = itemModel(kind, true);
    if (made) {
      // the modelled core (tools/beastparts/items.py); its moving parts
      // animate as the procedural ones did (wings flap opposite ways)
      core.add(made.group);
      parts = made.parts;
      if (parts.wingR) { parts.wingR.userData.side = -1; parts.wingL.userData.side = 1; parts.wings = [parts.wingR, parts.wingL]; }
      if (kind === 'haste') {
        const flames = hasteFlames();
        core.add(flames);
        parts.flames = flames;
      }
    } else if (kind === 'quad') {
      // a faceted crystal with a blazing heart and shards in orbit
      const crystal = new THREE.Mesh(new THREE.OctahedronGeometry(10, 0), glossy(color, 0.5, { flatShading: true, transparent: true, opacity: 0.85 }));
      crystal.scale.set(1, 1, 1.35);
      core.add(crystal);
      core.add(new THREE.Mesh(new THREE.OctahedronGeometry(4.5, 0), bright(2.4)));
      const shards = new THREE.Group();
      for (let i = 0; i < 4; i++) {
        const s = new THREE.Mesh(new THREE.OctahedronGeometry(2.4, 0), glossy(color, 0.8, { flatShading: true }));
        const a = (i / 4) * Math.PI * 2;
        s.position.set(Math.cos(a) * 15, Math.sin(a) * 15, (i % 2 ? 4 : -4));
        s.scale.set(1, 1, 1.8);
        shards.add(s);
      }
      core.add(shards);
      parts.shards = shards;
    } else if (kind === 'battlesuit') {
      // a golden chestplate with shoulder pads and a glowing visor
      const gold = glossy(0xffc830, 0.3);
      const plate = new THREE.Mesh(new THREE.SphereGeometry(9, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.62), gold);
      plate.rotation.x = -Math.PI / 2; plate.scale.set(1, 0.7, 1.25);
      core.add(plate);
      for (const s of [-1, 1]) {
        const pad = new THREE.Mesh(new THREE.SphereGeometry(4.4, 14, 10), gold);
        pad.position.set(0, s * 9.5, 5); pad.scale.set(1, 1, 0.75);
        core.add(pad);
        const rib = new THREE.Mesh(new THREE.TorusGeometry(4.4, 0.6, 6, 16), glossy(0x8a5a10, 0.2));
        rib.position.copy(pad.position); rib.rotation.x = Math.PI / 2;
        core.add(rib);
      }
      const helm = new THREE.Mesh(new THREE.SphereGeometry(5.2, 16, 12), gold);
      helm.position.z = 13;
      core.add(helm);
      const visor = new THREE.Mesh(new THREE.BoxGeometry(2, 7, 1.6), bright(2.2));
      visor.position.set(4.4, 0, 13.5);
      core.add(visor);
    } else if (kind === 'haste') {
      // a winged boot trailing flames
      const boot = new THREE.Group();
      const leather = glossy(color, 0.35);
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(3.6, 4, 11, 12), leather);
      shaft.rotation.x = Math.PI / 2; shaft.position.set(-2, 0, 4);
      boot.add(shaft);
      const foot = new THREE.Mesh(new THREE.CapsuleGeometry(3.6, 8, 6, 12), leather);
      foot.rotation.z = Math.PI / 2; foot.position.set(2, 0, -3);
      boot.add(foot);
      const sole = new THREE.Mesh(new THREE.BoxGeometry(15, 7.5, 1.6), glossy(0x2a2420, 0.1));
      sole.position.set(2, 0, -6.4);
      boot.add(sole);
      for (const s of [-1, 1]) {
        const wing = new THREE.Group();
        for (let f = 0; f < 4; f++) {
          const feather = new THREE.Mesh(new THREE.CapsuleGeometry(1, 7 - f, 4, 8), bright(1.8));
          feather.position.set(-f * 1.6, 0, 2 + f * 1.2);
          feather.rotation.x = s * (0.5 + f * 0.25);
          wing.add(feather);
        }
        wing.position.set(-2, s * 4.2, 6);
        boot.add(wing);
      }
      const flames = hasteFlames();
      boot.add(flames);
      core.add(boot);
      parts.flames = flames;
    } else if (kind === 'invis') {
      // a glass orb with an eye inside that looks around
      core.add(new THREE.Mesh(new THREE.SphereGeometry(10, 24, 16), new THREE.MeshPhongMaterial({ color: 0xdde8ff, transparent: true, opacity: 0.22, shininess: 140, specular: 0xffffff, depthWrite: false })));
      const eye = new THREE.Group();
      eye.add(new THREE.Mesh(new THREE.SphereGeometry(5, 18, 14), glossy(0xffffff, 0.3)));
      const iris = new THREE.Mesh(new THREE.SphereGeometry(2.6, 16, 12), bright(1.6));
      iris.position.x = 3.6; iris.scale.set(0.5, 1, 1);
      eye.add(iris);
      const pupil = new THREE.Mesh(new THREE.SphereGeometry(1.2, 12, 10), new THREE.MeshBasicMaterial({ color: 0x05060a }));
      pupil.position.x = 4.6; pupil.scale.set(0.4, 1, 1);
      eye.add(pupil);
      core.add(eye);
      parts.eye = eye;
    } else if (kind === 'regen') {
      // a glossy beating heart
      // (crisp: no bevel, but a smaller heart stands out of it, a step)
      const shape = (k) => {
        const h = new THREE.Shape();
        h.moveTo(0, -8 * k); h.bezierCurveTo(-2 * k, -5 * k, -10 * k, -2 * k, -10 * k, 3 * k); h.bezierCurveTo(-10 * k, 8 * k, -4 * k, 10 * k, 0, 6 * k);
        h.bezierCurveTo(4 * k, 10 * k, 10 * k, 8 * k, 10 * k, 3 * k); h.bezierCurveTo(10 * k, -2 * k, 2 * k, -5 * k, 0, -8 * k);
        return h;
      };
      const mat = glossy(color, 0.5);
      const heart = new THREE.Mesh(new THREE.ExtrudeGeometry(shape(1.08), { depth: 8, bevelEnabled: false, curveSegments: 12 }), mat);
      heart.geometry.center();
      heart.rotation.set(Math.PI / 2, 0, Math.PI / 2);
      const inner = new THREE.Mesh(new THREE.ExtrudeGeometry(shape(0.66), { depth: 10.4, bevelEnabled: false, curveSegments: 10 }), mat);
      inner.geometry.center();
      heart.add(inner);
      core.add(heart);
      parts.heart = heart;
    } else if (kind === 'flight') {
      // a pair of big layered wings, flapping
      const wings = [];
      for (const s of [-1, 1]) {
        const wing = new THREE.Group();
        for (let f = 0; f < 6; f++) {
          const feather = new THREE.Mesh(new THREE.CapsuleGeometry(1.3, 12 - f * 1.2, 4, 8), f < 2 ? bright(1.9) : glossy(color, 0.6));
          feather.position.set(-2 - f * 1.4, s * (6 + f * 2.2), 2 - f * 0.6);
          feather.rotation.set(0, 0.3 + f * 0.12, 0);
          feather.rotation.x = s * (1.1 + f * 0.1);
          wing.add(feather);
        }
        wing.userData.side = s;
        core.add(wing);
        wings.push(wing);
      }
      core.add(new THREE.Mesh(new THREE.SphereGeometry(4, 14, 10), bright(1.6)));
      parts.wings = wings;
    }
    spin.add(core);

    // energy shield: bright at the rim, bands scrolling up it
    const u = { uTime: { value: 0 }, uColor: { value: col.clone().multiplyScalar(1.4) } };
    const halo = new THREE.Mesh(new THREE.SphereGeometry(19, 32, 20), new THREE.ShaderMaterial({
      uniforms: u, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
      vertexShader: `varying vec3 vN; varying vec3 vV; varying vec3 vP;
        void main() { vec4 wp = modelMatrix * vec4(position, 1.0); vP = position; vN = normalize(mat3(modelMatrix) * normal); vV = normalize(cameraPosition - wp.xyz); gl_Position = projectionMatrix * viewMatrix * wp; }`,
      fragmentShader: `uniform float uTime; uniform vec3 uColor; varying vec3 vN; varying vec3 vV; varying vec3 vP;
        void main() {
          float rim = pow(1.0 - abs(dot(vN, vV)), 2.2);
          float bands = 0.5 + 0.5 * sin(vP.z * 0.9 - uTime * 5.0);
          float hexish = 0.5 + 0.5 * sin(vP.x * 1.3 + uTime) * sin(vP.y * 1.3 - uTime * 0.7);
          float a = rim * (0.32 + 0.3 * bands) + bands * hexish * 0.03;
          gl_FragColor = vec4(uColor * a, 1.0);
        }`,
    }));
    g.add(halo);
    // the beam: a tall column of energy scrolling upwards
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(9, 14, 260, 24, 1, true), new THREE.ShaderMaterial({
      uniforms: u, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, forceSinglePass: true, fog: false,
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `uniform float uTime; uniform vec3 uColor; varying vec2 vUv;
        void main() {
          float up = 1.0 - vUv.y;
          float stripes = 0.5 + 0.5 * sin(vUv.y * 60.0 - uTime * 6.0);
          float swirl = 0.5 + 0.5 * sin(vUv.x * 6.2832 * 3.0 + vUv.y * 20.0 - uTime * 2.0);
          float a = pow(up, 1.6) * (0.10 + 0.22 * stripes * swirl);
          gl_FragColor = vec4(uColor * a, 1.0);
        }`,
    }));
    beam.rotation.x = Math.PI / 2;
    beam.position.z = 110;
    g.add(beam);
    // rune circle on the floor
    const runes = new THREE.Mesh(new THREE.CircleGeometry(30, 48), new THREE.MeshBasicMaterial({
      map: runeTexture(), color: col.clone().multiplyScalar(1.6), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
    }));
    runes.position.z = -21.6;
    g.add(runes);
    const ring = new THREE.Mesh(new THREE.RingGeometry(16, 20, 32),
      new THREE.MeshBasicMaterial({ color: col.clone().multiplyScalar(1.5), transparent: true, opacity: 0.6, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true, fog: false }));
    ring.position.z = -21;
    g.add(ring);
    const orbit = new THREE.Group();
    for (let i = 0; i < 5; i++) {
      const sp = new THREE.Mesh(new THREE.OctahedronGeometry(1.8, 0), bright(2.2));
      const a = (i / 5) * Math.PI * 2;
      sp.position.set(Math.cos(a) * 24, Math.sin(a) * 24, Math.sin(a * 2) * 6);
      orbit.add(sp);
    }
    g.add(orbit);
    // the pickup lights up the floor and walls around it. The light lives
    // in the world group, always "visible" (intensity 0 when the powerup is
    // taken or out of sight): three.js recompiles every shader in the scene
    // whenever the number of visible lights changes, a multi-second stall.
    const light = new THREE.PointLight(color, 0, 480, 1.5); // strong: powerups flood their room with colour
    light.position.set(g.position.x, g.position.y, g.position.z + 30);
    this.group.add(light);
    // a modelled emblem gets Quake 3's look: it spins upright inside a glassy
    // shell (the rim-lit halo, two bands of the colour round it), no beam,
    // runes or sparks
    let shell = null;
    if (made) {
      for (const o of [beam, runes, ring, orbit]) o.visible = false;
      halo.scale.setScalar(0.9);
      shell = new THREE.Group();
      const band = new THREE.MeshPhongMaterial({ color: col.clone().multiplyScalar(0.6), emissive: col.clone().multiplyScalar(0.5), shininess: 120, specular: 0xffffff, transparent: true, opacity: 0.7 });
      for (const [rx, ry] of [[Math.PI / 2, 0], [Math.PI / 2, Math.PI / 2]]) {
        const t = new THREE.Mesh(new THREE.TorusGeometry(17, 0.55, 8, 64), band);
        t.rotation.set(rx, ry, 0);
        shell.add(t);
      }
      g.add(shell);
    }
    return { core, halo, beam, ring, orbit, color, runes, light, u, parts, kind, shell };
  }

  // ---- weapons dropped by dead players: {d, w, k: keyframes, t0}
  addDrop(info) {
    if (!this.drops) this.drops = new Map();
    if (this.drops.has(info.d)) return;
    // a gun that dropped before is reused (building one costs a frame)
    const poolKey = info.pw ? 'pw:' + info.pw : info.w;
    const kept = this.dropPool?.get(poolKey)?.pop();
    let g, spin, light, model, lod;
    if (kept) {
      ({ g, spin, light, model, lod } = kept);
      g.visible = true;
    } else {
      g = new THREE.Group();
      spin = new THREE.Group();
      if (info.pw) {
        // a dropped powerup (with the time it had left): its emblem, smaller
        // than on its pad, glowing in its colour
        model = itemModel(info.pw, true)?.group || new THREE.Mesh(new THREE.OctahedronGeometry(8, 0), new THREE.MeshBasicMaterial({ color: POWERUPS[info.pw]?.color ?? 0xffffff }));
        model.scale.setScalar(0.7);
        const halo = new THREE.Mesh(new THREE.SphereGeometry(13, 20, 14), new THREE.MeshBasicMaterial({ color: POWERUPS[info.pw]?.color ?? 0xffffff, transparent: true, opacity: 0.14, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
        spin.add(halo);
      } else {
        model = makeWeapon(info.w);
        model.rotation.x = Math.PI / 2;
        model.scale.setScalar(1.6);
        model.position.x = -8;
        animateWeapon(model, 0, false, 0);
      }
      bakeRigid(model, idleParts(model)); // (it tumbles whole, like a pickup)
      spin.add(model); // (no sun shadow, as the pickups)
      // far off: one flat-coloured mesh, as a gun in someone's hands (makeGunLod)
      lod = makeGunLod(model);
      lod.position.copy(model.position); lod.rotation.copy(model.rotation); lod.scale.copy(model.scale);
      lod.visible = false;
      spin.add(lod);
      g.add(spin);
      light = this.lightGrid ? new GridLight().apply(spin) : null; // follows the grid as it flies
    }
    this.group.add(g);
    this.drops.set(info.d, { ...info, g, spin, light, model, lod, phase: Math.random() * 6 });
    this.updateDrops(0, 0);
  }
  removeDrop(id) {
    const v = this.drops?.get(id);
    if (!v) return;
    this.group.remove(v.g);
    this.drops.delete(id);
    this.dropPool = this.dropPool || new Map();
    const key = v.pw ? 'pw:' + v.pw : v.w;
    if (!this.dropPool.has(key)) this.dropPool.set(key, []);
    this.dropPool.get(key).push({ g: v.g, spin: v.spin, light: v.light, model: v.model, lod: v.lod });
  }
  clearDrops() { for (const id of [...(this.drops?.keys() || [])]) this.removeDrop(id); }
  updateDrops(dt, serverNow, camPos = null) {
    if (!this.drops) return;
    for (const v of this.drops.values()) {
      const far = !!camPos && camPos.distanceToSquared(v.g.position) > DROP_LOD_DIST * DROP_LOD_DIST;
      v.model.visible = !far;
      v.lod.visible = far;
      const ms = serverNow ? serverNow - v.t0 : 0;
      const p = dropPosition(v.k, ms);
      const landed = ms >= v.k[v.k.length - 1][0];
      v.g.position.set(p[0], p[1], p[2] + (landed ? Math.sin(this.time * 2 + v.phase) * 3 : 0));
      v.spin.rotation.z += dt * (landed ? 1.6 : 9);
      v.light?.update(this.lightGrid, p, dt);
      // blink out during the last few seconds, like it's about to vanish
      const left = DROP_TIME - ms;
      v.g.visible = left > 3000 || Math.floor(this.time * 8) % 2 === 0;
    }
  }

  setItems(str) {
    for (let i = 0; i < this.itemViews.length; i++) {
      const on = str ? str[i] !== '0' : true;
      this.itemViews[i].group.visible = on;
      this.itemBatch?.setShown(i, on);
    }
  }

  // timers: per item 0 = available, -1 = disabled, else respawn server time
  setTimers(timers) {
    if (!timers) return;
    timers.forEach((t, i) => this.setTimer(i, t));
  }
  // t: 0 available, -1 disabled, -2 waiting on its holder, a server time, or
  // [server time, duration] (respawn times depend on the mode and ProMode)
  setTimer(i, t, dur = null) {
    const v = this.itemViews[i];
    if (!v) return;
    if (Array.isArray(t)) [t, dur] = t;
    v.respawnAt = t;
    v.respawnDur = dur || v.def.respawn;
  }

  update(dt, camPos, serverNow = 0) {
    this.time += dt;
    this.movers?.update(serverNow || performance.now());
    this.itemBatch?.update(this.time);
    for (const v of this.itemViews) this.updateItem(v, dt, serverNow);
    this.simpleItems?.update(); // (the icons follow the bob and the PVS worked out above)
    this.updateDrops(dt, serverNow, camPos);
    this.updateGroundFogs(dt, camPos);
    if (this.fx) updateWorldFx(this.fx, dt, this.time, this.effects, camPos);
    updateAmbience(this, dt, camPos); // steam vents, mist over slime, explosion smoke
    if (camPos) this.sky.position.copy(camPos);
    if (camPos && this.pvs) this.markVisible(camPos);
    this.ghostBatch?.update();
  }

  // one pickup: its ghost while it's away, else spin, bob and glow
  updateItem(v, dt, serverNow) {
    // powerup lights go dark (not invisible, see buildPowerup) when not drawn
    const al = v.group.userData.aura?.light || v.group.userData.mega?.light;
    if (al && (!v.holder.visible || !v.group.visible)) al.intensity = 0;
    if (!v.holder.visible) return; // out of sight: don't animate it either
    // ghost while waiting to respawn: brighter and fuller as it gets close
    const waiting = !v.group.visible && v.respawnAt > 0 && serverNow;
    v.ghost.visible = !!waiting;
    if (waiting) this.updateGhost(v, dt, serverNow);
    if (!v.group.visible) return;
    // (batched: what's left on the CPU keeps time with the GPU's parts)
    if (v.batched) v.spin.rotation.z = this.time * ITEM_SPIN + v.phase;
    else v.spin.rotation.z += dt * ITEM_SPIN;
    if (v.group.userData.animated) animateWeapon(v.group.userData.animated, dt, false, this.time);
    const mega = v.group.userData.mega;
    if (mega) this.updateMega(v, mega);
    v.group.position.z = v.base + Math.sin(this.time * 2 + v.phase) * ITEM_BOB;
    const aura = v.group.userData.aura;
    if (aura) this.updateAura(v, aura, dt);
  }

  updateGhost(v, dt, serverNow) {
    const dur = v.respawnDur || v.def.respawn;
    const remaining = Math.max(0, v.respawnAt - serverNow);
    const p = Math.max(0, Math.min(1, 1 - remaining / dur));
    const soon = remaining < 3000 ? 1 - remaining / 3000 : 0;
    const pulse = soon ? 0.5 + 0.5 * Math.sin(this.time * (6 + soon * 14)) : 0;
    v.gmat.opacity = 0.06 + p * 0.35 + pulse * 0.25 * soon;
    v.gspin.rotation.z += dt * (0.6 + p * 2);
    v.gspin.scale.setScalar(0.6 + p * 0.4);
    v.ghost.position.z = v.base;
    if (this.effects) this.ghostSwirl(v, dt, p, soon);
  }

  // particles in the item's colour swirl in around it, more and more
  // of them as it's about to come back (a flurry in the last seconds)
  ghostSwirl(v, dt, p, soon) {
    v.swirl += dt * (2 + p * p * 26 + soon * 30) * (PERF.fast ? 0.5 : 1) * (1 - 0.5 * PERF.load);
    for (; v.swirl >= 1; v.swirl--) {
      const a = this.time * 3 + Math.random() * Math.PI * 2, r = 20 - p * 8;
      const o = v.origin;
      this.effects.glow.spawn({
        pos: [o[0] + Math.cos(a) * r, o[1] + Math.sin(a) * r, v.base - 18 + Math.random() * 10],
        vel: [-Math.sin(a) * r * 3 - Math.cos(a) * 8, Math.cos(a) * r * 3 - Math.sin(a) * 8, 30 + p * 40],
        life: 0.7, size: 1.3 + p * 0.8, endSize: 0, color: v.color, drag: 1.5,
      });
    }
  }

  updateMega(v, mega) {
    const pulse = 0.5 + 0.5 * Math.sin(this.time * 3);
    mega.glow.scale.setScalar(1 + pulse * 0.15);
    mega.glow.material.opacity = 0.06 + pulse * 0.06;
    mega.light.intensity = 2500 + pulse * 2000;
    // the heart beats: a quick double thump (lub-dub), then a rest
    const b = (this.time * 1.1 + v.phase) % 1;
    const thump = Math.max(0, 1 - Math.abs(b - 0.06) / 0.06) + 0.6 * Math.max(0, 1 - Math.abs(b - 0.24) / 0.06);
    mega.heart.scale.setScalar(1 + thump * 0.14);
  }

  // powerups: faster spin, tumbling core, orbiting sparks, breathing halo
  updateAura(v, aura, dt) {
    v.spin.rotation.z += dt * 1.4;
    if (aura.shell) {
      // (Quake 3: the emblem spins upright, its shell turns the other way)
      aura.shell.rotation.z -= dt * 0.9;
      aura.shell.rotation.x = Math.sin(this.time * 0.7 + v.phase) * 0.35;
    } else {
      aura.core.rotation.x += dt * 1.1;
      aura.core.rotation.y += dt * 0.7;
    }
    const p = 0.5 + 0.5 * Math.sin(this.time * 3 + v.phase);
    aura.halo.scale.setScalar(1 + p * 0.25);
    aura.halo.material.opacity = 0.18 + p * 0.14;
    aura.orbit.rotation.z -= dt * 2.6;
    aura.orbit.rotation.x = Math.sin(this.time * 0.9 + v.phase) * 0.5;
    // every powerup lights up its surroundings, pulsing with its glow
    aura.light.intensity = 16000 + p * 7000;
    if (aura.u) this.updateAuraParts(aura, dt);
    else aura.beam.material.opacity = 0.08 + p * 0.07;
    aura.ring.scale.setScalar(0.8 + ((this.time * 0.6 + v.phase) % 1) * 0.8);
    aura.ring.material.opacity = 0.6 * (1 - ((this.time * 0.6 + v.phase) % 1));
    if (this.effects && !aura.shell && Math.random() < dt * 26) this.auraSpark(v, aura);
  }

  // a modelled powerup's moving parts: runes, shards, flames, eye, heart, wings
  updateAuraParts(aura, dt) {
    aura.u.uTime.value = this.time;
    aura.runes.rotation.z -= dt * 0.5;
    const P = aura.parts;
    if (P.shards) P.shards.rotation.z += dt * 2.2;
    if (P.flames) for (const f of P.flames.children) f.scale.set(0.8 + Math.random() * 0.4, 1, 1);
    if (P.eye) { P.eye.rotation.z = Math.sin(this.time * 0.9) * 0.9; P.eye.rotation.y = Math.sin(this.time * 1.3) * 0.4; }
    if (P.heart) { const b = (this.time * 1.4) % 1; P.heart.scale.setScalar(1 + (b < 0.12 ? b / 0.12 : Math.max(0, 1 - (b - 0.12) / 0.3)) * 0.18); }
    if (P.wings) for (const w of P.wings) w.rotation.x = w.userData.side * Math.sin(this.time * 5) * 0.45;
  }

  // a spark flung up from the orbit
  auraSpark(v, aura) {
    const a = this.time * 4 + Math.random() * 0.6 + (Math.random() < 0.5 ? Math.PI : 0);
    const q = v.group.position;
    const r = 14 + Math.random() * 6;
    this.effects.glow.spawn({ pos: [q.x + Math.cos(a) * r, q.y + Math.sin(a) * r, q.z - 16], vel: [-Math.sin(a) * 40, Math.cos(a) * 40, 70 + Math.random() * 60], life: 1.1, size: 1.8, endSize: 0, color: aura.color, drag: 0.3 });
  }

  // fluid ground fog (Q3 fog volumes)
  updateGroundFogs(dt, camPos) {
    if (!this.groundFogs) this.groundFogs = (this.map.fogVolumes || []).map((v) => new GroundFog(this.group, v));
    for (const f of this.groundFogs) {
      f.setEmitters(this.fogEmitters || []);
      f.update(this.renderer, dt, camPos, this.fogVisible(f));
    }
  }

  // PVS: show only the chunks (and pickups) the camera's cluster can see
  markVisible(camPos) {
    const { row, changed } = this.pvs.update([camPos.x, camPos.y, camPos.z]);
    if (!changed) return;
    for (let i = 0; i < this.chunks.length; i++) this.chunks[i].visible = !row || !!(row[i >> 3] & (1 << (i & 7)));
    for (const v of this.itemViews) v.holder.visible = this.pvs.canSee(v.origin);
  }

  // a fog volume is visible if the PVS can see its centre or any corner
  fogVisible(f) {
    if (!this.pvs) return true;
    if (!f.pvsPoints) {
      const { min, max } = f;
      const z = (min[2] + max[2]) / 2;
      f.pvsPoints = [[(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, z]];
      for (const x of [min[0], max[0]]) for (const y of [min[1], max[1]]) f.pvsPoints.push([x, y, z]);
    }
    return f.pvsPoints.some((p) => this.pvs.canSee(p));
  }

  // for other things in the world (players): in the camera's PVS?
  canSee(p) { return !this.pvs || this.pvs.canSee(p); }

  // explosions blow the fog away
  fogBlast(pos, radius) { for (const f of this.groundFogs || []) f.blast(pos, radius); }

  dispose() {
    disposeAmbience(this);
    for (const f of this.groundFogs || []) f.dispose();
    this.simpleItems?.dispose(); // (its icon atlas and shader too, not only the geometry)
    disposeLamps(this.fx?.lamps); // (the animated shaders' float texture)
    this.ghostBatch?.dispose();
    this.scene.remove(this.group);
    // (not the guns' geometry: every copy of a gun shares it, sharedGeometry)
    // (Points too: the lamps' halo sprites)
    const drop = (o) => { if ((o.isMesh || o.isPoints || o.isLine) && o.geometry && !sharedGeometry(o.geometry)) o.geometry.dispose(); };
    this.group.traverse(drop);
    for (const list of this.dropPool?.values() || []) for (const d of list) d.g.traverse(drop);
  }
}
