// Brush-model movers from converted Quake 3 maps (server/bsp.js exports
// each one's run of triangles in mesh.movers and its description in
// map.movers). func_rotating, func_bobbing and func_pendulum are animated
// here, visual only: they don't collide and aren't networked; everyone
// derives the pose from the server clock, so all players see the same
// phase. Plats, doors and buttons are drawn in their spawn pose and stay
// there until gameplay code moves them with setOffset().
import * as THREE from 'three';
import { makeWorldMaterial } from './materials.js';

// The world material lays its surface patterns out in world space, which
// would make them slide across a moving object. Movers keep their geometry
// in its rest (world) position and move by the mesh matrix, so the world
// material's mover option feeds the shader the untransformed position,
// pinning the pattern to the object (and leaves relief off: it needs the
// real view ray).
const moverMaterial = () => makeWorldMaterial({ mover: true });

const TAU = Math.PI * 2;
const _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _one = new THREE.Vector3(1, 1, 1);

// Returns { meshes, byIndex, update(serverMs), setOffset(i, x, y, z) } or
// null when the map has no drawn movers. byIndex[i] is map.movers[i]'s mesh.
export function buildMovers(group, map) {
  const list = map.movers, data = map.mesh?.movers;
  if (!list?.length || !data) return null;
  const mat = moverMaterial();
  const items = [];
  const byIndex = new Array(list.length).fill(null);
  for (const [idx, mv] of list.entries()) {
    const a = mv.first, b = mv.first + mv.count;
    if (mv.count <= 0 || b * 3 > data.positions.length) continue;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(data.positions.slice(a * 3, b * 3), 3));
    g.setAttribute('color', new THREE.BufferAttribute(data.colors.slice(a * 3, b * 3), 3, true));
    if (data.fullColors) g.setAttribute('aFull', new THREE.BufferAttribute(data.fullColors.slice(a * 3, b * 3), 3, true)); // r_fullbright
    g.setAttribute('aMat', new THREE.BufferAttribute(data.mats.slice(a, b), 1));
    // no per-surface anchoring (the shader falls back to plain projection)
    g.setAttribute('aFace', new THREE.BufferAttribute(new Float32Array(mv.count * 4), 4));
    g.computeVertexNormals(); // non-indexed: flat face normals
    g.computeBoundingSphere();
    const m = new THREE.Mesh(g, mat);
    m.receiveShadow = true;
    m.matrixAutoUpdate = false;
    m.name = `mover:${mv.kind}`;
    group.add(m);
    byIndex[idx] = m;
    items.push({ mv, mesh: m, pivot: new THREE.Vector3(...(mv.pivot || [0, 0, 0])), axis: new THREE.Vector3(...(mv.axis || [0, 0, 1])).normalize() });
  }
  if (!items.length) return null;

  // mesh matrix: rotate `angle` about `axis` through the pivot, then shift
  const pose = (it, angle, shift = 0) => {
    _q.setFromAxisAngle(it.axis, angle);
    // T(pivot + shift) * R * T(-pivot)
    _p.copy(it.pivot).applyQuaternion(_q).negate().add(it.pivot);
    if (shift) _p.addScaledVector(it.axis, shift);
    it.mesh.matrix.compose(_p, _q, _one);
    it.mesh.matrixWorldNeedsUpdate = true;
  };
  return {
    meshes: items.map((it) => it.mesh),
    byIndex,
    // move a plat / door / button away from its spawn pose (world units)
    setOffset(i, x, y, z) {
      const m = byIndex[i];
      if (!m) return;
      m.matrix.makeTranslation(x, y, z);
      m.matrixWorldNeedsUpdate = true;
    },
    update(ms) {
      const t = ms / 1000;
      for (const it of items) {
        const mv = it.mv;
        if (mv.kind === 'rotate') {
          // degrees per second; the modulo keeps float precision on long uptimes
          pose(it, (((mv.speed * t) % 360) * Math.PI) / 180);
        } else if (mv.kind === 'bob') {
          const p = mv.period || 4;
          const s = Math.sin(TAU * ((t % p) / p - (mv.phase || 0)));
          pose(it, 0, (mv.height ?? 32) * s);
        } else if (mv.kind === 'swing') {
          const p = mv.period || 2;
          const s = Math.sin(TAU * ((t % p) / p - (mv.phase || 0)));
          pose(it, ((mv.amp ?? 30) * s * Math.PI) / 180);
        }
      }
    },
  };
}
