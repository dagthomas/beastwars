// Blob shadows, Quake 3's cg_shadows 1: a soft dark disc on the floor under
// each beast and each pickup, lying along the floor's slope, smaller and
// fainter the higher the thing is above it. All of them are one instanced
// mesh: one draw, whatever the count. (Settings: Shadows.)
import * as THREE from 'three';

const REACH = 220; // how far above the floor a shadow still shows

let tex = null;
function blobTexture() {
  if (tex) return tex;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  // (an alpha map is read from the colour, not the alpha: white to black)
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, '#fff');
  grad.addColorStop(0.5, '#d8d8d8');
  grad.addColorStop(1, '#000');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  tex = new THREE.CanvasTexture(c);
  return tex;
}

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _n = new THREE.Vector3(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
const UP = new THREE.Vector3(0, 0, 1);
const _c = new THREE.Color();

export class BlobShadows {
  // world: the collision world (trace); max: how many at once
  constructor(scene, world, max = 96) {
    this.world = world;
    this.max = max;
    const mat = new THREE.MeshBasicMaterial({ color: 0x000000, alphaMap: blobTexture(), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    // each blob's darkness rides in its instance colour's red channel
    mat.onBeforeCompile = (sh) => {
      sh.fragmentShader = sh.fragmentShader.replace('#include <alphamap_fragment>', `#include <alphamap_fragment>
#ifdef USE_INSTANCING_COLOR
  diffuseColor.a *= vColor.r;
#endif`);
    };
    mat.customProgramCacheKey = () => 'blob-shadows';
    this.mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), mat, max);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.setColorAt(0, _c.setRGB(1, 1, 1));
    this.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1; // (after the floor)
    this.mesh.count = 0;
    scene.add(this.mesh);
    this.n = 0;
  }

  begin() { this.n = 0; }

  // a shadow under pos ([x, y, z]: the thing's lowest point, roughly), r units
  // across at the floor, strength 0..1. floor: a known floor ({ z, normal })
  // to skip the trace (things that never move: pickups)
  add(pos, r, strength = 0.55, floor = null) {
    if (this.n >= this.max) return;
    let z, nx, ny, nz;
    if (floor) {
      z = floor.z;
      [nx, ny, nz] = floor.normal;
    } else {
      const tr = this.world.trace([pos[0], pos[1], pos[2]], [pos[0], pos[1], pos[2] - REACH]);
      if (tr.startsolid || tr.fraction >= 1) return;
      z = tr.endpos[2];
      [nx, ny, nz] = tr.normal;
      if (nz < 0.5) return; // (a wall, not a floor)
    }
    const h = Math.max(0, pos[2] - z);
    const k = 1 - h / REACH;
    if (k <= 0) return;
    _n.set(nx, ny, nz);
    _q.setFromUnitVectors(UP, _n);
    _p.set(pos[0], pos[1], z + 0.4);
    const size = r * (0.6 + 0.4 * k);
    _m.compose(_p, _q, _s.set(size, size, 1));
    this.mesh.setMatrixAt(this.n, _m);
    this.mesh.setColorAt(this.n, _c.setRGB(strength * k, 0, 0));
    this.n++;
  }

  // the floor under a point, once (for a pickup): { z, normal } or null
  floorAt(pos) {
    const tr = this.world.trace([pos[0], pos[1], pos[2]], [pos[0], pos[1], pos[2] - REACH]);
    if (tr.startsolid || tr.fraction >= 1 || tr.normal[2] < 0.5) return null;
    return { z: tr.endpos[2], normal: [...tr.normal] };
  }

  end() {
    const m = this.mesh;
    m.count = this.n;
    m.visible = this.n > 0;
    if (!this.n) return;
    m.instanceMatrix.clearUpdateRanges();
    m.instanceMatrix.addUpdateRange(0, this.n * 16);
    m.instanceMatrix.needsUpdate = true;
    m.instanceColor.clearUpdateRanges();
    m.instanceColor.addUpdateRange(0, this.n * 3);
    m.instanceColor.needsUpdate = true;
  }

  dispose() {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
