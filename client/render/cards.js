// Cards: small low-poly shapes on a beast's bones for what shells can't do
// at the silhouette. Tufts of fur (manes, cheek ruffs, a bear's shoulder
// hump, elbow tufts, bristles, tail tips), feathers (wing-arm flight
// feathers, tail fans, crests, ear tufts, feathered trousers) and fins
// (a fish's dorsal, head, pectoral and tail fins).
//
// Each card is an opaque double-sided mesh (no blending, so nothing to
// sort) on its own pivot under the bone it grows from, coloured from the
// beast's fur / belly / accent by vertex colours. The model's buildSkin()
// merges every card into one skinned mesh (one draw call per beast, each
// card its own bone), essential cards (feathers, fins: they make the
// species) first, so a draw range can drop the decorative tufts at a
// distance or at low fur detail. Pivots sway on shared springs per group
// (mane, crest, wings, fins, tail...), kicked by the body's jolts, turns
// and a breeze. Ragdolls, gibs and powerup shells get them for free: the
// hidden card meshes sit in the hierarchy like every other body part.
import * as THREE from 'three';
import { LIGHT_COMMON, lightExtras } from './coats.js';

const TUFT = 0, FEATHER = 1, FIN = 2;

// ---------------------------------------------------------------- material
function cardMaterial() {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aCard; varying float vCardK; varying vec2 vCardUv;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCardK = aCard; vCardUv = uv;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
varying float vCardK; varying vec2 vCardUv;
${LIGHT_COMMON}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
float kFin = step(1.5, vCardK), kFe = step(0.5, vCardK) - kFin, kTu = 1.0 - kFe - kFin;
float cardT = vCardUv.y;
diffuseColor.rgb *= mix(0.5 * kTu + 0.8 * kFe + 0.9 * kFin, 1.0, smoothstep(0.0, 0.75, cardT)); // darker at the roots`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
// the strand / vane direction (increasing v) from screen-space derivatives
vec3 cdp1 = dFdx(-vViewPosition), cdp2 = dFdy(-vViewPosition);
vec2 cduv1 = dFdx(vCardUv), cduv2 = dFdy(vCardUv);
vec3 cardB = cross(cdp2, geometryNormal) * cduv1.y + cross(geometryNormal, cdp1) * cduv2.y;
vec3 cardTan = dot(cardB, cardB) > 1e-12 ? normalize(cardB) : geometryNormal;
${lightExtras({ T: 'cardTan', wrap: '(0.7 * kTu + 0.5 * kFe + 0.5 * kFin)', sheen: '(0.12 * kTu * cardT + 0.08 * kFe + 0.4 * kFin)', sheenPow: '(36.0 + 30.0 * kFin)', trans: '(0.06 * kTu + 0.15 * kFe + 0.7 * kFin)', rim: '(0.22 - 0.1 * kFin)', sheenCol: 'mix(vec3(1.0), diffuseColor.rgb, 0.5)' })}`);
  };
  m.customProgramCacheKey = () => 'beast-cards';
  return m;
}

// ---------------------------------------------------------------- shapes
// All shapes are built in a card frame: the root at the origin, the card
// running along +Y, its width across X, its face towards +Z (curl bends it
// towards +Z). uv: u across, v root (0) to tip (1). aCard: the kind.
const _c = new THREE.Color(), _c2 = new THREE.Color();

function build(rows, kind) {
  // rows: [{ pts: [[x,y,z], ...], cols: [Color, ...], v }], quads between rows
  const pos = [], col = [], uv = [], idx = [];
  const n = rows[0].pts.length;
  for (const r of rows) {
    r.pts.forEach((p, i) => { pos.push(...p); col.push(r.cols[i].r, r.cols[i].g, r.cols[i].b); uv.push(i / (n - 1), r.v); });
  }
  for (let j = 0; j < rows.length - 1; j++) {
    for (let i = 0; i < n - 1; i++) {
      const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
      idx.push(a, b, d, a, d, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  const out = g.toNonIndexed();
  out.setAttribute('aCard', new THREE.Float32BufferAttribute(new Float32Array(out.attributes.position.count).fill(kind), 1));
  return out;
}

// the spine of a card: bends by `curl` radians over its length towards +Z
function spine(t, len, curl, sway = 0) {
  // integrate the bent centre line (a circular arc)
  const a = curl * t;
  if (Math.abs(curl) < 1e-3) return [[sway * t * t, len * t, 0], [0, Math.cos(a), Math.sin(a)]];
  const R = len / curl;
  return [[sway * t * t, R * Math.sin(a), R * (1 - Math.cos(a))], [0, Math.cos(a), Math.sin(a)]];
}

// A tuft / lock: a tapering blade with a raised ridge (a shallow V in
// section, so it shades like a lock of hair). curl 0.5..3 for a curled lock.
function blade({ len = 5, w = 3, curl = 0.5, rows = 4, ridge = 0.3, c0, c1, taper = 0.8, kind = TUFT, sway = 0 }) {
  const R = [];
  for (let r = 0; r <= rows; r++) {
    const t = r / rows;
    const [p, d] = spine(t, len, curl, sway);
    const nz = [0, -d[2], d[1]]; // the card's normal at this row
    const hw = Math.max(0.04, (w / 2) * Math.pow(1 - t, taper));
    const lift = ridge * hw;
    R.push({
      v: t,
      pts: [[p[0] - hw, p[1], p[2]], [p[0], p[1] + nz[1] * lift, p[2] + nz[2] * lift], [p[0] + hw, p[1], p[2]]],
      cols: [0, 1, 2].map(() => _c.copy(c0).lerp(c1, t).clone()),
    });
  }
  return build(R, kind);
}

// two blades crossed: reads as a tuft from every side (bristles, wedges)
function wedge(o) {
  const a = blade(o), b = blade(o);
  b.rotateY(Math.PI / 2);
  return merge([a, b]);
}

// A feather: a quill, a vane widest a third of the way out, rounded tip,
// the rachis raised along the middle; optional dark bars across it and an
// asymmetric vane (flight feathers: the leading side narrow).
function feather({ len = 8, w = 2.6, curl = 0.15, c0, c1, tip = null, bars = 0, lead = 1, rows = 6 }) {
  const R = [];
  for (let r = 0; r <= rows; r++) {
    const t = r / rows;
    const [p, d] = spine(t, len, curl);
    const nz = [0, -d[2], d[1]];
    const body = t < 0.1 ? 0.15 + t * 3 : Math.sin(Math.min(1, (t - 0.02) / 0.4) * Math.PI / 2);
    const end = t > 0.72 ? Math.sqrt(Math.max(0, 1 - ((t - 0.72) / 0.28) ** 2)) : 1;
    const hw = Math.max(0.05, (w / 2) * body * end);
    const lift = 0.18 * hw;
    _c.copy(c0).lerp(c1, t);
    if (bars && Math.floor(t * bars * 2) % 2 === 1 && t > 0.2) _c.multiplyScalar(0.62);
    if (tip && t > 0.78) _c.copy(tip);
    const col = _c.clone(), shaft = _c2.copy(col).multiplyScalar(0.8).clone();
    R.push({
      v: t,
      pts: [[p[0] - hw * lead, p[1] - hw * 0.25, p[2]], [p[0], p[1] + nz[1] * lift, p[2] + nz[2] * lift], [p[0] + hw, p[1] - hw * 0.25, p[2]]],
      cols: [col, shaft, col],
    });
  }
  return build(R, FEATHER);
}

// A fin: a membrane on rays, fanning out (spread > 0) or narrowing to a
// point (< 0) towards the tip, swept by `skew`, with a scalloped edge;
// the rays are darker lines through a paler membrane.
function fin({ len = 6, w = 4, spread = 0.6, skew = 0, c0, c1, rays = 5, rows = 4 }) {
  const cols = rays * 2;
  const R = [];
  for (let r = 0; r <= rows; r++) {
    const t = r / rows;
    const half = Math.max(0.05, (w / 2) * (1 + spread * t));
    const pts = [], cc = [];
    for (let i = 0; i <= cols; i++) {
      const u = i / cols;
      const x = (u - 0.5) * 2 * half + skew * len * t;
      const scallop = r === rows ? (i % 2 ? 0.12 : 0) * len : 0;
      const bow = Math.sin(u * Math.PI) * 0.25 * t; // the membrane cups a little
      pts.push([x, len * t * (1 - (spread < 0 ? 0 : 0.18 * Math.abs(u - 0.5))) - scallop, bow]);
      _c.copy(c0).lerp(c1, t);
      if (i % 2 === 0) _c.multiplyScalar(0.72); // a ray
      cc.push(_c.clone());
    }
    R.push({ v: t, pts, cols: cc });
  }
  return build(R, FIN);
}

function merge(list) {
  const pos = [], nor = [], col = [], uv = [], k = [];
  for (const g of list) {
    pos.push(...g.attributes.position.array); nor.push(...g.attributes.normal.array); col.push(...g.attributes.color.array);
    uv.push(...g.attributes.uv.array); k.push(...g.attributes.aCard.array);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('aCard', new THREE.Float32BufferAttribute(k, 1));
  return g;
}

// ---------------------------------------------------------------- placing
const _x = new THREE.Vector3(), _y = new THREE.Vector3(), _z = new THREE.Vector3(), _m = new THREE.Matrix4();
const _q = new THREE.Quaternion(), _e = new THREE.Euler();

// how each group of cards sways: stiffness, how much the body's jolts kick
// it, how much it waves in the breeze
const GROUPS = {
  mane: { k: 90, kick: 1, wind: 0.05 }, cheek: { k: 110, kick: 0.7, wind: 0.04 }, hump: { k: 140, kick: 0.5, wind: 0.02 },
  ridge: { k: 160, kick: 0.5, wind: 0.02 }, elbow: { k: 120, kick: 0.8, wind: 0.05 }, tailtip: { k: 60, kick: 1.3, wind: 0.08 },
  wing: { k: 70, kick: 0.9, wind: 0.04 }, crest: { k: 55, kick: 1.4, wind: 0.07 }, fan: { k: 60, kick: 1, wind: 0.05 },
  fin: { k: 45, kick: 1.2, wind: 0.12 }, trousers: { k: 110, kick: 0.7, wind: 0.04 },
};

export class CardSet {
  constructor() {
    this.mat = cardMaterial();
    this.cards = [];
    this.groups = new Map();
  }

  // a card on `parent` at `pos`, running along `dir`, its face towards `face`
  add(parent, pos, dir, face, geo, { group = 'mane', ess = false, w = 1, scale = 1 } = {}) {
    const piv = new THREE.Group();
    piv.position.set(...pos);
    _y.set(...dir).normalize();
    _z.set(...face);
    _z.addScaledVector(_y, -_y.dot(_z));
    if (_z.lengthSq() < 1e-8) _z.set(0, 0, 1).addScaledVector(_y, -_y.z);
    _z.normalize();
    _x.crossVectors(_y, _z);
    _m.makeBasis(_x, _y, _z);
    piv.quaternion.setFromRotationMatrix(_m);
    piv.scale.setScalar(scale);
    parent.add(piv);
    const mesh = new THREE.Mesh(geo, this.mat);
    mesh.castShadow = true;
    mesh.userData.card = ess ? 1 : 2;
    piv.add(mesh);
    if (!this.groups.has(group)) this.groups.set(group, { ...GROUPS[group], x: { a: 0, v: 0 }, z: { a: 0, v: 0 } });
    this.cards.push({ piv, mesh, base: piv.quaternion.clone(), g: this.groups.get(group), w, ph: Math.random() * 6.28 });
    return piv;
  }

  get meshes() { return this.cards.map((c) => c.mesh); }

  // m: { dVb, dFs, yawRate, run, T } from the model's update; spring(st, target, k, c, dt)
  update(dt, m, spring) {
    for (const g of this.groups.values()) {
      g.x.v += (m.dVb * 0.006 + m.dFs * 0.004) * g.kick;
      g.z.v -= m.yawRate * dt * 0.5 * g.kick;
      spring(g.x, (m.air ? 0.12 : 0) * g.kick - m.run * 0.08 * g.kick, g.k, 7, dt);
      spring(g.z, 0, g.k, 7, dt);
    }
    const T = m.T;
    for (const c of this.cards) {
      const g = c.g;
      const wind = Math.sin(T * 2.1 + c.ph) * g.wind * (1 + m.run);
      _e.set((g.x.a + wind) * c.w, 0, g.z.a * c.w * 0.7);
      c.piv.quaternion.copy(c.base).multiply(_q.setFromEuler(_e));
    }
  }
}

// ---------------------------------------------------------------- species
const col = (hex) => new THREE.Color(hex);
const V = (x, y, z) => [x, y, z];

// What cards a beast grows, from its species and parts. m: the model
// (bones and measures), a: appearance, k: { ears, tail } size factors,
// hd: head measures from buildHead ({ topY, earX, earZ }).
export function speciesCards(m, a, cards, hd) {
  const fur = col(a.fur);
  const K = m.sculpt || {}; // the sculpt (shared/sculpt.js): mane, fins, ear length
  const head = a.head;
  // what the parts below read
  const b = {
    m, a, cards, hd, head, fur, belly: col(a.belly), acc: col(a.accent),
    dark: fur.clone().multiplyScalar(0.7),
    S: a.shape, B: m.B, top: m.B.h - m.chestY,
    maneK: 1 + 0.55 * (K.mane || 0), finK: 1 + 0.5 * (K.fins || 0),
    furry: ['fox', 'wolf', 'bear', 'panda', 'rabbit', 'cat', 'boar'].includes(head),
    // (the sculpted parts have their hump and tail tips modelled: no blades)
    sculpted: !!m.sculpted,
    feathered: head === 'owl' || head === 'hawk',
  };
  if (head === 'wolf' || head === 'fox' || head === 'rabbit') maneCards(b);
  if (['wolf', 'fox', 'cat', 'rabbit', 'panda'].includes(head)) cheekRuffs(b);
  if ((head === 'bear' || head === 'panda') && !b.sculpted) shoulderHump(b);
  if (head === 'wolf' || head === 'bear' || head === 'boar') elbowTufts(b);
  if (head === 'boar') backBristles(b);
  if (b.feathered) wingFeathers(b);
  if (head === 'fish') fishFins(b);
  earCards(b);
  if (m.tailSegs.length) tailCards(b);
  if (a.legs === 'talons') trousers(b);
}

// ---- manes and neck ruffs (wolf, fox; a bib for the rabbit)
function maneCards({ m, cards, head, fur, belly, B, top, maneK }) {
  const n = head === 'wolf' ? 13 : head === 'fox' ? 10 : 5;
  const len = head === 'wolf' ? 7.5 : head === 'fox' ? 6 : 4;
  const bib = head === 'rabbit';
  for (let i = 0; i < n; i++) {
    // round the sides and back of the neck (a rabbit: a bib in front)
    const u = i / (n - 1);
    const ang = bib ? -0.9 + 1.8 * u : (u < 0.5 ? -1 : 1) * (1.15 + (1 - Math.abs(u - 0.5) * 2) * (Math.PI - 1.15));
    const cx = Math.cos(ang), cz = Math.sin(ang);
    const front = bib;
    const c = front ? belly.clone().lerp(fur, 0.25) : fur;
    const g = blade({ len: len * maneK * (front ? 0.8 : 1) * (0.85 + 0.3 * ((i * 7) % 3) / 2), w: 4.4, curl: 1.1, c0: c, c1: c, taper: 0.55, ridge: 0.45 });
    cards.add(m.chest, V(cx * B.r * 0.78, top - 1.2 - (front ? 1.4 : 0), cz * B.r * 0.98), V(cx * 0.45 - 0.35, -0.8, cz * 0.5), V(cx, 0.5, cz), g, { group: 'mane' });
  }
}

// ---- cheek ruffs (wolf, fox, cat, rabbit, panda): swept back along the jaw
function cheekRuffs({ m, cards, head, fur, belly }) {
  const n = head === 'cat' || head === 'panda' ? 2 : 3;
  for (const s of [-1, 1]) {
    for (let k = 0; k < n; k++) {
      const c = head === 'fox' || head === 'rabbit' ? belly : k ? belly.clone().lerp(fur, 0.5) : fur;
      const g = blade({ len: (head === 'cat' ? 3.4 : 4.4) - k * 0.5, w: 3.4, curl: 0.9, c0: c, c1: c, taper: 0.7, ridge: 0.4 });
      cards.add(m.head, V(1.8 - k * 0.9, 2.8 + k * 1.3, s * 4.4), V(-0.85, -0.35 + k * 0.2, s * 0.35), V(0.1, 0.1, s), g, { group: 'cheek' });
    }
  }
}

// ---- a bear's shoulder hump
function shoulderHump({ m, cards, head, fur, acc, B, top }) {
  const c = head === 'panda' ? acc : fur;
  for (let i = 0; i < 5; i++) {
    const z = (i - 2) * 2.2;
    const g = blade({ len: 4.2, w: 3.6, curl: 1.1, c0: c, c1: c, taper: 0.6, ridge: 0.4 });
    cards.add(m.chest, V(-B.r * 0.72, top - 2.6 - Math.abs(z) * 0.2, z * B.r / 8), V(-0.75, 0.55, z * 0.08), V(-0.6, 0.7, 0), g, { group: 'hump' });
  }
}

// ---- elbow tufts
function elbowTufts({ m, cards, fur }) {
  for (const arm of m.arms) {
    const g = blade({ len: 3.2, w: 2.6, curl: 0.8, c0: fur, c1: fur, taper: 0.6 });
    cards.add(arm.elbow, V(1.1, -0.5, 0), V(1, -0.55, 0), V(0, 0, arm.side), g, { group: 'elbow' });
  }
}

// ---- bristles down the back (boar)
function backBristles({ m, cards, acc, dark, B, top }) {
  for (let i = 0; i < 4; i++) cards.add(m.spine, V(-B.rb * 0.86, 1 + i * (m.chestY / 4), 0), V(-0.4, 0.9, 0), V(0, 0, 1), wedge({ len: 3.4, w: 1.6, curl: -0.3, c0: acc, c1: dark }), { group: 'ridge' });
  for (let i = 0; i < 4; i++) cards.add(m.chest, V(-B.r * 0.86, 0.5 + i * ((top - 2) / 4), 0), V(-0.4, 0.9, 0), V(0, 0, 1), wedge({ len: 3.8, w: 1.7, curl: -0.3, c0: acc, c1: dark }), { group: 'ridge' });
}

// ---- wing-arms: flight feathers along the forearm, secondaries and
// coverts on the upper arm, trailing back from the arm (folded at the side)
function wingFeathers({ m, cards, head, fur, acc, S }) {
  const hawk = head === 'hawk';
  const fu = m.armU, ff = m.armF;
  for (const arm of m.arms) {
    const s = arm.side;
    const np = hawk ? 6 : 4;
    for (let i = 0; i < np; i++) {
      const t = i / (np - 1);
      const L = (hawk ? 9 + t * 6 : 6 + t * 3) * (0.8 + 0.2 * S.arms);
      cards.add(arm.elbow, V(0.6, -1 - t * (ff - 1.5), s * (0.3 - t * 0.25)), V(1, -0.3 - t * 0.35, s * 0.05), V(0, 0, s),
        feather({ len: L, w: hawk ? 3 : 2.6, c0: fur, c1: fur, tip: acc, bars: hawk ? 3 : 2, lead: 0.55 }), { group: 'wing', ess: true, w: 0.6 + t * 0.5 });
    }
    const ns = hawk ? 4 : 3;
    for (let i = 0; i < ns; i++) {
      const t = i / (ns - 1);
      cards.add(arm.sh, V(1.2, -2 - t * (fu - 3), s * 0.4), V(1, -0.55, 0), V(0, 0, s),
        feather({ len: hawk ? 8 + t * 2 : 6, w: 2.8, c0: fur, c1: fur, tip: hawk ? acc : null, bars: hawk ? 2 : 0, lead: 0.7 }), { group: 'wing', ess: true, w: 0.5 });
    }
    // coverts over the shoulder
    for (let i = 0; i < 3; i++) {
      cards.add(arm.sh, V(0.5 - i * 0.6, 0.6 - i * 2.2, s * 1.6), V(0.6, -1, s * 0.3), V(0, 0.2, s),
        feather({ len: 4.2, w: 3, curl: 0.3, c0: fur, c1: fur }), { group: 'wing', w: 0.3 });
    }
  }
}

// ---- fish: dorsal fins down the back, pectoral fins on the forearms
function fishFins({ m, cards, acc, B, top, finK }) {
  const f0 = acc, f1 = acc.clone().lerp(new THREE.Color(0xffffff), 0.35);
  cards.add(m.chest, V(-B.r * 0.84, top * 0.25, 0), V(-0.45, 1, 0), V(0, 0, 1), fin({ len: 6.5, w: top * 0.8, spread: -0.75, skew: -0.4, c0: f0, c1: f1, rays: 6 }), { group: 'fin', ess: true, w: 0.5, scale: finK });
  cards.add(m.spine, V(-B.rb * 0.86, m.chestY * 0.35, 0), V(-0.6, 0.8, 0), V(0, 0, 1), fin({ len: 3.5, w: 4, spread: -0.6, skew: -0.3, c0: f0, c1: f1, rays: 4 }), { group: 'fin', ess: true, w: 0.6, scale: finK });
  for (const arm of m.arms) {
    cards.add(arm.elbow, V(0.8, -m.armF * 0.35, arm.side * 0.9), V(1, -0.35, arm.side * 0.25), V(0, 0, arm.side), fin({ len: 5, w: 2.6, spread: 0.7, c0: f0, c1: f1, rays: 4 }), { group: 'fin', ess: true, scale: finK });
  }
}

// ---- ears: owl ear tufts, fish head fins, a raptor's crest
function earCards({ m, a, cards, hd, fur, acc, S, finK }) {
  const earK = S.ears * (hd.earLen || 1) * (a.ears === 'fins' ? finK : 1);
  if (a.ears === 'tufts') earTufts(m, cards, hd, fur, acc, earK);
  else if (a.ears === 'fins') headFins(m, cards, hd, acc, earK);
  else if (a.ears === 'crest') crest(m, cards, hd, fur, acc, earK);
}

function earTufts(m, cards, hd, fur, acc, earK) {
  for (const s of [-1, 1]) {
    for (let k = 0; k < 3; k++) {
      cards.add(m.head, V(hd.earX + 0.5 - k * 0.4, hd.topY - 1.2, s * hd.earZ * 0.95), V(-0.25 + k * 0.12, 1, s * (0.3 + k * 0.18)), V(1, 0, s * 0.3),
        feather({ len: 5.5 - k * 0.6, w: 2, curl: -0.25, c0: fur, c1: acc, lead: 0.8 }), { group: 'crest', ess: true, scale: earK });
    }
  }
}

function headFins(m, cards, hd, acc, earK) {
  const f0 = acc, f1 = acc.clone().lerp(new THREE.Color(0xffffff), 0.35);
  for (const s of [-1, 1]) {
    cards.add(m.head, V(hd.earX, hd.topY * 0.5, s * (hd.earZ + 1.2)), V(-0.8, 0.3, s * 0.55), V(0.25, 0.1, s), fin({ len: 5.5, w: 3.2, spread: 0.8, c0: f0, c1: f1, rays: 4 }), { group: 'fin', ess: true, scale: earK });
  }
  cards.add(m.head, V(hd.earX + 1, hd.topY - 0.8, 0), V(-0.5, 1, 0), V(0, 0, 1), fin({ len: 4, w: 6, spread: -0.6, skew: -0.5, c0: f0, c1: f1, rays: 5 }), { group: 'fin', ess: true, scale: earK });
}

function crest(m, cards, hd, fur, acc, earK) {
  for (let k = 0; k < 5; k++) {
    const z = (k - 2) * 0.55;
    cards.add(m.head, V(hd.earX - 0.8 - Math.abs(k - 2) * 0.5, hd.topY - 0.6 - Math.abs(k - 2) * 0.4, z), V(-0.9, 0.5 + (2 - Math.abs(k - 2)) * 0.12, z * 0.25), V(0, 0.15, 1),
      feather({ len: 6 + (2 - Math.abs(k - 2)) * 1.2, w: 2.2, curl: 0.35, c0: fur, c1: fur, tip: acc, lead: 0.8 }), { group: 'crest', ess: true, scale: earK, w: 0.8 + Math.abs(k - 2) * 0.2 });
  }
}

// ---- tails: a feather fan, a fish's forked tail fin, tufted tips
function tailCards(b) {
  const { a, belly, acc } = b;
  const tufted = (b.furry || b.feathered) && !b.sculpted;
  if (a.tail === 'feathers') featherFan(b);
  else if (a.tail === 'fishtail') tailFin(b);
  else if (a.tail === 'bushy' && tufted) tailTufts(b, 4, 1.2, 0.5, 0.35, { len: 4.8, w: 3.8, curl: 1.2, c0: belly, c1: belly, taper: 0.55, ridge: 0.45 });
  else if (a.tail === 'long' && tufted) tailTufts(b, 3, 0, 0.85, 0.4, { len: 3.2, w: 2, curl: 0.4, c0: acc, c1: acc });
}

function featherFan({ m, cards, fur, acc, feathered }) {
  const segs = m.tailSegs, last = segs[segs.length - 1];
  const n = 7;
  for (let i = 0; i < n; i++) {
    const ang = -0.62 + (1.24 * i) / (n - 1);
    const mid = 1 - Math.abs(ang) / 0.62;
    cards.add(segs[0].g, V(0, 0, ang * 0.8), V(0, -Math.cos(ang), Math.sin(ang)), V(1, 0, 0),
      feather({ len: last.len * (0.85 + 0.15 * mid), w: 3.3, curl: -0.12, c0: fur, c1: fur, tip: acc, bars: feathered ? 3 : 0 }), { group: 'fan', ess: true, w: 0.4 + (1 - mid) * 0.4 });
  }
}

function tailFin({ m, cards, acc, S, finK }) {
  const last = m.tailSegs[m.tailSegs.length - 1];
  const f0 = acc, f1 = acc.clone().lerp(new THREE.Color(0xffffff), 0.3);
  for (const s of [-1, 1]) {
    cards.add(last.g, V(0, -last.len * 0.8, 0), V(s * 0.62, -0.78, 0), V(0, 0, 1), fin({ len: 6.5 * Math.sqrt(S.tail), w: 3.4, spread: 0.7, skew: s * 0.15, c0: f0, c1: f1, rays: 5 }), { group: 'fin', ess: true, scale: finK });
  }
}

// n blades round the tail's tip: `r` out from its axis, `at` of the way
// down its last segment, splayed out by `splay`
function tailTufts({ m, cards }, n, r, at, splay, look) {
  const last = m.tailSegs[m.tailSegs.length - 1];
  for (let i = 0; i < n; i++) {
    const ang = (i / n) * Math.PI * 2;
    cards.add(last.g, V(r ? Math.cos(ang) * r : 0, -last.len * at, r ? Math.sin(ang) * r : 0), V(Math.cos(ang) * splay, -1, Math.sin(ang) * splay), V(Math.cos(ang), 0, Math.sin(ang)),
      blade(look), { group: 'tailtip' });
  }
}

// ---- feathered trousers over a raptor's thighs
function trousers({ m, cards, fur }) {
  for (const leg of m.legs) {
    for (let i = 0; i < 5; i++) {
      const ang = -Math.PI * 0.9 + (i / 4) * Math.PI * 1.8;
      const cx = Math.cos(ang), cz = Math.sin(ang);
      cards.add(leg.hip, V(cx * m.L.w * 0.42, -m.L.thigh * 0.5, cz * m.L.w * 0.42), V(cx * 0.18, -1, cz * 0.18), V(cx, 0, cz),
        feather({ len: m.L.thigh * 0.45 + 1.2, w: 3, curl: -0.3, c0: fur, c1: fur }), { group: 'trousers', ess: true, w: 0.5 });
    }
  }
}
