// "Show hitboxes" (debug), from shared/hitbox.js: what the server's shots
// hit, every remote player's box (Q3's 30 x 30 from the feet, its top at the
// beast's height, lower crouched; yellow) with its headshot zone (the top
// fifth, red) when the room has the bonus, and every shootable corpse's flat
// box (orange). In rooms that put the blood on the body, the capsule rig
// inside the box is drawn dim cyan: it never decides a hit, it only places
// the blood (a legend in the corner says so).
// One LineSegments per body, its vertices rewritten each frame.

import * as THREE from 'three';
import { buildRig, newRig, CAPSULES, RIG_STRIDE, HEAD_ZONE } from '/shared/hitbox.js';

const RING = 12;   // segments per circle
const ARC = 6;     // segments per half circle on a cap
// per capsule: 2 rings, 4 side lines, 2 caps x 2 half circles
const CAP_SEGS = 2 * RING + 4 + 4 * ARC;
const RIG_VERTS = CAPSULES * CAP_SEGS * 2;
const BOX_VERTS = 24;
const ZONE_VERTS = 8; // the headshot zone's line around the box

const COLORS = { rig: 0x3aa8b8, head: 0xff5050, box: 0xffd040, corpse: 0xff9040 };
const BOX = new THREE.Color(COLORS.box), ZONE = new THREE.Color(COLORS.head), BODY = new THREE.Color(COLORS.rig);

export class HitboxView {
  constructor(scene) {
    this.scene = scene;
    this.items = new Map(); // key -> {lines, kind}
    this.rig = newRig();
    this.seen = new Set();
  }

  // bodies: [{ key, min, max, pose? } | { key, min, max, corpse }]
  // opts: { headshots (draw the head zone), body (the blood-only rig) }
  update(bodies, opts = {}) {
    this.seen.clear();
    this.showLegend(opts);
    for (const b of bodies) {
      this.seen.add(b.key);
      const kind = b.pose ? 'rig' : b.corpse ? 'corpse' : 'box';
      let it = this.items.get(b.key);
      if (!it || it.kind !== kind) {
        if (it) this.drop(b.key, it);
        it = this.make(kind);
        this.items.set(b.key, it);
      }
      it.lines.visible = true;
      const pos = it.lines.geometry.attributes.position;
      if (kind === 'rig') this.writeRig(pos.array, buildRig(b.pose, this.rig));
      const v0 = kind === 'rig' ? RIG_VERTS : 0;
      writeBox(pos.array, b.min, b.max, v0);
      // the headshot zone: a red line around the box where the top fifth starts
      writeZone(pos.array, b.min, b.max, v0 + BOX_VERTS, kind !== 'corpse' && !!opts.headshots);
      pos.needsUpdate = true;
      it.lines.geometry.computeBoundingSphere();
    }
    for (const [key, it] of this.items) if (!this.seen.has(key)) this.drop(key, it);
  }

  hide() {
    for (const [key, it] of this.items) this.drop(key, it);
    this.showLegend(null);
  }

  // what the colours mean (a corner label while the view is on)
  showLegend(opts) {
    if (typeof document === 'undefined') return;
    const html = opts ? '<b style="color:#ffd040">yellow box: hits (damage)</b>'
      + (opts.headshots ? '<br><span style="color:#ff5050">red line: headshot zone above</span>' : '')
      + (opts.body ? '<br><span style="color:#5cc8d8">cyan: body, blood only</span>' : '') : '';
    if (!html) { this.legend?.remove(); this.legend = null; this.legendHtml = ''; return; }
    if (!this.legend) {
      this.legend = document.createElement('div');
      this.legend.id = 'hitbox-legend';
      this.legend.style.cssText = 'position:fixed;left:12px;bottom:84px;z-index:20;font:12px/1.4 monospace;background:rgba(0,0,0,.55);color:#ddd;padding:6px 9px;border-radius:4px;pointer-events:none';
      document.body.appendChild(this.legend);
    }
    if (this.legendHtml !== html) { this.legend.innerHTML = html; this.legendHtml = html; }
  }

  make(kind) {
    const n = (kind === 'rig' ? RIG_VERTS : 0) + BOX_VERTS + ZONE_VERTS;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    const col = new Float32Array(n * 3);
    const paint = (from, to, c) => { for (let i = from; i < to; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; } };
    const v0 = kind === 'rig' ? RIG_VERTS : 0;
    paint(0, v0, BODY); // the rig: blood only
    paint(v0, v0 + BOX_VERTS, kind === 'corpse' ? new THREE.Color(COLORS.corpse) : BOX); // the box: what hits
    paint(v0 + BOX_VERTS, n, ZONE);
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const mat = new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false, transparent: true, opacity: 0.9, fog: false });
    const lines = new THREE.LineSegments(g, mat);
    lines.renderOrder = 999;
    lines.frustumCulled = false;
    this.scene.add(lines);
    return { lines, kind };
  }

  drop(key, it) {
    this.scene.remove(it.lines);
    it.lines.geometry.dispose();
    it.lines.material.dispose();
    this.items.delete(key);
  }

  writeRig(out, rig) {
    let v = 0;
    for (let i = 0; i < CAPSULES; i++) {
      const b = i * RIG_STRIDE;
      v = writeCapsule(out, v, rig[b], rig[b + 1], rig[b + 2], rig[b + 3], rig[b + 4], rig[b + 5], rig[b + 6]);
    }
  }
}

// a capsule's wireframe as line segments; returns the next vertex index
function writeCapsule(out, v, ax, ay, az, bx, by, bz, r) {
  let dx = bx - ax, dy = by - ay, dz = bz - az;
  const len = Math.hypot(dx, dy, dz);
  if (len > 1e-6) { dx /= len; dy /= len; dz /= len; } else { dx = 0; dy = 0; dz = 1; }
  // two unit vectors perpendicular to the axis
  let ux, uy, uz;
  if (Math.abs(dz) < 0.9) { ux = -dy; uy = dx; uz = 0; } else { ux = 0; uy = -dz; uz = dy; }
  const ul = Math.hypot(ux, uy, uz); ux /= ul; uy /= ul; uz /= ul;
  const wx = dy * uz - dz * uy, wy = dz * ux - dx * uz, wz = dx * uy - dy * ux;
  const P = (cx, cy, cz, c, s, a) => { // point on a circle / arc around (cx, cy, cz)
    out[v * 3] = cx + r * (ux * c + wx * s + dx * a);
    out[v * 3 + 1] = cy + r * (uy * c + wy * s + dy * a);
    out[v * 3 + 2] = cz + r * (uz * c + wz * s + dz * a);
    v++;
  };
  // end rings
  for (const [cx, cy, cz] of [[ax, ay, az], [bx, by, bz]]) {
    for (let i = 0; i < RING; i++) {
      const a0 = (i / RING) * Math.PI * 2, a1 = ((i + 1) / RING) * Math.PI * 2;
      P(cx, cy, cz, Math.cos(a0), Math.sin(a0), 0);
      P(cx, cy, cz, Math.cos(a1), Math.sin(a1), 0);
    }
  }
  // side lines
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
    P(ax, ay, az, c, s, 0);
    P(bx, by, bz, c, s, 0);
  }
  // caps: two half circles each, bulging away from the other end
  for (const [cx, cy, cz, sign] of [[ax, ay, az, -1], [bx, by, bz, 1]]) {
    for (let k = 0; k < 2; k++) {
      for (let i = 0; i < ARC; i++) {
        const a0 = (i / ARC) * Math.PI, a1 = ((i + 1) / ARC) * Math.PI;
        const c0 = Math.cos(a0), s0 = Math.sin(a0) * sign, c1 = Math.cos(a1), s1 = Math.sin(a1) * sign;
        if (k === 0) { P(cx, cy, cz, c0, 0, s0); P(cx, cy, cz, c1, 0, s1); } else { P(cx, cy, cz, 0, c0, s0); P(cx, cy, cz, 0, c1, s1); }
      }
    }
  }
  return v;
}

// the headshot zone's lower edge: a ring around the box at the top fifth
// (collapsed to a point when the room has no headshots)
function writeZone(out, min, max, v, on) {
  const z = max[2] - HEAD_ZONE * (max[2] - min[2]);
  const put = (x, y) => { out[v * 3] = on ? x : min[0]; out[v * 3 + 1] = on ? y : min[1]; out[v * 3 + 2] = on ? z : min[2]; v++; };
  put(min[0], min[1]); put(max[0], min[1]);
  put(max[0], min[1]); put(max[0], max[1]);
  put(max[0], max[1]); put(min[0], max[1]);
  put(min[0], max[1]); put(min[0], min[1]);
}

// an axis-aligned box's 12 edges, from vertex v on
function writeBox(out, min, max, v = 0) {
  const put = (x, y, z) => { out[v * 3] = x; out[v * 3 + 1] = y; out[v * 3 + 2] = z; v++; };
  const X = [min[0], max[0]], Y = [min[1], max[1]], Z = [min[2], max[2]];
  for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) {
    put(X[0], Y[i], Z[j]); put(X[1], Y[i], Z[j]);
    put(X[i], Y[0], Z[j]); put(X[i], Y[1], Z[j]);
    put(X[i], Y[j], Z[0]); put(X[i], Y[j], Z[1]);
  }
}
