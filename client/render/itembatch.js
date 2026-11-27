// The map's pickups in a few draws. Each pickup is a dozen little meshes in
// a few materials, and three.js pays for every one of them every frame
// (culling, matrices, uniforms, the draw), while all a pickup ever does is
// spin and bob in place, or vanish while it's taken. So the parts that hold
// still on the spinner go into one mesh per kind of material for the whole
// map, each vertex carrying its pickup's pivot, phase and grid light, and
// the vertex shader spins and bobs them (WorldView.update's motion, the
// same formula) and folds a taken pickup away (setShown). Their colours and
// glow go per vertex too, a gun's glowing parts pulsing as animateWeapon
// pulses them. Moving parts (a gun's orb or saw) and textured ones stay
// where they were, moved by the CPU.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { bevelOf, tagPlain, BOX_ATTRS } from './bevel.js';
import { gridLightPerVertex } from './gridlight.js';

export const ITEM_SPIN = 1.6, ITEM_BOB = 3; // (rad/s, units: WorldView.update)

const VERT_HEAD = `
attribute vec3 aPivot; attribute vec2 aItem; // (phase, shown)
uniform float uItemTime;
vec3 ibSpin(vec3 v) {
  float a = uItemTime * ${ITEM_SPIN.toFixed(3)} + aItem.x, c = cos(a), s = sin(a);
  return vec3(c * v.x - s * v.y, s * v.x + c * v.y, v.z);
}`;

const lit = (m) => m.isMeshLambertMaterial || m.isMeshPhongMaterial || m.isMeshStandardMaterial;
// materials that draw alike apart from their colour and glow
// (an opaque plain metal / roughness material's metalness and roughness
// go per vertex too: perVertexPbr. Not see-through ones: merged, their
// parts would draw in another order)
const pbrPerVertex = (m) => m.type === 'MeshStandardMaterial' && !m.transparent && !m.roughnessMap && !m.metalnessMap && !m.alphaMap;
const sig = (m) => [m.type, m.flatShading, m.transparent, pbrPerVertex(m) ? '' : m.opacity, m.blending, m.depthWrite, m.depthTest, m.side, m.fog,
  m.wireframe, m.alphaTest, m.shininess, m.specular?.getHex(), ...(pbrPerVertex(m) ? [] : [m.metalness, m.roughness]), m.toneMapped, bevelOf(m)?.join(','), m.normalMap?.uuid,
  ...(pbrPerVertex(m) ? [m.envMap?.uuid, m.envMapIntensity, m.customProgramCacheKey()] : [])].join('|');

// metalness, roughness and opacity from the vertices (aPbr): the shader's
// uniforms of those names become plain globals set from the varying as
// main() starts, so whatever reads them (three's chunks, the bevel's and
// the guns' wear patches alike) reads the vertex's
function perVertexPbr(sh) {
  const u = ['uniform float metalness;', 'uniform float roughness;', 'uniform float opacity;', 'void main() {'];
  if (!u.every((d) => sh.fragmentShader.split(d).length === 2)) throw new Error('itembatch: unexpected Standard shader');
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', '#include <common>\nattribute vec3 aPbr; varying vec3 vPbr;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPbr = aPbr;');
  sh.fragmentShader = sh.fragmentShader
    .replace(u[0], 'varying vec3 vPbr;\nfloat metalness;')
    .replace(u[1], 'float roughness;')
    .replace(u[2], 'float opacity;')
    .replace(u[3], 'void main() {\n\tmetalness = vPbr.x; roughness = vPbr.y; opacity = vPbr.z;');
}

export class ItemBatch {
  constructor(parent) {
    this.parent = parent;
    this.time = { value: 0 };
    this.keep = { value: 1 };
    this.bins = new Map(); // signature -> { mat, geos }
    this.ranges = []; // per item: [[aItem attribute, first, count], ...]
    this.meshes = [];
  }

  // Take the still parts under spin (unrotated, where it rests) for item i;
  // leave: subtrees that move on their own. pivot: spin's world origin.
  add(i, spin, pivot, phase, light, leave = new Set()) {
    spin.updateMatrixWorld(true);
    const inv = spin.matrixWorld.clone().invert(), m4 = new THREE.Matrix4();
    const [amb, dirCol, dir, keep] = light ? light.values() : [null, null, null, 1];
    this.keep.value = keep;
    const take = [];
    const walk = (o) => {
      for (const c of o.children) {
        if (leave.has(c) || !c.visible) continue;
        const m = c.material;
        if (c.isMesh && !c.isSkinnedMesh && !Array.isArray(m) && !m.map && !c.children.length
          && (lit(m) || m.isMeshBasicMaterial) && c.geometry.getAttribute('position')) take.push(c);
        else walk(c);
      }
    };
    walk(spin);
    const col = new THREE.Color(), emis = new THREE.Color();
    for (const o of take) {
      const m = o.material, key = sig(m);
      let bin = this.bins.get(key);
      if (!bin) this.bins.set(key, bin = { mat: this.material(m), geos: [], lit: lit(m), bevel: !!bevelOf(m), pbr: pbrPerVertex(m), items: [] });
      const src = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', src.getAttribute('position').clone());
      if (bin.lit) g.setAttribute('normal', src.getAttribute('normal')?.clone() || new THREE.BufferAttribute(new Float32Array(src.attributes.position.count * 3), 3));
      if (bin.bevel) { tagPlain(src); for (const k of BOX_ATTRS) g.setAttribute(k, src.getAttribute(k).clone()); }
      // (a modelled gun's skin maps: render/beastskin.js reads them through uv1)
      if (m.normalMap) g.setAttribute('uv1', src.getAttribute('uv1')?.clone() || new THREE.BufferAttribute(new Float32Array(src.attributes.position.count * 2), 2));
      g.applyMatrix4(m4.multiplyMatrices(inv, o.matrixWorld)); // (the box frames are the boxes' own)
      const n = g.attributes.position.count;
      const vc = m.vertexColors ? src.getAttribute('color') : null;
      col.copy(m.color);
      emis.setRGB(0, 0, 0);
      // (a glowing part: animateWeapon's idle pulse, glow * (0.75 + 0.25 sin(5t + id)))
      const glow = o.userData?.glow;
      if (m.emissive) emis.copy(m.emissive).multiplyScalar(glow ? glow * 0.75 : m.emissiveIntensity ?? 1);
      const C = new Float32Array(n * 3), P = new Float32Array(n * 3), I = new Float32Array(n * 2);
      const E = bin.lit ? new Float32Array(n * 3) : null, W = bin.lit ? new Float32Array(n * 2) : null;
      const G = bin.lit ? [new Float32Array(n * 3), new Float32Array(n * 3), new Float32Array(n * 3)] : null;
      for (let v = 0; v < n; v++) {
        const k = vc ? [vc.getX(v), vc.getY(v), vc.getZ(v)] : [1, 1, 1];
        C[v * 3] = col.r * k[0]; C[v * 3 + 1] = col.g * k[1]; C[v * 3 + 2] = col.b * k[2];
        P[v * 3] = pivot.x; P[v * 3 + 1] = pivot.y; P[v * 3 + 2] = pivot.z;
        I[v * 2] = phase; I[v * 2 + 1] = 1;
        if (E) { E[v * 3] = emis.r; E[v * 3 + 1] = emis.g; E[v * 3 + 2] = emis.b; W[v * 2] = glow ? 1 / 3 : 0; W[v * 2 + 1] = o.id; }
        if (G && amb) {
          G[0][v * 3] = amb.r; G[0][v * 3 + 1] = amb.g; G[0][v * 3 + 2] = amb.b;
          G[1][v * 3] = dirCol.r; G[1][v * 3 + 1] = dirCol.g; G[1][v * 3 + 2] = dirCol.b;
          G[2][v * 3] = dir.x; G[2][v * 3 + 1] = dir.y; G[2][v * 3 + 2] = dir.z;
        }
      }
      g.setAttribute('color', new THREE.BufferAttribute(C, 3));
      if (bin.pbr) g.setAttribute('aPbr', new THREE.BufferAttribute(new Float32Array(n * 3).map((_, k) => [m.metalness, m.roughness, m.opacity][k % 3]), 3));
      g.setAttribute('aPivot', new THREE.BufferAttribute(P, 3));
      g.setAttribute('aItem', new THREE.BufferAttribute(I, 2));
      if (E) {
        g.setAttribute('aEmissive', new THREE.BufferAttribute(E, 3));
        g.setAttribute('aGlow', new THREE.BufferAttribute(W, 2));
        g.setAttribute('aGridAmb', new THREE.BufferAttribute(G[0], 3));
        g.setAttribute('aGridDirCol', new THREE.BufferAttribute(G[1], 3));
        g.setAttribute('aGridDir', new THREE.BufferAttribute(G[2], 3));
      }
      bin.geos.push(g);
      bin.items.push([i, n]);
      o.removeFromParent();
    }
    return take.length;
  }

  // one material per bin: the first part's, white, its colours and glow
  // coming from the vertices, spun and bobbed by the vertex shader
  material(src) {
    const m = src.clone();
    m.color.set(0xffffff);
    m.vertexColors = true;
    if (m.emissive) { m.emissive.set(0); m.emissiveIntensity = 1; }
    const isLit = lit(m), pbr = pbrPerVertex(m);
    const prev = m.onBeforeCompile, prevKey = m.customProgramCacheKey();
    m.onBeforeCompile = (sh, r) => {
      prev.call(m, sh, r);
      sh.uniforms.uItemTime = this.time;
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', `#include <common>${VERT_HEAD}${isLit ? '\nattribute vec3 aEmissive; attribute vec2 aGlow; varying vec3 vEmissive;' : ''}`)
        // (lit: beginnormal_vertex comes first; basic has none)
        .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nobjectNormal = ibSpin(objectNormal);')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
transformed = aItem.y > 0.5 ? ibSpin(transformed) + aPivot + vec3(0.0, 0.0, sin(uItemTime * 2.0 + aItem.x) * ${ITEM_BOB.toFixed(1)}) : aPivot;${isLit ? '\nvEmissive = aEmissive * (1.0 + aGlow.x * sin(uItemTime * 5.0 + aGlow.y));' : ''}`);
      if (isLit) {
        sh.fragmentShader = sh.fragmentShader
          .replace('#include <common>', '#include <common>\nvarying vec3 vEmissive;')
          .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vEmissive;');
        gridLightPerVertex(sh, this.keep);
      }
      if (pbr) perVertexPbr(sh);
    };
    m.customProgramCacheKey = () => prevKey + (pbr ? '|itembatch|pbr' : '|itembatch');
    return m;
  }

  // merge what was added: one mesh per bin, under parent
  build() {
    for (const bin of this.bins.values()) {
      const geo = mergeGeometries(bin.geos);
      for (const g of bin.geos) g.dispose();
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, bin.mat);
      mesh.frustumCulled = false; // (the vertex shader puts them all over the map)
      mesh.matrixAutoUpdate = false;
      if (bin.mat.transparent) mesh.renderOrder = 1;
      this.parent.add(mesh);
      this.meshes.push(mesh);
      // where each item's vertices are, to show / fold them
      const attr = geo.getAttribute('aItem');
      let first = 0;
      for (const [i, n] of bin.items) {
        (this.ranges[i] ||= []).push([attr, first, n]);
        first += n;
      }
    }
    this.bins.clear();
    this.shown = [];
  }

  // a pickup there or taken (cheap when nothing changed)
  setShown(i, on) {
    if (this.shown[i] === on || !this.ranges[i]) return;
    this.shown[i] = on;
    for (const [attr, first, n] of this.ranges[i]) {
      for (let v = first; v < first + n; v++) attr.array[v * 2 + 1] = on ? 1 : 0;
      attr.addUpdateRange(first * 2, n * 2);
      attr.needsUpdate = true;
    }
  }

  update(time) { this.time.value = time; }
}
