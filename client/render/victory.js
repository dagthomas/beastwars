// End-of-match victory stage, shown through the intermission: the winners
// (the winning team, or the match winner) stand together on a lit podium,
// the leader hoisting a golden trophy and the rest cheering. Around them the
// losers get the cartoon treatment: some cheer the winner (bouncing, fists
// up, clapping), last place waddles round in circles with their rocket
// launcher stuck in their bum, smoke curling out of it, and the rest lie
// curled up on the floor sobbing fountains of tears into puddles. Too few
// players? A few fans turn up to cheer. Gags at random: the champion may hold
// the trophy in one paw and flip everyone the bird with the other, a fan may
// teabag a sobbing loser, others dab or point and laugh at the launcher.
// Confetti rains down; the camera starts on the trophy, pulls out into a
// slow orbit and cuts in on the gags.
import * as THREE from 'three';
import { AnimalModel, makeWeapon } from './models.js';
import { sharedGeometry } from './weapons.js';
import { Effects } from './effects.js';
import { CollisionWorld, boxBrush } from '/shared/collision.js';
import { PRESETS } from '/shared/appearance.js';
import { settings } from '../settings.js';
import { PERF } from '../perf.js';
import { WEAPON_ICONS } from '../ui/icons.js';
import { WEAPONS } from '/shared/game.js';

// The awards line-up at the end: everyone side by side off the side of the
// stage, over each beast its name and the weapons it had the best accuracy
// with (client/accuracy.js), each with its percentage.
const LINEUP_X = -640, LINEUP_GAP = 36, LINEUP_AT = 8.3;
function lineupLabel(name, awards) {
  const cw = 132, n = awards.length;
  const c = document.createElement('canvas');
  c.width = Math.max(320, n * cw + 24); c.height = n ? 230 : 70;
  const g = c.getContext('2d');
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const draw = (imgs) => {
    g.clearRect(0, 0, c.width, c.height);
    g.textAlign = 'center';
    g.shadowColor = 'rgba(0,0,0,0.9)'; g.shadowBlur = 8;
    awards.forEach((a, i) => {
      const x = c.width / 2 + (i - (n - 1) / 2) * cw;
      const hex = '#' + WEAPONS[a.w].color.toString(16).padStart(6, '0');
      g.fillStyle = 'rgba(10,8,7,0.78)';
      g.beginPath(); g.roundRect(x - 60, 6, 120, 150, 14); g.fill();
      g.strokeStyle = hex; g.lineWidth = 5; g.stroke();
      if (imgs[i]) g.drawImage(imgs[i], x - 50, 22, 100, 38);
      g.fillStyle = '#fff'; g.font = '700 52px "Chakra Petch", system-ui, sans-serif';
      g.fillText(`${a.pct}%`, x, 118);
      g.fillStyle = hex; g.font = '700 20px "Chakra Petch", system-ui, sans-serif';
      g.fillText('ACCURACY', x, 145);
    });
    // the name: the map title's font, outlined, on a see-through black box
    if (name) {
      g.shadowBlur = 0;
      g.font = '400 36px "Russo One", "Chakra Petch", system-ui, sans-serif';
      const w = Math.min(c.width - 8, g.measureText(name).width + 34), y = c.height - 16;
      g.fillStyle = 'rgba(0,0,0,0.55)';
      g.beginPath(); g.roundRect((c.width - w) / 2, y - 38, w, 50, 10); g.fill();
      g.lineJoin = 'round'; g.lineWidth = 7; g.strokeStyle = 'rgba(0,0,0,0.95)';
      g.strokeText(name, c.width / 2, y, c.width - 24);
      g.fillStyle = '#fff';
      g.fillText(name, c.width / 2, y, c.width - 24);
    }
    tex.needsUpdate = true;
  };
  const imgs = [];
  let left = n;
  awards.forEach((a, i) => {
    const hex = '#' + WEAPONS[a.w].color.toString(16).padStart(6, '0');
    const img = new Image();
    img.onload = () => { imgs[i] = img; if (--left === 0) draw(imgs); };
    img.src = 'data:image/svg+xml,' + encodeURIComponent(WEAPON_ICONS[a.w].replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="38" ').replaceAll('currentColor', hex));
  });
  draw(imgs);
  // (again once the font is in: a canvas draws with what's loaded)
  document.fonts?.load('400 36px "Russo One"').then(() => draw(imgs)).catch(() => {});
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, fog: false }));
  const h = 30 * c.height / 230;
  s.scale.set(h * c.width / c.height, h, 1);
  return s;
}

const PODIUM_H = 14;
const STAND = 24; // a beast's origin over the floor it stands on
const TEAR_G = 320;

const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _u = new THREE.Vector3(), _s = new THREE.Vector3();
const _eye = new THREE.Vector3(), _fwd = new THREE.Vector3(), _out = new THREE.Vector3(), _vel = new THREE.Vector3();
const _q = new THREE.Quaternion(), _m = new THREE.Matrix4();
const Z_UP = new THREE.Vector3(0, 0, 1);

// A golden cup: lathe body, two handles, a stem, a stepped base and a star.
export function makeTrophy() {
  const gold = new THREE.MeshPhongMaterial({ color: 0xffc83a, emissive: 0x4a2a00, shininess: 120, specular: 0xfff0b0 });
  const dark = new THREE.MeshPhongMaterial({ color: 0x2a1c10, shininess: 40 });
  const g = new THREE.Group();
  const prof = [[0, 0], [1.2, 0], [1.4, 0.5], [0.8, 1.4], [0.7, 3.4], [1.3, 4.2], [3.6, 5.6], [4.6, 8.2], [5.2, 11.2], [5.0, 11.6], [4.3, 11.4], [3.4, 8.4]];
  const cup = new THREE.Mesh(new THREE.LatheGeometry(prof.map(([r, y]) => new THREE.Vector2(r, y)), 24), gold);
  cup.rotation.x = Math.PI / 2; // lathe's Y up -> world Z up
  g.add(cup);
  for (const s of [-1, 1]) {
    const h = new THREE.Mesh(new THREE.TorusGeometry(2.3, 0.45, 8, 16, Math.PI * 1.2), gold);
    h.position.set(0, s * 5.2, 8);
    h.rotation.set(Math.PI / 2, 0, s > 0 ? -Math.PI * 0.6 : Math.PI * 0.4);
    g.add(h);
  }
  const base = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 3.2, 1.6, 16), dark);
  base.rotation.x = Math.PI / 2; base.position.z = -0.8;
  g.add(base);
  const star = new THREE.Mesh(new THREE.OctahedronGeometry(1.4, 0), new THREE.MeshBasicMaterial({ color: 0xfff4c0 }));
  star.position.z = 13.2;
  g.add(star);
  g.userData.star = star;
  return g;
}

// Cartoon tears: stretched blue drops flying in arcs from the eyes, landing
// in puddles that spread under the crier. One instanced mesh, packed.
class Tears {
  constructor(scene, max) {
    this.max = max;
    this.mat = new THREE.MeshPhongMaterial({ color: 0x5cb4ff, emissive: 0x0e3a7a, specular: 0xffffff, shininess: 140, transparent: true, opacity: 0.92 });
    this.mesh = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 8, 6), this.mat, max);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.mesh.visible = false;
    scene.add(this.mesh);
    this.p = new Float32Array(max * 3);
    this.v = new Float32Array(max * 3);
    this.r = new Float32Array(max);
    this.o = new Int16Array(max); // puddle index (+1000: a splash drop)
    this.n = 0;
    this.landed = [];
  }

  spawn(p, v, r, owner) {
    if (this.n >= this.max) return;
    const i = this.n++, k = i * 3;
    this.p[k] = p.x; this.p[k + 1] = p.y; this.p[k + 2] = p.z;
    this.v[k] = v.x; this.v[k + 1] = v.y; this.v[k + 2] = v.z;
    this.r[i] = r;
    this.o[i] = owner;
  }

  // steps the drops; returns the ones that hit the floor [x, y, owner, r]
  update(dt) {
    const P = this.p, V = this.v, landed = this.landed;
    landed.length = 0;
    let n = 0;
    for (let i = 0; i < this.n; i++) {
      const k = i * 3;
      V[k + 2] -= TEAR_G * dt;
      const x = P[k] + V[k] * dt, y = P[k + 1] + V[k + 1] * dt, z = P[k + 2] + V[k + 2] * dt;
      if (z <= 0.4) { landed.push([x, y, this.o[i], this.r[i]]); continue; }
      const j = n * 3;
      P[j] = x; P[j + 1] = y; P[j + 2] = z;
      V[j] = V[k]; V[j + 1] = V[k + 1]; V[j + 2] = V[k + 2];
      this.r[n] = this.r[i]; this.o[n] = this.o[i];
      // a drop, stretched along its flight
      _v.set(V[j], V[j + 1], V[j + 2]);
      const sp = _v.length();
      _q.setFromUnitVectors(Z_UP, sp > 1e-3 ? _v.multiplyScalar(1 / sp) : Z_UP);
      const r = this.r[n];
      _m.compose(_w.set(x, y, z), _q, _s.set(r, r, r * (1 + Math.min(1.6, sp / 110))));
      this.mesh.setMatrixAt(n, _m);
      n++;
    }
    this.n = n;
    this.mesh.count = n;
    this.mesh.visible = n > 0;
    if (n) this.mesh.instanceMatrix.needsUpdate = true;
    return landed;
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mat.dispose();
  }
}

// a spread of the standard looks for the fans who turn up to cheer
const FAN_LOOKS = ['rabbit', 'panda', 'frog', 'owl', 'fox', 'boar', 'tiger', 'bear'];

export class VictoryStage {
  // winners / losers: [{ appearance, frags }]; colors: confetti colours;
  // team: a team won (the losing team cries, bar the one with the rocket);
  // audio: the game's Audio, for the cheering and sobbing (optional)
  constructor({ winners, losers, color = 0xffc83a, colors, team = winners.length > 1, audio = null, lineup = null }) {
    const scene = this.scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0c0a10);
    scene.fog = new THREE.Fog(0x0c0a10, 380, 900);
    this.cam = new THREE.PerspectiveCamera(38, 1, 1, 3000);
    this.cam.up.set(0, 0, 1);
    this.t = 0;
    this.colors = colors || [color, 0xffd23a, 0xffffff, 0x4aff9a, 0xff4ad8];
    this.audio = audio;
    this.fast = settings.quality === 'fast' || PERF.fast;
    this.calm = !!settings.reduceFlash;

    // lights: warm key, team-coloured rims, a spotlight on the podium
    scene.add(new THREE.HemisphereLight(0xfff0e0, 0x1a1020, 0.9));
    const key = new THREE.DirectionalLight(0xfff0d8, 2.2);
    key.position.set(300, 120, 400);
    scene.add(key);
    for (const s of [-1, 1]) {
      const rim = new THREE.DirectionalLight(color, 2.4);
      rim.position.set(-250, s * 260, 160);
      scene.add(rim);
    }
    const spot = new THREE.SpotLight(0xffffff, 900000, 900, 0.42, 0.5, 2);
    spot.position.set(60, 0, 520);
    spot.target.position.set(0, 0, 0);
    scene.add(spot, spot.target);

    // floor, podium, glowing rings, light beams
    const floor = new THREE.Mesh(new THREE.CircleGeometry(900, 64), new THREE.MeshLambertMaterial({ color: 0x1c1822 }));
    scene.add(floor);
    const podium = new THREE.Mesh(new THREE.CylinderGeometry(70, 78, PODIUM_H, 48), new THREE.MeshPhongMaterial({ color: 0x2a2232, shininess: 60 }));
    podium.rotation.x = Math.PI / 2; podium.position.z = PODIUM_H / 2;
    scene.add(podium);
    const ringMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85, side: THREE.DoubleSide, forceSinglePass: true });
    for (const [r0, r1, z] of [[70, 74, PODIUM_H + 0.2], [150, 153, 0.2], [230, 232, 0.2]]) {
      const ring = new THREE.Mesh(new THREE.RingGeometry(r0, r1, 72), ringMat);
      ring.position.z = z;
      scene.add(ring);
    }
    this.beams = [];
    for (let i = 0; i < 6; i++) {
      const beam = new THREE.Mesh(new THREE.ConeGeometry(60, 700, 24, 1, true),
        new THREE.MeshBasicMaterial({ color: i % 2 ? color : 0xffffff, transparent: true, opacity: 0.06, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true }));
      beam.userData.a = (i / 6) * Math.PI * 2;
      scene.add(beam);
      this.beams.push(beam);
    }

    // collision for effects that bounce: the floor and the podium's block
    this.world = new CollisionWorld([
      boxBrush([-2000, -2000, -40], [2000, 2000, 0]),
      boxBrush([-66, -66, 0], [66, 66, PODIUM_H]),
    ]);
    this.effects = new Effects(scene, this.cam);
    this.effects.world = this.world;
    this.effects.mark = () => {};
    this.effects.blood = () => {};

    // winners across the podium, the leader in the middle with the trophy
    const n = Math.max(1, Math.min(8, winners.length));
    const order = [...Array(n).keys()].sort((a, b) => Math.abs(a - (n - 1) / 2) - Math.abs(b - (n - 1) / 2));
    this.winners = [];
    order.forEach((slot, k) => {
      const w = winners[k];
      if (!w) return;
      const m = new AnimalModel(w.appearance);
      m.setWeapon(null);
      const y = (slot - (n - 1) / 2) * 30;
      const x = -Math.abs(y) * 0.35 + (k ? 0 : 6);
      m.root.position.set(x, y, PODIUM_H + STAND);
      m.root.rotation.z = Math.atan2(-y * 0.25, 1); // turned a little towards the middle
      scene.add(m.root);
      const pose = k === 0 ? (Math.random() < 0.5 ? 'flip' : 'trophy') : Math.random() < 0.25 ? 'dab' : 'cheer';
      if (pose === 'flip') m.extendFinger(1);
      if (k === 0) {
        const tr = makeTrophy();
        tr.scale.setScalar(0.9);
        m.chest.add(tr);
        tr.position.set(4, m.B.h - 3 - m.chestY + 17, 0);
        tr.rotation.x = -Math.PI / 2; // chest is Y-up: stand the cup up
        this.trophy = tr;
      }
      m.setMood('happy');
      this.winners.push({ m, pose, base: PODIUM_H + STAND, phase: k * 1.3 });
      this.nameTag(m, w.name);
    });
    // where the crowd looks: the champion's face
    this.star = new THREE.Vector3(6, 0, PODIUM_H + STAND + 30);

    // the losers' parts: last place gets the rocket launcher; a winning team
    // leaves the rest of the losing team in tears; in a free for all the
    // runner-up cries (so close!) and the rest take turns cheering / crying
    const ranked = [...losers].sort((a, b) => (b.frags ?? 0) - (a.frags ?? 0));
    const butt = ranked.pop() || null;
    const criers = [], cheer = [];
    ranked.forEach((l, i) => (team || i % 2 === 0 ? criers : cheer).push(l));
    const fans = Math.max(0, Math.min(3, 5 - winners.length - losers.length));
    const f0 = Math.floor(Math.random() * FAN_LOOKS.length);
    for (let i = 0; i < fans; i++) cheer.push({ appearance: PRESETS[FAN_LOOKS[(f0 + i * 3) % FAN_LOOKS.length]] });
    this.cheer = [];
    this.criers = [];
    this.butt = null;

    // The layout, against the camera's wide orbit (which swings from +x
    // round towards +y): the cheering crowd on the far side of the podium,
    // facing it (and so the camera), the criers off to the left, the
    // rocket launcher out on the right.
    const C = cheer.slice(0, 7);
    C.forEach((c, i) => {
      const m = new AnimalModel(c.appearance);
      m.setWeapon(null);
      const a = -1.35 + (C.length === 1 ? 0 : -0.75 + (1.5 * i) / (C.length - 1));
      const r = 100 + (i % 2) * 16;
      m.root.position.set(Math.cos(a) * r, Math.sin(a) * r, STAND);
      m.root.rotation.z = a + Math.PI;
      m.setMood('happy');
      scene.add(m.root);
      // (now and then a dab, or pointing and laughing at the launcher)
      const r2 = Math.random();
      const pose = butt && r2 < 0.25 ? 'point' : r2 < 0.4 ? 'dab' : i % 2 ? 'clap' : 'cheer';
      if (pose === 'point') m.extendFinger(1);
      this.cheer.push({ m, pose, phase: Math.random() * 6, hop: 3.6 + Math.random() * 1.6 });
      this.nameTag(m, c.name);
    });

    // the criers: curled up on the floor round the back, faces out, a
    // puddle spreading from each eye's tears
    this.tears = new Tears(scene, this.fast ? 260 : 720);
    this.puddleMat = new THREE.MeshPhongMaterial({
      color: 0x2f7fe0, emissive: 0x08234c, specular: 0xbfe4ff, shininess: 90, transparent: true, opacity: 0.62, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2,
    });
    this.puddleGeo = new THREE.CircleGeometry(1, 24);
    this.puddles = [];
    const K = criers.slice(0, 6);
    K.forEach((c, i) => {
      const m = new AnimalModel(c.appearance);
      m.setWeapon(null);
      const spread = Math.min(2.4, 0.48 * (K.length - 1));
      const a = 2.85 + (K.length === 1 ? 0 : -spread / 2 + (spread * i) / (K.length - 1));
      const r = 128 + (i % 2) * 18;
      m.root.position.set(Math.cos(a) * r, Math.sin(a) * r, STAND);
      m.root.rotation.z = a + 0.5;
      m.setMood('sad');
      scene.add(m.root);
      this.addCrier(m);
      this.nameTag(m, c.name, true);
    });

    // the teabag: one of the crowd (or a fan who turns up for it) squats
    // over the first crier's face, again and again
    this.bagger = null;
    if (this.criers.length && Math.random() < 0.6) {
      let c = this.cheer.length > 1 ? this.cheer.pop() : null;
      if (!c) {
        const m = new AnimalModel(PRESETS[FAN_LOOKS[Math.floor(Math.random() * FAN_LOOKS.length)]]);
        m.setWeapon(null);
        m.setMood('happy');
        scene.add(m.root);
        c = { m };
      }
      c.m.arms.forEach((a) => a.finger && (a.finger.visible = false));
      this.bagger = { m: c.m, on: this.criers[0], placed: false, phase: Math.random() * 6 };
    }

    // last place: the rocket launcher stuck in the bum, muzzle up and back,
    // waddling round in circles
    if (butt) {
      const m = new AnimalModel(butt.appearance);
      m.setWeapon(null);
      const gun = makeWeapon('rl');
      const tilt = Math.PI - 0.7; // local +x (the muzzle) points up and back
      gun.rotation.z = tilt;
      // the back of the gun buried just inside the bum
      _v.set(-5.5, 1.8, 0).applyAxisAngle(Z_UP, tilt);
      gun.position.set(-m.B.rb * 0.9 - _v.x, -0.5 - _v.y, 0);
      m.hips.add(gun);
      m.setMood('ouch');
      scene.add(m.root);
      const a = 0.05, r = 160;
      this.butt = { m, gun, tilt, cx: Math.cos(a) * r, cy: Math.sin(a) * r, ang: 0, smoke: 0, jolt: 2.8, jumpT: 0, id: 9300 };
      this.nameTag(m, butt.name);
      audio?.loadAnimal?.(m.appearance.head); // (its yelps, ready in time)
      this.placeButt(0);
    }

    this.bursts = [0.25, 2.2, 4.4, 6.6];
    this.tags = this.tags || [];
    // the awards line-up (built a beast a frame while the stage plays)
    this.lineup = [];
    this.lineupQueue = lineup?.some((l) => l.awards.length) ? lineup.slice(0, 12) : [];
    this.lineupOn = this.lineupQueue.length > 0;
    if (this.lineupOn) this.bursts.push(LINEUP_AT + 0.2);
    this.sounds = { cheer: 2.6, sob: 3.4, ouch: 4.9 };
  }

  // the rocket-launcher victim: round a little circle, 30 units a second
  placeButt(dt) {
    const b = this.butt, R = 16;
    b.ang += (24 / R) * dt;
    b.m.root.position.set(b.cx + Math.cos(b.ang) * R, b.cy + Math.sin(b.ang) * R, STAND);
    b.m.root.rotation.z = b.ang + Math.PI / 2;
  }

  // where the camera is looking, and from where, at time t
  shot(t) {
    if (this.lineupOn && t >= LINEUP_AT && this.lineup.length) {
      // facing the row, drifting slowly along it
      const k = t - LINEUP_AT, half = ((this.lineup.length - 1) / 2) * LINEUP_GAP;
      const y = Math.sin(k * 0.35) * Math.min(60, half * 0.4);
      const d = Math.max(150, half * 2.1 + 80) - k * 6;
      return { pos: new THREE.Vector3(LINEUP_X + d, y, 52), focus: new THREE.Vector3(LINEUP_X, y * 0.6, 34) };
    }
    const focus = new THREE.Vector3(0, 0, PODIUM_H + 30);
    let r, h, a;
    if (t < 2.4) {
      // close on the trophy, easing out
      const k = t / 2.4, e = k * k * (3 - 2 * k);
      r = 55 + e * 70; h = PODIUM_H + 50 - e * 5; a = 0.35 + e * 0.35;
      focus.z = PODIUM_H + 48 - e * 14;
    } else if (this.butt && t >= 4.7 && t < 6.5) {
      // cut in on the rocket launcher (from further out, creeping closer)
      // (from its front-left, turning with it: the face and the launcher)
      const m = this.butt.m, p = m.root.position, k = t - 4.7;
      const ca = m.root.rotation.z + 1.25;
      const d = 100 - k * 10;
      focus.set(p.x, p.y, 27);
      return { pos: new THREE.Vector3(p.x + Math.cos(ca) * d, p.y + Math.sin(ca) * d, 40 - k * 3), focus };
    } else if (this.criers.length && t >= 6.5 && t < 8.3) {
      // and on the puddles of tears
      const c = this.criers[0].m, k = t - 6.5;
      const p = c.root.position, ca = c.root.rotation.z - 0.2 + k * 0.08;
      const d = 80 - k * 10;
      focus.set(p.x + Math.cos(c.root.rotation.z) * 12, p.y + Math.sin(c.root.rotation.z) * 12, 6);
      return { pos: new THREE.Vector3(p.x + Math.cos(ca) * d, p.y + Math.sin(ca) * d, 42 - k * 4), focus };
    } else {
      // pulled out wide over everyone, slowly orbiting
      const k = t - 2.4, e = Math.min(1, k / 2.2), ee = e * e * (3 - 2 * e);
      r = 125 + ee * 150; h = PODIUM_H + 45 + ee * 70 + Math.sin(k * 0.6) * 12; a = 0.7 + k * 0.2;
      focus.z = PODIUM_H + 30 - ee * 26;
    }
    const pos = new THREE.Vector3(Math.cos(a) * r, Math.sin(a) * r, h);
    // a touch of handheld drift
    pos.x += Math.sin(t * 1.7) * 1.2; pos.z += Math.sin(t * 2.3) * 0.8;
    return { pos, focus };
  }

  // a body's look = { yaw, pitch } towards a world point
  lookAt(m, p) {
    const local = m.root.worldToLocal(_u.copy(p));
    return { yaw: Math.atan2(local.y, local.x), pitch: Math.atan2(local.z - 30, Math.hypot(local.x, local.y)) };
  }

  update(dt, aspect) {
    this.t += dt;
    const t = this.t;
    while (this.bursts.length && t >= this.bursts[0]) {
      this.bursts.shift();
      this.effects.confetti([0, 0, PODIUM_H + 110], this.colors);
      for (const s of [-1, 1]) this.effects.confetti([30, s * 90, PODIUM_H + 60], this.colors);
    }
    const { pos, focus } = this.shot(t);
    this.cam.position.copy(pos);
    this.cam.lookAt(focus);
    this.cam.aspect = aspect;
    this.cam.updateProjectionMatrix();
    const idle = { dt, speed: 0, forwardSpeed: 0, sideSpeed: 0, onGround: true, ducked: false, pitch: 0 };
    for (const w of this.winners) {
      const m = w.m;
      // little celebration hops; heads follow the camera
      m.root.position.z = w.base + (w.pose === 'cheer' ? Math.abs(Math.sin(t * 4 + w.phase)) * 5 : Math.abs(Math.sin(t * 2.2)) * 1.5);
      m.update({ ...idle, pose: w.pose, look: this.lookAt(m, this.cam.position) });
      m.setTalk(0.35 + 0.35 * Math.sin(t * 5 + w.phase), dt);
    }

    // the crowd: bouncing on the spot, cheering at the champion
    for (const c of this.cheer) {
      const m = c.m;
      const hop = Math.abs(Math.sin(t * c.hop + c.phase));
      const point = c.pose === 'point' && this.butt;
      if (point) {
        // turned to the launcher, laughing
        const bp = this.butt.m.root.position, p = m.root.position;
        m.root.rotation.z = Math.atan2(bp.y - p.y, bp.x - p.x);
      }
      m.root.position.z = STAND + hop * (c.pose === 'clap' ? 4 : c.pose === 'cheer' ? 9 : 1.5);
      m.update({ ...idle, pose: c.pose, look: point ? this.lookAt(m, this.butt.m.root.position) : c.pose === 'dab' ? null : this.lookAt(m, this.star) });
      m.setTalk(point ? 0.6 + 0.4 * Math.sin(t * 13 + c.phase) : 0.45 + 0.45 * Math.sin(t * 7 + c.phase), dt);
    }

    // the rocket launcher: waddling, a jolt now and then, smoke from the muzzle
    const b = this.butt;
    if (b) {
      this.placeButt(dt);
      const m = b.m;
      b.jolt -= dt;
      if (b.jolt <= 0) {
        b.jolt = 1.6 + Math.random() * 1.2;
        b.jumpT = 0.42;
        m.hurt(28);
        this.puffs(b, 6);
      }
      b.jumpT = Math.max(0, b.jumpT - dt);
      const jk = b.jumpT / 0.42;
      m.root.position.z = STAND + Math.sin(jk * Math.PI) * 14;
      m.update({ ...idle, speed: 24, forwardSpeed: 24, onGround: b.jumpT < 0.05, vz: b.jumpT > 0.21 ? 200 : -200, pose: 'ouch', look: this.lookAt(m, this.cam.position) });
      b.gun.rotation.z = b.tilt + Math.sin(t * 9) * 0.05 + jk * 0.15; // the launcher wobbles
      m.setTalk(0.5 + jk * 0.5, dt);
      b.smoke -= dt;
      if (b.smoke <= 0) { b.smoke = this.fast ? 0.2 : 0.09; this.puffs(b, 1); }
    }

    // the criers: sobbing tears in arcs out of both eyes
    const rate = (this.fast ? 18 : 42) * (this.calm ? 0.6 : 1);
    for (const c of this.criers) {
      const m = c.m;
      m.update({ ...idle, pose: 'sob' });
      const sob = m.sobK || 0;
      m.setTalk(0.35 + sob * 0.65, dt);
      m.root.updateMatrixWorld(true);
      c.eyes.forEach((e, i) => {
        e.acc += dt * rate * (0.45 + sob * 1.6);
        if (e.acc < 1) return;
        const ep = m.eyePts[i];
        m.head.localToWorld(_eye.copy(ep));
        m.head.localToWorld(_fwd.copy(ep).add(_v.set(1, 0, 0))).sub(_eye);
        m.head.localToWorld(_out.copy(ep).add(_v.set(0, 0, Math.sign(ep.z)))).sub(_eye);
        if (_out.z < 0) _out.z = -_out.z; // (the eye nearer the floor squirts up too)
        while (e.acc >= 1) {
          e.acc -= 1;
          _vel.copy(_fwd).multiplyScalar(0.8).addScaledVector(_out, 0.6);
          _vel.z += 0.95;
          _vel.x += (Math.random() - 0.5) * 0.4; _vel.y += (Math.random() - 0.5) * 0.4;
          _vel.normalize().multiplyScalar(95 + Math.random() * 45 + sob * 50);
          this.tears.spawn(_eye, _vel, 0.5 + Math.random() * 0.35, e.puddle);
        }
      });
    }
    // the teabag: straddling the crier's face, facing out, squatting in time
    const bg = this.bagger;
    if (bg) {
      const m = bg.m;
      if (!bg.placed) {
        bg.placed = true;
        const c = bg.on.m;
        c.root.updateMatrixWorld(true);
        c.head.getWorldPosition(_w);
        const away = Math.atan2(_w.y - c.root.position.y, _w.x - c.root.position.x);
        m.root.position.set(_w.x + Math.cos(away) * 2, _w.y + Math.sin(away) * 2, STAND);
        m.root.rotation.z = away;
      }
      const down = Math.sin(t * 6.5 + bg.phase) > 0;
      m.update({ ...idle, pose: 'bag', ducked: down, look: this.lookAt(m, this.cam.position) });
      m.setTalk(down ? 0.8 : 0.2, dt);
    }
    for (const [x, y, o, r] of this.tears.update(dt)) {
      const splash = o >= 1000, p = this.puddles[splash ? o - 1000 : o];
      if (!p) continue;
      // the puddle spreads, its middle drifting to where the drops land
      if (!p.n) { p.x = x; p.y = y; }
      p.n += splash ? 0.3 : 1;
      p.x += (x - p.x) * 0.06; p.y += (y - p.y) * 0.06;
      if (!splash && !this.fast && Math.random() < 0.6) {
        for (let k = 0; k < 2; k++) {
          const a = Math.random() * Math.PI * 2, s = 18 + Math.random() * 22;
          this.tears.spawn(_w.set(x, y, 0.6), _v.set(Math.cos(a) * s, Math.sin(a) * s, 45 + Math.random() * 40), r * 0.4, o + 1000);
        }
      }
    }
    for (const p of this.puddles) {
      if (!p.n) continue;
      const rad = Math.min(17, 2 + Math.sqrt(p.n) * 1.1);
      p.mesh.visible = true;
      p.mesh.position.set(p.x, p.y, 0.25);
      p.mesh.scale.set(rad, rad * 0.85, 1);
    }

    this.updateLineup(t, dt, idle);
    for (const g of this.tags) {
      const p = g.m.root.position;
      g.s.position.set(p.x, p.y, g.lying ? 44 : p.z + g.m.topZ + 9);
      g.s.visible = this.cam.position.distanceTo(g.s.position) > 120; // (not in the close-ups: the trophy, the gags)
    }
    this.noises(t);
    if (this.trophy) this.trophy.userData.star.rotation.z += dt * 2;
    for (const bm of this.beams) {
      const a = bm.userData.a + t * 0.4;
      bm.position.set(Math.cos(a) * 180, Math.sin(a) * 180, 350);
      bm.rotation.set(Math.PI / 2 + Math.sin(t + a) * 0.2, 0, a);
    }
    this.effects.update(dt);
  }

  // a sobbing beast on the floor: tears in arcs from both eyes into puddles
  // (update's criers)
  addCrier(m) {
    const eyes = m.eyePts.map(() => {
      const mesh = new THREE.Mesh(this.puddleGeo, this.puddleMat);
      mesh.visible = false;
      this.scene.add(mesh);
      this.puddles.push({ mesh, x: 0, y: 0, n: 0 });
      return { acc: Math.random(), puddle: this.puddles.length - 1 };
    });
    this.criers.push({ m, eyes });
  }

  // one more of the line-up a frame; once it's the shot, the award holders
  // (as many awards as they won) stand cheering under them, and everyone
  // without one lies curled up on the floor beside them, crying
  // a player's name over their beast on the stage (fans have none); lying:
  // over a crier on the floor
  nameTag(m, name, lying = false) {
    this.tags = this.tags || [];
    if (!name) return;
    const s = lineupLabel(name, []);
    this.scene.add(s);
    this.tags.push({ m, s, lying });
  }

  updateLineup(t, dt, idle) {
    if (this.lineupQueue.length && this.lineup.length < 12) {
      const l = this.lineupQueue.shift();
      const n = this.lineup.length + 1 + this.lineupQueue.length;
      const i = this.lineup.length;
      const m = new AnimalModel(l.appearance);
      m.setWeapon(null);
      m.root.position.set(LINEUP_X, (i - (n - 1) / 2) * LINEUP_GAP, STAND);
      m.root.rotation.z = 0; // (facing +x: the camera)
      const won = l.awards.length > 0;
      m.setMood(won ? 'happy' : 'sad');
      this.scene.add(m.root);
      const label = lineupLabel(l.name || '', l.awards);
      label.position.set(LINEUP_X, m.root.position.y, won ? STAND + m.topZ + 4 + label.scale.y / 2 : 46); // (over a crier lying there)
      this.scene.add(label);
      if (!won) this.addCrier(m); // (the criers' loop sobs it and its tears)
      this.lineup.push({ m, label, cheer: won, phase: Math.random() * 6 });
    }
    if (!(this.lineupOn && t >= LINEUP_AT - 0.5)) return;
    for (const L of this.lineup) {
      if (!L.cheer) continue; // (sobbing with the criers)
      const hop = Math.abs(Math.sin(t * 4 + L.phase)) * 5;
      L.m.root.position.z = STAND + hop;
      L.m.update({ ...idle, pose: 'cheer', look: this.lookAt(L.m, this.cam.position) });
      L.label.position.z = STAND + L.m.topZ + 4 + L.label.scale.y / 2 + hop + Math.sin(t * 2 + L.phase) * 0.8;
    }
  }

  // smoke out of the stuck launcher's muzzle: wisps, or a puff on a jolt
  puffs(b, n) {
    b.m.root.updateMatrixWorld(true);
    const mz = b.gun.userData.muzzle.getWorldPosition(_w);
    const big = n > 1;
    for (let i = 0; i < n; i++) {
      const g = 0.72 + Math.random() * 0.2;
      this.effects.smoke.spawn({
        pos: [mz.x, mz.y, mz.z + 1],
        vel: [(Math.random() - 0.5) * (big ? 60 : 10), (Math.random() - 0.5) * (big ? 60 : 10), 22 + Math.random() * (big ? 50 : 18)],
        life: big ? 1 : 1.5 + Math.random() * 0.5, size: big ? 6 + Math.random() * 3 : 3 + Math.random() * 1.5,
        color: new THREE.Color(g, g, g * 0.98), drag: big ? 2.2 : 0.8,
      });
    }
  }

  // the crowd's cheers, the sobbing, the odd yelp (cheap synth, optional)
  noises(t) {
    const a = this.audio, s = this.sounds;
    if (!a) return;
    if (this.cheer.length + this.winners.length > 1 && t >= s.cheer) {
      s.cheer = t + 2.6 + Math.random();
      a.play('crowd_cheer', null, { n: this.cheer.length + this.winners.length });
    }
    if (this.criers.length && t >= s.sob) {
      s.sob = t + 1.5 + Math.random() * 0.6;
      a.play('sob', null, { pitch: 0.85 + Math.random() * 0.4 });
    }
    if (this.butt && t >= s.ouch) {
      s.ouch = t + 3 + Math.random() * 1.5;
      a.animal(this.butt.m.appearance.head, 'pain2', null, { id: this.butt.id, gain: 0.7 });
    }
  }

  dispose() {
    this.effects.clear();
    this.effects.dispose(); // (its canvas textures and instance buffers: the traverse below misses those)
    for (const w of this.winners) w.m.dispose();
    for (const c of this.cheer) c.m.dispose();
    for (const c of this.criers) c.m.dispose();
    for (const g of this.tags || []) { g.s.material.map.dispose(); g.s.material.dispose(); }
    this.bagger?.m.dispose();
    if (this.butt) this.butt.m.dispose();
    for (const L of this.lineup) { if (L.cheer) L.m.dispose(); L.label.material.map.dispose(); L.label.material.dispose(); } // (the criers dispose of the rest)
    this.tears.dispose();
    this.puddleMat.dispose();
    this.scene.traverse((o) => { if (o.isMesh && !sharedGeometry(o.geometry)) o.geometry?.dispose(); }); // (not a gun's: every copy shares it)
  }
}
