// Gear on a beast (shared/accessories.js): hats, glasses, neckwear and back
// pieces, built from a few low-poly blocks onto the model's bones (the head,
// the neck, the chest), so they move, light and skin like the rest of the
// body: buildSkin() folds them into the beast's skinned meshes, one draw
// call per material. Hats sit on the skull between the ears, glasses on the
// eye line (wherever the sculpt put the eyes), a cape hangs off the
// shoulders on springs and streams back when running. Cosmetic only.
import * as THREE from 'three';
import { boxGeo, bevelMaterial } from './bevel.js';
import { PERF } from '../perf.js';

const mats = new Map();
// a material of the gear's own (never the fur's: no shells grow on a hat)
function gm(color, { shiny = 0, glow = 0 } = {}) {
  const key = `${color}:${shiny}:${glow}`;
  let m = mats.get(key);
  if (!m) {
    m = shiny
      ? new THREE.MeshPhongMaterial({ color, shininess: shiny, specular: new THREE.Color(color).lerp(new THREE.Color(0xffffff), 0.5), flatShading: true })
      : new THREE.MeshLambertMaterial({ color, flatShading: true });
    if (glow) { m.emissive = new THREE.Color(color); m.emissiveIntensity = glow; }
    m.name = 'gear';
    m = bevelMaterial(m, 'soft');
    mats.set(key, m);
  }
  return m;
}
const seg = (n) => (PERF.fast ? Math.max(5, Math.round(n * 0.6)) : n);
function mk(geo, mat, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.castShadow = true;
  return m;
}
const box = (w, h, d, mat, x, y, z) => mk(boxGeo(w, h, d), mat, x, y, z);
const cyl = (rt, rb, h, mat, x, y, z, s = 10) => mk(new THREE.CylinderGeometry(rt, rb, h, seg(s)), mat, x, y, z);
const ball = (r, mat, x, y, z) => mk(new THREE.IcosahedronGeometry(r, PERF.fast ? 0 : 1), mat, x, y, z);
const dome = (r, mat, x, y, z) => mk(new THREE.SphereGeometry(r, seg(10), 5, 0, Math.PI * 2, 0, Math.PI / 2), mat, x, y, z);
const ring = (r, t, mat, x, y, z, s = 14) => mk(new THREE.TorusGeometry(r, t, 4, seg(s)), mat, x, y, z);

const GOLD = 0xf2c230, METAL = 0x9aa3ad, DARK = 0x1c1c22;

// ---------------------------------------------------------------- hats
// built standing on y = 0, the front towards +x
const HATS = {
  cap(g) {
    g.add(dome(4.6, gm(0xd8302a), 0, 0, 0));
    const brim = cyl(3.4, 3.4, 0.35, gm(0xd8302a), 4.2, 0.2, 0);
    brim.scale.set(1.25, 1, 1.15);
    g.add(brim, ball(0.6, gm(0xf2f2f2), 0, 4.5, 0));
  },
  party(g) {
    const c = cyl(0.15, 3.1, 7.5, gm(0x3aa0ff), 0, 3.75, 0);
    g.add(c, ring(3, 0.35, gm(0xffd23a), 0, 0.4, 0), ring(2, 0.3, gm(0xff4fa0), 0, 2.9, 0), ball(0.9, gm(0xffd23a), 0, 7.6, 0));
    for (const o of g.children.slice(1, 3)) o.rotation.x = Math.PI / 2;
    g.rotation.z = -0.2; g.rotation.x = 0.15;
  },
  beanie(g) {
    const d = dome(4.8, gm(0x2f6a4a), 0, 0.6, 0); d.scale.y = 1.15;
    g.add(d, cyl(5, 5, 1.6, gm(0x24543a), 0, 0.5, 0, 12), ball(1.3, gm(0xf2ead8), 0, 6.3, 0));
  },
  cowboy(g) {
    const m = gm(0x8a5a2e);
    const brim = cyl(8.2, 8.2, 0.45, m, 0, 0.6, 0, 14); brim.scale.set(1, 1, 0.9);
    const crown = cyl(3.4, 4.3, 4.6, m, -0.2, 3, 0, 10);
    const dent = box(0.8, 0.6, 3.2, gm(0x6a4220), -0.2, 5.3, 0);
    g.add(brim, crown, dent, cyl(4.35, 4.35, 0.8, gm(0x2a1a10), -0.2, 1.4, 0, 10));
    // the brim curls up at the sides
    for (const s of [-1, 1]) { const l = box(5, 0.4, 1.8, m, 0, 1.3, s * 7.2); l.rotation.x = s * 0.6; g.add(l); }
  },
  tophat(g) {
    g.add(cyl(6, 6, 0.45, gm(DARK), 0, 0.3, 0, 14), cyl(3.9, 3.9, 8, gm(DARK), 0, 4.4, 0, 12), cyl(3.95, 3.95, 1.1, gm(0xc0182a), 0, 1.3, 0, 12));
    g.rotation.z = -0.12;
  },
  viking(g) {
    const steel = gm(METAL, { shiny: 60 });
    const d = dome(5.2, steel, 0, 0, 0); d.scale.y = 1.05;
    g.add(d, ring(5.1, 0.5, gm(0x7a5a30), 0, 0.3, 0), box(0.8, 5.6, 0.8, steel, 4.4, 2.2, 0));
    g.children[1].rotation.x = Math.PI / 2;
    for (const s of [-1, 1]) {
      // horns: three tapering pieces curling up and out
      const h = new THREE.Group(); h.position.set(0, 2.2, s * 4.6); h.rotation.x = s * 1.15;
      let parent = h, r = 1.2;
      for (let i = 0; i < 3; i++) {
        const p = cyl(r * 0.7, r, 2.6, gm(0xf0e6cc), 0, 1.3, 0, 7);
        const nxt = new THREE.Group(); nxt.position.y = 2.4; nxt.rotation.x = -s * 0.5;
        parent.add(p, nxt); parent = nxt; r *= 0.7;
      }
      g.add(h);
    }
  },
  crown(g) {
    const gold = gm(GOLD, { shiny: 90 });
    const band = mk(new THREE.CylinderGeometry(3.9, 3.7, 2.2, seg(10), 1, true), gold, 0, 1.1, 0);
    band.material = gold;
    g.add(band);
    const n = 5;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const sp = cyl(0, 0.75, 2.4, gold, Math.cos(a) * 3.8, 3.3, Math.sin(a) * 3.8, 4);
      g.add(sp, ball(0.38, gold, Math.cos(a) * 3.8, 4.6, Math.sin(a) * 3.8));
      g.add(ball(0.5, gm([0xe0202a, 0x2a7ae0, 0x2ac060][i % 3], { shiny: 120 }), Math.cos(a) * 3.95, 1.1, Math.sin(a) * 3.95));
    }
    g.rotation.z = -0.1;
  },
};
// where a hat sits on each species' skull (head space) and how big
const HAT_AT = {
  frog: [-0.6, 8.8, 1.25], croc: [-0.8, 8.9, 1.05], fish: [0.8, 12, 1.05], owl: [-0.4, 12.5, 1.05],
  hawk: [-0.4, 11.6, 0.95], boar: [-0.6, 11.5, 1], bear: [-0.6, 11.6, 1.05], panda: [-0.6, 11.6, 1.05],
};

// ---------------------------------------------------------------- glasses
function glasses(id, m, hd) {
  const g = new THREE.Group();
  const P = m.eyePts, R = m.eyeR || [2, 2];
  if (!P || P.length < 2) return g;
  const fish = m.appearance.head === 'fish';
  const frame = id === 'aviators' ? gm(GOLD, { shiny: 80 }) : id === 'monocle' ? gm(GOLD, { shiny: 80 }) : gm(DARK);
  const lensMat = id === 'shades' ? gm(0x101014, { shiny: 120 }) : id === 'aviators' ? gm(0x2a3a2a, { shiny: 120 }) : null;
  const lenses = id === 'monocle' ? [1] : [0, 1];
  for (const i of lenses) {
    const p = P[i], s = Math.sign(p.z) || 1;
    const r = Math.max(1.3, R[i] * 1.35) * (id === 'shades' ? 1.1 : 1);
    const lens = new THREE.Group();
    if (fish) { lens.position.set(p.x - 0.8, p.y, p.z + s * 0.9); lens.rotation.y = s > 0 ? 0 : Math.PI; }
    else { lens.position.set(p.x + 0.45, p.y, p.z); lens.rotation.y = Math.PI / 2; }
    const rim = ring(r, id === 'monocle' ? 0.22 : 0.26, frame, 0, 0, 0);
    if (id === 'aviators') rim.scale.y = 1.15;
    lens.add(rim);
    if (lensMat) {
      const disc = mk(new THREE.CircleGeometry(r, seg(14)), lensMat, 0, 0, 0.05);
      if (id === 'aviators') disc.scale.y = 1.15;
      lens.add(disc);
    }
    if (id === 'monocle') {
      // its chain, hanging down the cheek
      const ch = box(0.16, 4.5, 0.16, frame, -r * 0.6, -r - 2, 0); ch.rotation.z = 0.25; lens.add(ch);
    }
    g.add(lens);
    if (id !== 'monocle') {
      // the arm back to the ear
      const arm = box(fish ? 4 : 5.5, 0.3, 0.3, frame, 0, 0, 0);
      if (fish) arm.position.set(p.x - 3.4, p.y + 0.4, p.z + s * 0.9);
      else { arm.position.set(p.x - 2.4, p.y + 0.4, p.z + s * (r + 0.1)); arm.rotation.y = s * 0.12; }
      g.add(arm);
    }
  }
  if (id !== 'monocle' && !fish) {
    // the bridge over the snout
    const [a, b] = P;
    const w = Math.max(0.6, Math.abs(a.z - b.z) - (R[0] + R[1]) * 1.35);
    g.add(box(0.3, 0.35, w, frame, (a.x + b.x) / 2 + 0.55, (a.y + b.y) / 2 + 0.5, (a.z + b.z) / 2));
  }
  return g;
}

// ---------------------------------------------------------------- neckwear
function neckwear(id, m) {
  const g = new THREE.Group();
  const B = m.B, fish = m.appearance.head === 'fish';
  const r = B.r * 0.5 * (fish ? 1.35 : 1) + 0.5;
  g.position.y = 0.1;
  if (id === 'chain') {
    const gold = gm(GOLD, { shiny: 90 });
    const c = ring(r + 0.5, 0.42, gold, 0, 0, 0, 16);
    c.rotation.x = Math.PI / 2;
    const tilt = new THREE.Group(); tilt.rotation.z = -0.45; tilt.add(c);
    // a fat medallion
    const med = cyl(1.3, 1.3, 0.4, gold, r + 0.9, -0.2, 0, 10); med.rotation.z = Math.PI / 2;
    tilt.add(med, box(0.5, 0.9, 0.9, gm(0xe0202a, { shiny: 120 }), r + 1.15, -0.2, 0));
    g.add(tilt);
  } else if (id === 'bandana') {
    const red = gm(0xc8202a);
    const band = cyl(r + 0.3, r + 0.5, 1.4, red, 0, 0, 0, 10);
    const flap = mk(new THREE.ConeGeometry(2.8, 4.2, 3), red, r + 0.2, -1.8, 0);
    flap.rotation.z = Math.PI; flap.scale.set(0.35, 1, 1);
    g.add(band, flap, ball(0.7, red, r + 0.4, 0.2, 0));
  } else if (id === 'bowtie') {
    const m2 = gm(0xc0182a);
    for (const s of [-1, 1]) {
      const w = mk(new THREE.ConeGeometry(1.3, 2.4, 4), m2, r + 0.4, 0, s * 1.15);
      w.rotation.x = -s * Math.PI / 2; w.scale.set(0.5, 1, 1);
      g.add(w);
    }
    g.add(box(0.7, 0.9, 0.8, m2, r + 0.5, 0, 0));
  } else if (id === 'collar') {
    const band = cyl(r + 0.5, r + 0.5, 1.5, gm(0x2a1a14), 0, 0, 0, 12);
    g.add(band);
    const steel = gm(METAL, { shiny: 70 });
    const n = 8;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const sp = cyl(0, 0.45, 1.5, steel, Math.cos(a) * (r + 1.1), 0, Math.sin(a) * (r + 1.1), 4);
      sp.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(Math.cos(a), 0, Math.sin(a)));
      g.add(sp);
    }
  }
  return g;
}

// ---------------------------------------------------------------- back
function backpiece(id, m, out) {
  const B = m.B, top = B.h - m.chestY, g = new THREE.Group();
  const back = -B.r * 0.95;
  if (id === 'backpack') {
    const c = gm(0x5a7a3a), d = gm(0x3a4a26);
    g.add(box(3.2, 7, B.shoulder * 1.3, c, back - 1.4, top * 0.35, 0), box(1.4, 3.2, B.shoulder * 0.9, d, back - 3.2, top * 0.2, 0), box(1, 1.4, B.shoulder * 1.32, d, back - 1.4, top * 0.35 + 3.6, 0));
    for (const s of [-1, 1]) {
      const strap = box(B.r * 1.9, 0.5, 0.9, d, -B.r * 0.05, top - 1.2, s * B.shoulder * 0.55);
      g.add(strap);
    }
  } else if (id === 'jetpack') {
    const steel = gm(METAL, { shiny: 70 });
    for (const s of [-1, 1]) {
      g.add(cyl(1.5, 1.5, 7, steel, back - 1.6, top * 0.35, s * 1.7, 10), mk(new THREE.ConeGeometry(1.5, 1.6, seg(10)), gm(0xd8302a), back - 1.6, top * 0.35 + 4.3, s * 1.7));
      g.add(cyl(1.1, 0.7, 1, gm(DARK), back - 1.6, top * 0.35 - 4, s * 1.7, 8));
      const flame = mk(new THREE.ConeGeometry(0.75, 3.2, seg(7)), gm(0xffa030, { glow: 1.6 }), back - 1.6, top * 0.35 - 6.1, s * 1.7);
      flame.rotation.z = Math.PI;
      g.add(flame);
      (out.flames ||= []).push(flame);
      m.animMeshes.push(flame);
    }
    g.add(box(1, 3, 4.6, steel, back - 0.6, top * 0.35, 0));
  } else if (id === 'cape') {
    // three panels hanging off the shoulders, each on a spring
    const red = gm(0xb0141e), lining = gm(0xf2c230);
    const w = B.shoulder * 2 + 2.4, len = (B.h + 4) / 3;
    let parent = g;
    const root = new THREE.Group();
    root.position.set(back - 0.4, top - 1.2, 0);
    g.add(root);
    parent = root;
    out.cape = [];
    for (let i = 0; i < 3; i++) {
      const p = new THREE.Group();
      if (i) p.position.y = -len;
      const rest = i ? 0.05 : -0.18; // a little away from the back
      p.rotation.z = rest;
      const k = 1 + i * 0.12; // flaring out towards the hem
      p.add(box(0.35, len + 0.3, w * k, red, 0, -len / 2, 0), box(0.12, len + 0.3, w * k * 0.96, lining, 0.2, -len / 2, 0));
      parent.add(p);
      out.cape.push({ g: p, rest, z: { a: 0, v: 0 }, x: { a: 0, v: 0 } });
      parent = p;
    }
  }
  return g;
}

// Build the beast's gear: hd from buildHead ({ topY, earX, ... }). Returns
// what animates (or null)
export function addAccessories(m, a, hd) {
  const acc = a.acc || {};
  if (!acc.head && !acc.eyes && !acc.neck && !acc.back && !acc.armor) return null;
  const out = {};
  if (acc.head && HATS[acc.head]) {
    const [x, y, k] = HAT_AT[a.head] || [-0.5, 11.8, 1];
    const g = new THREE.Group();
    HATS[acc.head](g);
    const wrap = new THREE.Group();
    wrap.position.set(x, Math.min(y, hd.topY + 0.2), 0);
    wrap.rotation.z = 0.12; // pushed back a little
    wrap.scale.setScalar(k);
    wrap.add(g);
    m.head.add(wrap);
  }
  if (acc.eyes) m.head.add(glasses(acc.eyes, m, hd));
  if (acc.neck) m.neck.add(neckwear(acc.neck, m));
  if (acc.back) m.chest.add(backpiece(acc.back, m, out));
  if (acc.armor) armor(acc.armor, m, a);
  return out;
}

// ---------------------------------------------------------------- armour
// Sculpted pieces (tools/beastparts/parts_gear.py: harness, mech, servo)
// on the limbs' joints, sized to the beast's limbs and trunk like the body
// parts are (m.authored: render/models.js). Nothing without the parts.
const ARMOR_COL = { frame: 0x4a4f57, piston: 0xb8bec6, joint: 0x25282e, strap: 0x4a3222, buckle: 0xc8a040, light: 0xff7a2a };
const REF_LEG_W = { normal: 5.5, stubby: 6, long: 4.8, hooves: 5, talons: 4.8 };
const REF_TRUNK = { slim: [6, 7, 20], normal: [7, 8, 20], bulky: [9.5, 9, 21], round: [8, 8, 19] };
function armor(id, m, a) {
  if (!m.authored) return;
  const mat = (r) => (r === 'plate' ? a.fur : ARMOR_COL[r] ?? a.accent);
  const put = (name, parent, scale, y = 0) => {
    for (const piece of m.authored(name, mat, { scale }) || []) { piece.position.y = y; parent.add(piece); }
  };
  const B = m.B, [r0, rb0, h0] = REF_TRUNK[a.body] || REF_TRUNK.normal;
  const ka = (B.r / 7) ** 0.6; // (the arms are as thick as the trunk is wide)
  const lw = m.L.w / (REF_LEG_W[a.legs] || 5.5);
  for (const arm of m.arms) {
    const S = arm.side < 0 ? 'L' : 'R';
    put(`gear.${id}.bracer.${S}`, arm.elbow, [ka, m.armF / 9.6, ka]);
    put(`gear.${id}.elbow.${S}`, arm.elbow, [ka, m.armF / 9.6, ka]);
    put(`gear.${id}.upper.${S}`, arm.sh, [ka, m.armU / 10, ka]);
  }
  for (const leg of m.legs) {
    const S = leg.side < 0 ? 'L' : 'R';
    put(`gear.${id}.knee.${S}`, leg.knee, [lw, 1, lw]);
    put(`gear.${id}.shin.${S}`, leg.knee, [lw, m.L.shin / 10, lw]);
    put(`gear.${id}.ankle.${S}`, leg.ankle, [lw, 1, lw]);
  }
  put(`gear.${id}.belt`, m.spine, [B.rb / 8, 1, B.rb / 8]);
  put(`gear.${id}.belt.${a.body}`, m.spine, [B.rb / rb0, B.h / h0, B.rb / rb0]);
  put(`gear.${id}.chest.${a.body}`, m.chest, [B.r / r0, B.h / h0, B.r / r0]);
}

function spring(st, target, k, c, dt) {
  st.v += ((target - st.a) * k - st.v * c) * dt;
  st.a += st.v * dt;
}

// every frame: the cape streams and swings, the jet flames flicker.
// p: { fs, vz, run, air, T, dVb, yawRate, side } from the model's update
export function updateAccessories(m, dt, p) {
  const out = m.gear;
  if (out.cape) {
    // streams back with speed, lifts in a fall, swings with turns and strafes
    const flow = Math.min(1.4, Math.max(-0.3, p.fs / 320)) * 0.85 + p.run * 0.15 + (p.air ? Math.min(0.9, Math.max(-0.3, -p.vz / 500)) : 0);
    const n = out.cape.length;
    for (let i = 0; i < n; i++) {
      const c = out.cape[i];
      const sub = Math.min(dt, 0.033), steps = Math.ceil(dt / sub);
      c.z.v += p.dVb * 0.004 * (1 + i * 0.6);
      c.x.v -= p.yawRate * dt * 0.8 * (1 + i * 0.4);
      for (let s = 0; s < steps; s++) {
        spring(c.z, -(i ? flow * 0.35 : flow) + Math.sin(p.T * 2.3 + i) * 0.03 * (1 + p.run * 3), 60 - i * 12, 7, dt / steps);
        spring(c.x, p.side * 0.35 * (i ? 0.3 : 1), 50 - i * 10, 6, dt / steps);
      }
      c.z.a = Math.max(-1.6, Math.min(0.5, c.z.a));
      c.g.rotation.z = c.rest + c.z.a;
      c.g.rotation.x = c.x.a;
    }
  }
  if (out.flames) {
    for (const f of out.flames) {
      const k = (p.air ? 1.3 : 0.55) * (0.8 + Math.random() * 0.4);
      f.scale.set(k, k * (0.8 + Math.random() * 0.5), k);
    }
  }
}
