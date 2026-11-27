// The intro cinematic, played in the game engine: how a meadow of peaceful
// animals became the Beast Wars. One golden nugget, one misdelivered crate
// of space guns, and everything escalating from there. Narrated, with
// animated vector captions over the shots. Skippable (button, Esc, Enter).
import * as THREE from 'three';
import { AnimalModel } from './render/models.js';
import { Effects } from './render/effects.js';
import { makeWeapon, fireWeapon, sharedGeometry } from './render/weapons.js';
import { makeTrophy } from './render/victory.js';
import { CollisionWorld, boxBrush } from '/shared/collision.js';
import { PRESETS } from '/shared/appearance.js';

const LENGTH = 71;

const ease = (k) => k * k * (3 - 2 * k);
const clamp01 = (k) => Math.min(1, Math.max(0, k));
const V = (x, y, z) => new THREE.Vector3(x, y, z);

function canvasTexture(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// ---- a beast in the film: walks to goals, faces things, fires its gun
class Actor {
  constructor(stage, preset, name, scale = 1) {
    this.stage = stage;
    this.name = name;
    this.scale = scale;
    this.m = new AnimalModel(typeof preset === 'string' ? PRESETS[preset] : preset);
    this.m.root.scale.setScalar(scale);
    this.m.setWeapon(null);
    stage.scene.add(this.m.root);
    this.pos = V(0, 0, 0);
    this.vel = V(0, 0, 0);
    this.yaw = 0;
    this.goal = null;
    this.speed = 0;
    this.face = null; // a point to turn towards
    this.pose = null;
    this.pitch = 0;
    this.air = false;
    this.doll = null;
  }

  place(x, y, yaw = 0) { this.pos.set(x, y, 0); this.yaw = yaw; this.goal = null; this.vel.set(0, 0, 0); return this; }
  walkTo(x, y, speed = 160) { this.goal = V(x, y, 0); this.speed = speed; }
  jump(vz, push = V(0, 0, 0)) { this.vel.z = vz; this.vel.x += push.x; this.vel.y += push.y; this.air = true; }

  // knocked flying: the body becomes a ragdoll until `revive`
  blast(kick) {
    if (this.doll) return;
    this.m.root.updateMatrixWorld(true);
    this.doll = this.stage.effects.ragdolls.spawn(this.m, [0, 0, 0], kick);
    if (this.doll) this.m.root.visible = false;
  }
  revive() {
    if (this.doll) this.stage.effects.ragdolls.remove(this.doll);
    this.doll = null;
    this.m.root.visible = true;
    this.m.resetPose();
  }

  muzzle() {
    const w = this.m.weapon;
    const v = new THREE.Vector3();
    (w?.userData.muzzle || this.m.head).getWorldPosition(v);
    return v;
  }

  update(dt) {
    let fs = 0, ss = 0;
    if (this.goal && !this.air) {
      const d = this.goal.clone().sub(this.pos); d.z = 0;
      const dist = d.length();
      if (dist < 4) { this.goal = null; this.vel.x = this.vel.y = 0; } else {
        d.multiplyScalar(Math.min(this.speed, dist * 4) / dist);
        this.vel.x = d.x; this.vel.y = d.y;
        this.yaw = Math.atan2(d.y, d.x);
      }
    }
    if (this.face && !this.goal) {
      const f = this.face.clone().sub(this.pos);
      const want = Math.atan2(f.y, f.x);
      let dy = want - this.yaw;
      dy -= Math.round(dy / (Math.PI * 2)) * Math.PI * 2;
      this.yaw += dy * Math.min(1, dt * 6);
    }
    if (this.air) {
      this.vel.z -= 800 * dt;
      this.pos.addScaledVector(this.vel, dt);
      if (this.pos.z <= (this.floor || 0)) { this.pos.z = this.floor || 0; this.air = false; this.vel.set(0, 0, 0); }
    } else {
      this.pos.x += this.vel.x * dt; this.pos.y += this.vel.y * dt;
    }
    const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
    fs = this.vel.x * c + this.vel.y * s;
    ss = this.vel.x * s - this.vel.y * c;
    this.m.root.position.set(this.pos.x, this.pos.y, this.pos.z + 24 * this.scale);
    this.m.root.rotation.set(0, 0, this.yaw);
    if (this.m.root.visible) {
      this.m.update({
        dt, speed: Math.hypot(this.vel.x, this.vel.y), forwardSpeed: fs, sideSpeed: ss, vz: this.vel.z,
        onGround: !this.air, ducked: false, pitch: this.pitch, pose: this.pose, look: this.look || null,
        firing: this.firing || false, ground: this.scale === 1 ? this.stage.groundZ : null,
      });
    }
  }
}

export class Intro {
  constructor({ renderer, audio, onDone }) {
    this.renderer = renderer;
    this.audio = audio;
    this.onDone = onDone;
    this.t = 0;
    this.done = false;
    this.fired = new Set();
    this.missiles = [];
    this.shake = 0;
    this.slowmo = 1;
    this.build();
    this.buildOverlay();
  }

  // ------------------------------------------------------------ the set
  build() {
    const scene = this.scene = new THREE.Scene();
    scene.background = new THREE.Color(0x03050c);
    scene.fog = new THREE.Fog(0x070b18, 500, 2600);
    this.cam = new THREE.PerspectiveCamera(40, 1, 1, 6000);
    this.cam.up.set(0, 0, 1);

    // night: a dim blue sky light, cold moonlight, the campfire does the rest
    scene.add(new THREE.HemisphereLight(0x4a5a90, 0x10121c, 0.95));
    const moon = new THREE.DirectionalLight(0x9ab4ff, 0.9);
    moon.position.set(-500, 600, 800);
    scene.add(moon);
    this.buildSky();
    this.buildCampfire();

    // the meadow: rolling green ground, flowers, trees, rocks
    const g = new THREE.PlaneGeometry(6000, 6000, 80, 80);
    const pos = g.attributes.position;
    const cols = [];
    const grass = [new THREE.Color(0x6fb04a), new THREE.Color(0x5a9a3a), new THREE.Color(0x86c25a)];
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i);
      const r = Math.hypot(x, y);
      pos.setZ(i, r < 500 ? -0.5 : Math.sin(x * 0.003) * Math.cos(y * 0.004) * 60 * clamp01((r - 500) / 600));
      const c = grass[(Math.abs(Math.floor(x * 0.013) * 7 + Math.floor(y * 0.017) * 13)) % 3];
      cols.push(c.r, c.g, c.b);
    }
    g.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    g.computeVertexNormals();
    scene.add(new THREE.Mesh(g, new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true })));
    const rnd = (() => { let s = 7; return () => { s = (s * 16807) % 2147483647; return s / 2147483647; }; })();
    const trunk = new THREE.MeshLambertMaterial({ color: 0x6a4428, flatShading: true });
    const leaf = [0x3f8a34, 0x4f9c3a, 0x2f7a2c].map((c) => new THREE.MeshLambertMaterial({ color: c, flatShading: true }));
    for (let i = 0; i < 70; i++) {
      const a = rnd() * Math.PI * 2, r = 650 + rnd() * 1500;
      const t = new THREE.Group();
      t.position.set(Math.cos(a) * r, Math.sin(a) * r, 0);
      const h = 60 + rnd() * 90;
      const tr = new THREE.Mesh(new THREE.CylinderGeometry(5, 8, h, 6), trunk); tr.rotation.x = Math.PI / 2; tr.position.z = h / 2; t.add(tr);
      for (let k = 0; k < 3; k++) {
        const c = new THREE.Mesh(new THREE.ConeGeometry(48 - k * 12, 70, 7), leaf[k % 3]);
        c.rotation.x = Math.PI / 2; c.position.z = h + k * 34; t.add(c);
      }
      scene.add(t);
    }
    const flowerCols = [0xffffff, 0xffd23a, 0xff6ab0, 0xb070ff];
    for (let i = 0; i < 260; i++) {
      const a = rnd() * Math.PI * 2, r = 60 + rnd() * 600;
      const f = new THREE.Mesh(new THREE.IcosahedronGeometry(2 + rnd() * 2, 0), new THREE.MeshLambertMaterial({ color: flowerCols[i % 4], flatShading: true }));
      f.position.set(Math.cos(a) * r, Math.sin(a) * r, 2);
      scene.add(f);
    }

    // the picnic: a checked blanket, a plate, the last nugget
    const blanket = new THREE.Mesh(new THREE.PlaneGeometry(130, 100), new THREE.MeshLambertMaterial({
      map: canvasTexture(256, 256, (x) => {
        for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) { x.fillStyle = (i + j) % 2 ? '#d8322a' : '#f4ece0'; x.fillRect(i * 32, j * 32, 32, 32); }
      }),
    }));
    blanket.position.z = 0.4;
    scene.add(blanket);
    const plate = new THREE.Mesh(new THREE.CylinderGeometry(12, 10, 2, 24), new THREE.MeshPhongMaterial({ color: 0xffffff, shininess: 90 }));
    plate.rotation.x = Math.PI / 2; plate.position.set(0, 0, 1.4);
    scene.add(plate);
    const nugget = new THREE.Group();
    const nm = new THREE.Mesh(new THREE.IcosahedronGeometry(4.2, 1), new THREE.MeshPhongMaterial({ color: 0xe0a030, emissive: 0x6a3a00, shininess: 60, flatShading: true }));
    nm.scale.set(1.35, 1, 0.7);
    nugget.add(nm);
    const halo = new THREE.Mesh(new THREE.SphereGeometry(9, 16, 12), new THREE.MeshBasicMaterial({ color: 0xffd060, transparent: true, opacity: 0.25, blending: THREE.AdditiveBlending, depthWrite: false }));
    nugget.add(halo);
    nugget.position.set(0, 0, 5.6);
    scene.add(nugget);
    this.nugget = nugget; this.halo = halo;
    this.godRay = new THREE.Mesh(new THREE.CylinderGeometry(6, 26, 400, 24, 1, true),
      new THREE.MeshBasicMaterial({ color: 0xfff0b0, transparent: true, opacity: 0.0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
    this.godRay.rotation.x = Math.PI / 2; this.godRay.position.set(0, 0, 200);
    scene.add(this.godRay);

    // the crate from space
    const crateTex = canvasTexture(256, 256, (x, w, h) => {
      x.fillStyle = '#5a6a3a'; x.fillRect(0, 0, w, h);
      for (let i = -8; i < 16; i++) { x.fillStyle = i % 2 ? '#141414' : '#f0c020'; x.beginPath(); x.moveTo(i * 24, 0); x.lineTo(i * 24 + 12, 0); x.lineTo(i * 24 + 12 - 30, 30); x.lineTo(i * 24 - 30, 30); x.fill(); }
      x.fillStyle = '#f4ece0'; x.font = 'bold 30px Impact, sans-serif'; x.textAlign = 'center';
      x.fillText('ACME GALACTIC', w / 2, 92); x.fillText('ARMS CO.', w / 2, 126);
      x.fillStyle = '#ff4a3a'; x.font = 'bold 34px Impact, sans-serif'; x.fillText('DO NOT OPEN', w / 2, 180);
      x.fillStyle = '#f4ece0'; x.font = '18px sans-serif'; x.fillText('deliver to: MARS', w / 2, 222);
    });
    const crate = new THREE.Mesh(new THREE.BoxGeometry(40, 40, 40), new THREE.MeshLambertMaterial({ map: crateTex }));
    crate.visible = false;
    scene.add(crate);
    this.crate = crate;
    this.crateLid = new THREE.Mesh(new THREE.BoxGeometry(42, 42, 4), new THREE.MeshLambertMaterial({ color: 0x4a5a30 }));
    this.crateLid.visible = false;
    scene.add(this.crateLid);

    // arena walls that rise out of the meadow at the end
    this.walls = [];
    const stone = new THREE.MeshLambertMaterial({ color: 0x8a7a68, flatShading: true });
    const band = new THREE.MeshLambertMaterial({ color: 0xc8342a, flatShading: true });
    for (let i = 0; i < 28; i++) {
      const a = (i / 28) * Math.PI * 2;
      const w = new THREE.Group();
      const b = new THREE.Mesh(new THREE.BoxGeometry(92, 34, 140), stone); b.position.z = 70; w.add(b);
      const r = new THREE.Mesh(new THREE.BoxGeometry(94, 36, 10), band); r.position.z = 120; w.add(r);
      w.position.set(Math.cos(a) * 420, Math.sin(a) * 420, -150);
      w.rotation.z = a + Math.PI / 2;
      w.visible = false;
      scene.add(w);
      this.walls.push(w);
    }

    // physics for bodies and particles
    this.world = new CollisionWorld([boxBrush([-3000, -3000, -40], [3000, 3000, 0])]);
    this.groundZ = (x, y, top, bottom) => { const tr = this.world.trace([x, y, top], [x, y, bottom]); return tr.startsolid ? NaN : tr.fraction < 1 ? tr.endpos[2] : null; };
    this.effects = new Effects(scene, this.cam);
    this.effects.world = this.world;

    // the cast
    const A = (p, n) => new Actor(this, p, n);
    this.fox = A('fox', 'GERALD').place(-34, 8, 0);
    this.bear = A('bear', 'BARRY').place(34, -6, Math.PI);
    this.frog = A('frog', 'KEVIN').place(10, 70, -Math.PI / 2);
    this.rabbit = A('rabbit', 'SANDRA').place(-60, -60, 0.8);
    this.croc = A('croc', 'DWAYNE').place(80, 60, -2.4);
    this.owl = A('owl', 'PROFESSOR HOOT').place(-90, 50, -0.5);
    this.panda = A('panda', 'CHONK').place(60, -80, 2.2);
    this.cast = [this.fox, this.bear, this.frog, this.rabbit, this.croc, this.owl, this.panda];
    for (const a of this.cast) a.face = V(0, 0, 0);
    // the evening starts around the fire: sticks out, sausages and marshmallows
    this.cast.forEach((a, i) => {
      const ang = (i / this.cast.length) * Math.PI * 2 + 0.2;
      a.place(this.fire.x + Math.cos(ang) * 44, this.fire.y + Math.sin(ang) * 44, ang + Math.PI);
      a.face = this.fire.clone();
      a.pitch = 22;
      this.giveStick(a, i % 2 ? 'marshmallow' : 'sausage');
    });

    // the evil mice, hidden until the nugget breaks
    const MOUSE = { head: 'rabbit', ears: 'round', body: 'slim', legs: 'normal', tail: 'thin', pattern: 'plain', eyes: 'angry', face: 'mask', fur: 0x70707a, belly: 0xc8bcbc, accent: 0xff2a3a };
    this.mice = Array.from({ length: 6 }, (_, i) => {
      const m = new Actor(this, { ...MOUSE, fur: [0x70707a, 0x5a5a62, 0x86868e][i % 3] }, 'MOUSE', 0.42);
      m.m.root.visible = false;
      return m;
    });
    this.king = new Actor(this, { ...MOUSE, fur: 0x4a4a52, face: 'skull' }, 'THE MOUSE KING', 0.6);
    this.king.m.root.visible = false;
    this.king.floor = 40;
    const crown = new THREE.Mesh(new THREE.CylinderGeometry(5, 4, 4, 5, 1, true), new THREE.MeshPhongMaterial({ color: 0xffc83a, emissive: 0x4a2a00, shininess: 100, side: THREE.DoubleSide }));
    crown.position.set(0, 14.5, 0);
    this.king.m.head.add(crown);
    this.actors = [...this.cast, ...this.mice, this.king];

    // gold chunks of the broken nugget
    const goldMat = new THREE.MeshPhongMaterial({ color: 0xffc83a, emissive: 0x5a3200, shininess: 110, flatShading: true });
    this.chunks = Array.from({ length: 6 }, () => {
      const mesh = new THREE.Mesh(new THREE.IcosahedronGeometry(2.2, 0), goldMat);
      mesh.visible = false;
      scene.add(mesh);
      return { mesh, pos: V(0, 0, 0), vel: V(0, 0, 0), carrier: null };
    });

    // the Arena Wars Guild: a cauldron under a banner, out past the meadow
    const G = this.guild = V(320, 320, 0);
    const guildSet = this.guildSet = new THREE.Group(); // hidden until the mice run there
    guildSet.visible = false;
    scene.add(guildSet);
    const pot = new THREE.Mesh(new THREE.LatheGeometry([[0.1, 0], [14, 0], [20, 6], [22, 18], [19, 26], [21, 27], [19, 27]].map(([r, y]) => new THREE.Vector2(r, y)), 18),
      new THREE.MeshPhongMaterial({ color: 0x2a2a30, shininess: 60, side: THREE.DoubleSide }));
    pot.rotation.x = Math.PI / 2; pot.position.copy(G);
    guildSet.add(pot);
    this.molten = new THREE.Mesh(new THREE.CircleGeometry(18.5, 24), new THREE.MeshStandardMaterial({ color: 0xffa020, emissive: 0xff7010, emissiveIntensity: 1 }));
    this.molten.position.set(G.x, G.y, 24);
    guildSet.add(this.molten);
    const bannerTex = canvasTexture(512, 192, (x, w, h) => {
      x.fillStyle = '#1a0a0a'; x.fillRect(0, 0, w, h);
      x.strokeStyle = '#ffc83a'; x.lineWidth = 8; x.strokeRect(8, 8, w - 16, h - 16);
      x.fillStyle = '#ffc83a'; x.font = 'bold 52px Georgia, serif'; x.textAlign = 'center';
      x.fillText('ARENA WARS', w / 2, 86); x.fillText('GUILD', w / 2, 146);
      x.fillStyle = '#ff2a3a'; x.beginPath(); x.arc(56, h / 2, 26, 0, Math.PI * 2); x.arc(w - 56, h / 2, 26, 0, Math.PI * 2); x.fill();
    });
    const banner = new THREE.Mesh(new THREE.PlaneGeometry(130, 48), new THREE.MeshBasicMaterial({ map: bannerTex, side: THREE.DoubleSide }));
    banner.position.set(G.x + 50, G.y + 50, 80);
    banner.rotation.set(Math.PI / 2, 0, 0); // upright, facing -y
    banner.rotateOnWorldAxis(new THREE.Vector3(0, 0, 1), -0.8); // then towards the guild shot's camera
    guildSet.add(banner);
    for (const s of [-1, 1]) {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(1.5, 1.5, 110, 6), new THREE.MeshLambertMaterial({ color: 0x3a2818 }));
      pole.rotation.x = Math.PI / 2;
      pole.position.set(G.x + 50 + s * 46, G.y + 50 - s * 46, 55);
      guildSet.add(pole);
    }
    this.guildMice = [0, 1, 2].map((i) => {
      const a = i * 2.1 + 0.6;
      const m = new Actor(this, MOUSE, 'MOUSE', 0.42).place(G.x + Math.cos(a) * 40, G.y + Math.sin(a) * 40, a + Math.PI);
      m.face = G.clone();
      m.m.root.visible = false;
      return m;
    });
    this.actors.push(...this.guildMice);
    this.guildTrophy = makeTrophy();
    this.guildTrophy.visible = false;
    this.guildTrophy.scale.setScalar(1.4);
    scene.add(this.guildTrophy);
  }

  // night sky: a gradient dome, stars, a moon and the aurora
  buildSky() {
    const scene = this.scene;
    const dome = new THREE.Mesh(new THREE.SphereGeometry(4000, 32, 16), new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      vertexShader: 'varying vec3 vP; void main() { vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `varying vec3 vP;
        void main() {
          float h = clamp(normalize(vP).z, -0.2, 1.0);
          vec3 horizon = vec3(0.05, 0.12, 0.2), top = vec3(0.005, 0.01, 0.03);
          gl_FragColor = vec4(mix(horizon, top, smoothstep(0.0, 0.55, h)), 1.0);
        }`,
    }));
    dome.rotation.x = 0;
    dome.renderOrder = -2;
    scene.add(dome);
    this.dome = dome;
    // stars
    const n = 1800, sp = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, z = 0.08 + Math.random() * 0.92;
      const r = Math.sqrt(1 - z * z);
      sp.set([Math.cos(a) * r * 3500, Math.sin(a) * r * 3500, z * 3500], i * 3);
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(sp, 3));
    this.stars = new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xdfe8ff, size: 1.6, sizeAttenuation: false, fog: false, transparent: true, opacity: 0.9 }));
    scene.add(this.stars);
    // the moon
    const moon = new THREE.Mesh(new THREE.CircleGeometry(90, 32), new THREE.MeshBasicMaterial({ color: 0xf2f0e0, fog: false }));
    moon.position.set(-1400, 1700, 1500);
    moon.lookAt(0, 0, 0);
    scene.add(moon);
    const halo = new THREE.Mesh(new THREE.CircleGeometry(260, 32), new THREE.MeshBasicMaterial({ color: 0x8aa0d0, transparent: true, opacity: 0.12, fog: false, depthWrite: false }));
    halo.position.copy(moon.position).multiplyScalar(1.01);
    halo.lookAt(0, 0, 0);
    scene.add(halo);
    // aurora borealis: rippling curtains of light
    this.auroraU = { uTime: { value: 0 } };
    const auroraMat = new THREE.ShaderMaterial({
      uniforms: this.auroraU, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false,
      vertexShader: `uniform float uTime; varying vec2 vUv;
        void main() {
          vUv = uv;
          vec3 p = position;
          p.y += sin(p.x * 0.0022 + uTime * 0.25) * 180.0 + sin(p.x * 0.006 - uTime * 0.4) * 60.0;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
        }`,
      fragmentShader: `uniform float uTime; varying vec2 vUv;
        float n(float x) { return sin(x) * 0.5 + 0.5; }
        void main() {
          float x = vUv.x * 40.0;
          float rays = n(x * 1.7 + uTime * 0.9) * n(x * 0.63 - uTime * 0.5) * n(x * 3.1 + uTime * 1.7 + sin(x));
          float bottom = smoothstep(0.0, 0.08, vUv.y);
          float fade = pow(1.0 - vUv.y, 1.6) * bottom;
          float edges = smoothstep(0.0, 0.15, vUv.x) * smoothstep(1.0, 0.85, vUv.x);
          vec3 col = mix(vec3(0.15, 1.0, 0.45), vec3(0.6, 0.25, 1.0), smoothstep(0.25, 0.9, vUv.y));
          gl_FragColor = vec4(col * (0.35 + rays * 0.9) * fade * edges, 1.0);
        }`,
    });
    this.auroras = [];
    for (const [x, y, z, rot, w] of [[0, 2200, 380, 0, 3600], [-600, 1800, 520, 0.4, 2600], [900, 2500, 300, -0.3, 2800]]) {
      const a = new THREE.Mesh(new THREE.PlaneGeometry(w, 900, 160, 1), auroraMat);
      a.position.set(x, y, z + 450);
      a.rotation.set(Math.PI / 2, 0, rot);
      scene.add(a);
      this.auroras.push(a);
    }
  }

  // the campfire the evening started around
  buildCampfire() {
    const scene = this.scene;
    const F = this.fire = V(0, -80, 0);
    const log = new THREE.MeshLambertMaterial({ color: 0x4a2e18, flatShading: true });
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      const l = new THREE.Mesh(new THREE.CylinderGeometry(2.4, 2.8, 30, 7), log);
      l.position.set(F.x + Math.cos(a) * 6, F.y + Math.sin(a) * 6, 5);
      l.rotation.set(Math.PI / 2 - 0.9, 0, a + Math.PI / 2);
      l.rotateOnWorldAxis(new THREE.Vector3(0, 0, 1), 0);
      scene.add(l);
    }
    const stone = new THREE.MeshLambertMaterial({ color: 0x5a5a60, flatShading: true });
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      const r = new THREE.Mesh(new THREE.IcosahedronGeometry(4, 0), stone);
      r.position.set(F.x + Math.cos(a) * 17, F.y + Math.sin(a) * 17, 2);
      scene.add(r);
    }
    // flames: additive cones that flicker
    this.flames = [];
    const fm = (c) => new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
    for (let i = 0; i < 7; i++) {
      const f = new THREE.Mesh(new THREE.ConeGeometry(4 + Math.random() * 3, 20 + Math.random() * 14, 7), fm(i % 3 ? 0xff7a20 : 0xffd060));
      f.rotation.x = Math.PI / 2;
      f.position.set(F.x + (Math.random() - 0.5) * 8, F.y + (Math.random() - 0.5) * 8, 12);
      f.userData.base = f.position.clone();
      f.userData.phase = Math.random() * 6;
      scene.add(f);
      this.flames.push(f);
    }
    this.fireLight = new THREE.PointLight(0xff7a28, 26000, 600, 1.8);
    this.fireLight.position.set(F.x, F.y, 30);
    scene.add(this.fireLight);
    // the guild's cauldron glows too, and rockets carry a light
    this.guildLight = new THREE.PointLight(0xff9030, 0, 400, 1.6);
    scene.add(this.guildLight);
  }

  // a roasting stick with a sausage or a marshmallow, held like a gun
  giveStick(a, food) {
    const g = new THREE.Group();
    const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.45, 38, 5), new THREE.MeshLambertMaterial({ color: 0x8a6038 }));
    stick.rotation.z = -Math.PI / 2; stick.position.x = 17;
    g.add(stick);
    let snack;
    if (food === 'sausage') {
      snack = new THREE.Mesh(new THREE.CapsuleGeometry(1.4, 7, 4, 8), new THREE.MeshPhongMaterial({ color: 0xa0402a, shininess: 60 }));
      snack.rotation.z = -Math.PI / 2;
    } else {
      snack = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 2.2, 3.6, 12), new THREE.MeshLambertMaterial({ color: 0xfff4e8 }));
      snack.rotation.z = -Math.PI / 2;
    }
    snack.position.x = 34;
    g.add(snack);
    const tip = new THREE.Object3D(); tip.position.x = 36; g.add(tip);
    g.userData.muzzle = tip;
    g.userData.snack = snack;
    a.m.weaponMount.add(g);
    a.m.weapon = g;
    a.m.weaponId = 'stick';
    a.stick = g;
  }

  dropStick(a) {
    if (!a.stick) return;
    a.m.weaponMount.remove(a.stick);
    a.m.weapon = null; a.m.weaponId = null;
    a.stick = null;
  }

  // ------------------------------------------------------------ overlay
  buildOverlay() {
    const o = document.createElement('div');
    o.id = 'intro';
    o.innerHTML = `
      <div class="ib top"></div><div class="ib bottom"></div>
      <div class="intro-captions"></div>
      <div class="intro-flash"></div>
      <div class="ic-count"></div>
      <button class="intro-skip">Skip <b>▸▸</b></button>`;
    document.body.appendChild(o);
    this.overlay = o;
    this.captions = o.querySelector('.intro-captions');
    this.flashEl = o.querySelector('.intro-flash');
    this.counter = o.querySelector('.ic-count');
    o.querySelector('.intro-skip').onclick = () => this.finish();
    this.onKey = (e) => { if (e.key === 'Escape' || e.key === 'Enter' || (this.t > LENGTH - 6 && e.key === ' ')) this.finish(); };
    window.addEventListener('keydown', this.onKey);
  }

  // an animated caption: kind = card | stamp | tag | big | logo | tomb; ms on screen
  caption(html, kind = 'card', ms = 2600, style = '') {
    const d = document.createElement('div');
    d.className = `ic ic-${kind}`;
    d.innerHTML = html;
    if (style) d.style.cssText = style;
    this.captions.appendChild(d);
    setTimeout(() => { d.classList.add('out'); setTimeout(() => d.remove(), 500); }, ms);
    return d;
  }

  // a name tag that follows an actor around the screen
  tag(actor, sub, ms = 2400, side = 1) {
    const d = this.caption(`<b>${actor.name}</b><i>${sub}</i><svg viewBox="0 0 100 40" preserveAspectRatio="none"><path d="M0 40 L30 0 L100 0"/></svg>`, 'tag', ms);
    d.classList.toggle('left', side < 0);
    this.tags = (this.tags || []).concat({ d, actor, until: this.t + ms / 1000 });
  }

  flash(strength = 1) { this.flashEl.style.transition = 'none'; this.flashEl.style.opacity = strength; requestAnimationFrame(() => { this.flashEl.style.transition = 'opacity .6s'; this.flashEl.style.opacity = 0; }); }

  // ------------------------------------------------------------ helpers
  once(key, t, fn) { if (this.t >= t && !this.fired.has(key)) { this.fired.add(key); fn(); } }
  say(key) { this.audio.narrate?.(key); }

  rocket(from, to, speed = 1100, onHit) {
    const key = 'intro' + Math.random();
    this.effects.addMissile(key, 'rocket');
    const dir = to.clone().sub(from).normalize();
    this.missiles.push({ key, pos: from.clone(), to: to.clone(), dir, speed, onHit });
    this.audio.play('rocket_fire', from.toArray());
  }

  boom(p, big = false) {
    this.effects.explosion(p.toArray(), big ? 'bfg' : 'rocket');
    this.audio.play('explode', p.toArray(), { big });
    this.shake = Math.max(this.shake, big ? 1 : 0.5);
  }

  shoot(actor) {
    fireWeapon(actor.m.weapon);
    this.effects.muzzleFlash(actor.muzzle().toArray(), 0xffc060);
  }

  // ------------------------------------------------------------ the film
  // Camera per moment: position, target, field of view, roll (Dutch angle).
  // Some shots track an actor; the standoff cuts between faces with crash
  // zooms; the rocket jump rolls the camera over with Gerald.
  shot(t) {
    const S = (t0, t1, p0, p1, l0, l1, fov0 = 40, fov1 = fov0, r0 = 0, r1 = r0) => {
      if (t < t0 || t >= t1) return null;
      const k = ease(clamp01((t - t0) / (t1 - t0)));
      return { pos: p0.clone().lerp(p1, k), look: l0.clone().lerp(l1, k), fov: fov0 + (fov1 - fov0) * k, roll: r0 + (r1 - r0) * k };
    };
    const at = (a, dx, dy, dz) => a.pos.clone().add(V(dx, dy, dz));
    const head = (a) => a.pos.clone().add(V(0, 0, 46));
    const { fox, bear, frog, rabbit, croc, owl, panda } = this;
    const G_ = this.guild;
    // the Mexican standoff: crash zooms from face to face
    if (t >= 30 && t < 34) {
      const order = [fox, croc, rabbit, bear, owl, panda, frog];
      const i = Math.floor((t - 30) / 0.55);
      const a = order[i % order.length];
      const tc = t - 30 - i * 0.55;
      const dir = V(Math.cos(a.yaw), Math.sin(a.yaw), 0);
      const side = V(-dir.y, dir.x, 0);
      return { pos: head(a).addScaledVector(dir, 120).addScaledVector(side, (i % 2 ? 30 : -30)).add(V(0, 0, 10)), look: head(a).add(V(0, 0, -12)), fov: 42 + 18 * Math.exp(-tc * 12), roll: i % 2 ? 0.1 : -0.1, cut: i };
    }
    // Gerald's rocket jump: follow him up and roll over
    if (t >= 40.2 && t < 42.6) {
      const k = clamp01((t - 40.2) / 2.4);
      return { pos: at(fox, -150 + k * 40, -120, 20 + k * 60), look: head(fox), fov: 55, roll: Math.sin(k * Math.PI) * 2.6 };
    }
    return S(0, 3, V(-360, -420, 220), V(-150, -200, 70), V(0, -80, 30), V(0, -80, 24), 42) ||
      S(3, 6.4, V(70, -215, 95), V(80, -190, 80), V(0, -80, 18), V(0, -80, 18), 42, 38, 0.05, 0) ||
      S(6.4, 7.6, V(-200, -200, 80), V(-180, -160, 70), V(0, -20, 20), V(0, 0, 20), 42) ||
      S(7.6, 12, V(90, -70, 50), V(60, -45, 34), V(0, 0, 10), V(0, 0, 10), 40, 36) ||
      // trunk shot: from the plate, up at the two of them
      S(12, 14.2, V(4, -26, 6), V(0, -34, 8), V(0, 0, 40), V(0, 0, 44), 70, 66, 0, -0.08) ||
      S(14.2, 16.2, at(fox, -80, -100, 45), at(fox, -64, -82, 45), head(fox), head(fox), 44, 38, 0.12, 0.16) ||   // push in on Gerald
      S(16.2, 18.4, at(bear, 80, -100, 45), at(bear, 64, -82, 45), head(bear), head(bear), 44, 38, -0.14, -0.18) || // and Barry
      S(18.4, 19.8, V(0, -170, 50), V(0, -190, 70), V(0, 0, 40), V(0, 0, 50), 46) ||
      S(19.8, 23.4, V(-90, -160, 30), V(-120, -200, 20), V(0, 0, 60), V(60, 40, 260), 50) ||
      S(23.4, 25.8, V(-160, -220, 80), V(-200, -270, 110), V(0, 20, 30), V(0, 20, 30), 50, 50, 0.1, 0.05) ||
      S(25.8, 28.6, V(110, -110, 40), V(-60, -130, 70), V(0, 60, 60), V(0, 60, 70), 44) ||
      S(28.6, 30, V(0, -320, 220), V(-100, -280, 160), V(0, 0, 0), V(0, 0, 20), 50) ||
      // ---- bloodbath
      S(34, 35.4, at(croc, -170, -140, 80), at(croc, -140, -120, 70), head(croc), head(croc), 50, 46, -0.1, 0) ||
      S(35.4, 37.4, at(bear, 100, -140, 50), at(bear, -60, -150, 60), head(bear), head(owl), 50, 48, 0.08, -0.08) ||
      S(37.4, 38.6, V(-40, -220, 30), V(40, -220, 40), V(0, 0, 40), V(0, 0, 40), 52) ||
      S(38.6, 40.2, at(rabbit, 150, 90, 60), at(rabbit, 120, 70, 60), head(rabbit), head(rabbit), 48, 44, 0.16, 0.08) ||
      S(42.6, 44.4, V(0, -320, 260), V(60, -300, 200), V(0, 0, 20), V(0, 0, 20), 46) ||
      S(44.4, 48, V(150, -120, 80), V(110, -95, 55), V(0, 0, 10), V(0, 0, 10), 46, 44) ||
      // the mice run off with the gold: down in the grass with them
      S(48, 50.8, V(-40, -110, 12), V(-10, -90, 10), V(0, 0, 8), V(80, 80, 12), 56, 52, 0.06, -0.04) ||
      // the guild
      S(50.8, 55.4, V(G_.x - 170, G_.y - 130, 70), V(G_.x - 110, G_.y - 150, 100), V(G_.x, G_.y, 34), V(G_.x, G_.y, 60), 46) ||
      S(55.4, 61.2, V(0, -300, 60), V(0, -520, 260), V(0, 0, 40), V(0, 0, 80), 50) ||
      // the Mouse King on the crate, from below
      S(61.2, 63.2, V(0, -40, 16), V(0, -26, 14), V(0, 60, 56), V(0, 60, 58), 46, 42, 0.08, 0.1) ||
      S(63.2, LENGTH + 1, V(0, -230, 40), V(0, -200, 36), V(0, 0, 44), V(0, 0, 44), 42);
  }

  // a kill: gibs, blood on the lens, a freeze frame with a name card
  gib(a, card, kick = [0, 0, 300]) {
    if (!a.m.root.visible) return;
    const p = a.m.root.position.toArray();
    a.m.root.updateMatrixWorld(true);
    this.effects.gib(p, a.m.colors);
    this.effects.limbGibs(a.m.detachParts(), kick, p);
    this.effects.blood(p, [0x8a0c0c, 0xa01818], 30);
    this.audio.play('gib', p);
    a.m.root.visible = false;
    a.dead = true;
    this.kills = (this.kills || 0) + 1;
    this.counter.innerHTML = `BODY COUNT <b>${this.kills}</b>`;
    this.counter.classList.add('on');
    this.splat();
    if (card) {
      this.freeze = 0.7;
      this.caption(`<b>${a.name}</b><span>${card}</span>`, 'kill', 1500);
    }
  }

  // a hit that doesn't kill: blood, a spasm, a stagger
  hit(a, from, amount = 60) {
    if (!a.m.root.visible) return;
    const p = a.m.root.position.clone().add(V(0, 0, 8));
    this.effects.blood(p.toArray(), [0x8a0c0c, 0xa01818], 10);
    a.m.hurt(amount);
    // a short stagger away from the shooter (not cumulative: a minigun
    // would otherwise slide them off the map)
    const push = a.pos.clone().sub(from).setZ(0).normalize().multiplyScalar(70);
    a.vel.set(push.x, push.y, a.vel.z);
    a.stagger = 0.12;
  }

  // blood on the lens
  splat() {
    const d = document.createElement('div');
    d.className = 'ic ic-splat';
    const x = Math.random() * 70 + 5, y = Math.random() * 50 + 15, s = 12 + Math.random() * 16;
    const blobs = Array.from({ length: 9 }, () => `<circle cx="${50 + (Math.random() - 0.5) * 70}" cy="${50 + (Math.random() - 0.5) * 70}" r="${4 + Math.random() * 14}"/>`).join('');
    d.innerHTML = `<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="26"/>${blobs}</svg>`;
    d.style.cssText = `left:${x}vw;top:${y}vh;width:${s}vw;height:${s}vw;transform:rotate(${Math.random() * 360}deg)`;
    this.captions.appendChild(d);
    setTimeout(() => { d.classList.add('out'); setTimeout(() => d.remove(), 900); }, 1300);
  }

  script(dt) {
    const T = this.t;
    const { fox, bear, frog, rabbit, croc, owl, panda } = this;
    const head = (a) => a.pos.clone().add(V(0, 0, 46));

    // --- once upon a time
    this.once('n1', 0.6, () => {
      this.say('n1');
      this.caption('ONCE UPON A TIME<small>(last Tuesday)</small>', 'card', 4800);
    });
    this.once('burn', 3.2, () => {
      const snack = this.frog.stick?.userData.snack;
      if (!snack) return;
      const f = new THREE.Mesh(new THREE.ConeGeometry(2.4, 7, 6), new THREE.MeshBasicMaterial({ color: 0xff8a20, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }));
      f.rotation.z = Math.PI; f.position.set(0, 0, 0);
      snack.add(f);
      snack.material = new THREE.MeshLambertMaterial({ color: 0x2a1a10 });
      this.burning = f;
      this.tag(this.frog, 'KEVIN · CAN\'T COOK', 2200, 1);
    });
    this.once('wander', 6.4, () => {
      for (const a of this.cast) { this.dropStick(a); a.pitch = 0; }
      rabbit.walkTo(-100, -10, 60); owl.walkTo(-70, 40, 50); panda.walkTo(95, -10, 40);
      fox.walkTo(-34, 8, 70); bear.walkTo(34, -6, 70); frog.walkTo(10, 70, 60); croc.walkTo(80, 60, 60);
      for (const a of this.cast) a.face = V(0, 0, 0);
    });

    // --- chapter one: the last nugget
    this.once('n2', 7.8, () => {
      this.say('n2');
      this.audio.play('capture', null);
      this.caption('THE LAST<br><b>NUGGET</b>', 'big', 3800);
    });
    this.godRay.material.opacity = T > 7.6 && T < 12 ? 0.18 * clamp01((T - 7.6) / 1) : Math.max(0, this.godRay.material.opacity - dt * 0.4);

    // the standoff over it
    this.once('reach', 11.6, () => { fox.walkTo(-12, 3, 45); bear.walkTo(12, -2, 45); });
    this.once('n3', 12.1, () => this.say('n3'));
    this.once('y1', 14.3, () => {
      this.audio.narrate('y1');
      this.tag(fox, '"THAT\'S MY NUGGET, YOU FUCKING CUNT!"', 2100, -1);
      fox.m.hurt(40);
    });
    this.once('y2', 16.4, () => {
      this.audio.narrate('y2');
      this.tag(bear, '"SHUT YOUR FUCKING MOUTH!"', 2000, 1);
      bear.m.hurt(40);
    });

    // --- chapter two: the package
    this.once('n4', 20, () => {
      this.say('n4');
      this.caption('INCOMING<small>1 package · wrong address</small>', 'stamp', 3000);
      this.crate.visible = true;
      this.audio.play('jumppad', null);
    });
    if (this.crate.visible && T < 23.4) {
      const k = clamp01((T - 20) / 3.4);
      this.crate.position.set(260 * (1 - k), 180 * (1 - k) + 60 * k, 900 * (1 - k) * (1 - k * 0.3) + 20);
      this.crate.rotation.set(T * 3, T * 2, T);
      if (Math.random() < 0.8) this.effects.glow.spawn({ pos: this.crate.position.toArray(), vel: [0, 0, 60], life: 0.5, size: 16, endSize: 2, color: 0xff8a30 });
      if (Math.random() < 0.6) this.effects.chunks.spawn({ pos: this.crate.position.toArray(), vel: [0, 0, 40], life: 1.4, size: 8, endSize: 22, color: 0x555555, drag: 1 });
    }
    this.once('impact', 23.4, () => {
      this.crate.position.set(0, 60, 20);
      this.crate.rotation.set(0, 0, 0.3);
      this.boom(V(0, 60, 10), true);
      this.boom(V(30, 40, 10));
      this.flash(0.9);
      this.shake = 1.4;
      fox.blast([-500, -200, 520]); bear.blast([420, -300, 480]); frog.blast([120, 500, 700]);
    });
    this.once('open', 25.8, () => {
      this.crateLid.visible = true;
      this.crateLid.position.set(0, 60, 42);
      this.lidVel = V(-60, -40, 380);
      this.audio.play('bfg', [0, 60, 40]);
      this.caption('THEY OPENED IT', 'stamp', 2400);
      for (const a of [fox, bear, frog]) a.revive();
      fox.place(-40, 10, 0); bear.place(50, 0, Math.PI); frog.place(20, 110, -Math.PI / 2);
      const ids = ['rl', 'mg', 'rg', 'sg', 'pg', 'gl', 'lg'];
      this.floaters = ids.map((id, i) => {
        const w = makeWeapon(id);
        w.scale.setScalar(1.6);
        w.position.set(0, 60, 30);
        this.scene.add(w);
        return { w, a: (i / ids.length) * Math.PI * 2 };
      });
    });
    if (this.lidVel) {
      this.lidVel.z -= 800 * dt;
      this.crateLid.position.addScaledVector(this.lidVel, dt);
      this.crateLid.rotation.x += dt * 6;
      if (this.crateLid.position.z < -30) { this.crateLid.visible = false; this.lidVel = null; }
    }
    if (this.floaters && T < 28.4) {
      const k = clamp01((T - 25.8) / 2);
      for (const f of this.floaters) {
        const a = f.a + T * 0.8;
        f.w.position.set(Math.cos(a) * 34 * k, 60 + Math.sin(a) * 34 * k, 30 + k * 50);
        f.w.rotation.set(0, 0, a + Math.PI / 2);
      }
    }

    // --- chapter three: things escalate
    this.once('ch3', 28.6, () => {
      this.say('n5');
      for (const f of this.floaters || []) this.scene.remove(f.w);
      this.floaters = null;
      const give = [[fox, 'rl'], [bear, 'mg'], [frog, 'pg'], [rabbit, 'rl'], [croc, 'sg'], [owl, 'rg'], [panda, 'gl']];
      for (const [a, id] of give) a.m.setWeapon(id);
      // the Mexican standoff: a ring, everyone aiming across it
      const ring = [fox, croc, rabbit, bear, owl, panda, frog];
      ring.forEach((a, i) => {
        const ang = (i / ring.length) * Math.PI * 2;
        a.revive();
        a.place(Math.cos(ang) * 90, Math.sin(ang) * 90, 0);
        a.face = ring[(i + 3) % ring.length].pos;
      });
    });
    this.once('sneeze', 33.4, () => {
      this.caption('<b>*ACHOO*</b>', 'stamp', 900, 'right:auto;left:40vw;top:40vh');
      frog.m.hurt(30);
    });

    // --- the bloodbath
    this.once('bb', 34, () => {
      this.shoot(panda);
      this.rocket(panda.muzzle(), head(croc), 1500, () => { this.boom(head(croc)); this.gib(croc, 'DEAD BEFORE THE MUSIC KICKED IN', [300, -200, 500]); });
      this.shoot(frog);
      this.effects.impact(head(fox).toArray(), [0, 0, 1], 0x6ad8ff, 3);
      this.hit(fox, frog.pos, 30);
    });
    // Barry's minigun: sprays the ring, then shreds the professor
    if (T > 35.4 && T < 37.4) {
      bear.firing = true;
      bear.face = owl.pos;
      if ((this.mgT = (this.mgT || 0) - dt) <= 0) {
        this.mgT = 0.07;
        this.shoot(bear);
        const from = bear.muzzle();
        const hitOwl = Math.random() < 0.55;
        const to = hitOwl ? head(owl).add(V((Math.random() - 0.5) * 16, (Math.random() - 0.5) * 16, -Math.random() * 30)) : V((Math.random() - 0.5) * 200, (Math.random() - 0.5) * 200, 0);
        this.effects.tracer(from.toArray(), to.toArray());
        if (hitOwl) this.hit(owl, bear.pos, 45); else this.effects.impact(to.toArray(), [0, 0, 1], 0xcfc4b0, 2);
        this.audio.play('mg', from.toArray());
      }
    } else bear.firing = false;
    this.once('owlDies', 37.1, () => this.gib(owl, 'TENURE REVOKED', [-200, 300, 400]));
    // rockets cross in mid air
    this.once('duel', 37.5, () => {
      this.shoot(fox); this.shoot(rabbit);
      this.rocket(fox.muzzle(), head(rabbit), 700);
      this.rocket(rabbit.muzzle(), head(fox), 700, () => this.hit(fox, rabbit.pos, 70));
    });
    this.once('rabbitHit', 38.3, () => this.hit(rabbit, fox.pos, 60));
    this.once('rabbitDies', 39.4, () => {
      this.shoot(panda);
      this.boom(head(rabbit));
      this.gib(rabbit, 'ANGER ISSUES: RESOLVED', [-200, -300, 600]);
    });
    // Gerald's rocket jump over Chonk
    this.once('rj', 40.2, () => {
      fox.pitch = 85;
      this.shoot(fox);
      this.boom(fox.pos.clone());
      fox.jump(700, panda.pos.clone().sub(fox.pos).setZ(0).multiplyScalar(0.9));
      this.slowmo = 0.3;
      this.caption('ROCKET JUMP<small>(not a real science)</small>', 'stamp', 2600);
    });
    this.once('rjFire', 40.8, () => {
      fox.pitch = 70;
      this.shoot(fox);
      this.rocket(fox.muzzle(), panda.pos.clone().setZ(20), 900, () => { this.boom(panda.pos.clone().setZ(10)); this.gib(panda, 'CHONKED', [0, 0, 700]); });
    });
    this.once('rjOff', 42, () => { this.slowmo = 1; fox.pitch = 0; });

    // the nugget pays the price: it shatters into gold
    this.once('nuggetShot', 43.2, () => {
      this.rocket(bear.muzzle(), V(0, 0, 6), 1500, (p) => {
        this.boom(p);
        this.nugget.visible = false;
        this.effects.confetti(p.toArray(), [0xe0a030, 0xffd23a, 0xfff0b0]);
        this.shatter();
      });
      this.shoot(bear);
    });
    this.once('m1', 44.3, () => {
      this.say('m1');
      for (const a of this.cast) { a.firing = false; if (!a.dead) a.face = V(0, 0, 0); }
    });
    this.once('tomb', 44.8, () => this.caption(`<b>NUGGET</b><small>${new Date().getFullYear()}</small>`, 'tomb', 2600));

    // --- the mice
    this.once('mice', 45.8, () => {
      this.mice.forEach((m, i) => {
        const a = (i / this.mice.length) * Math.PI * 2 + 0.3;
        m.m.root.visible = true;
        m.place(Math.cos(a) * 170, Math.sin(a) * 170, a + Math.PI);
        m.target = this.chunks[i % this.chunks.length];
        m.walkTo(m.target.pos.x, m.target.pos.y, 150);
      });
    });
    this.once('guildShow', 47.4, () => {
      this.guildSet.visible = true;
      for (const m of this.guildMice) m.m.root.visible = true;
    });
    this.once('m2', 48.1, () => {
      this.say('m2');
      this.tag(this.mice[0], 'THE MICE · SMALL · EVIL', 2200, 1);
    });
    // grab a chunk, run it to the guild
    for (const m of this.mice) {
      if (!m.m.root.visible) continue;
      if (m.target && !m.carry && !m.target.carrier && m.pos.distanceTo(V(m.target.pos.x, m.target.pos.y, 0)) < 10) {
        m.carry = m.target; m.target.carrier = m;
        const G = this.guild;
        const a = Math.random() * Math.PI * 2;
        m.walkTo(G.x + Math.cos(a) * 34, G.y + Math.sin(a) * 34, 260);
        this.audio.play('pickup', m.pos.toArray());
      }
      if (m.carry && !m.carry.melting && m.pos.distanceTo(this.guild) < 48) {
        m.carry.melting = 0;
        m.face = this.guild.clone();
      }
    }
    // cut to the guild: everyone who's still on the way is nearly there
    this.once('guild', 50.8, () => {
      this.say('m3');
      for (const m of this.mice) {
        if (!m.carry) { const c = this.chunks.find((k) => !k.carrier); if (c) { m.carry = c; c.carrier = m; } }
        const a = Math.random() * Math.PI * 2;
        m.place(this.guild.x + Math.cos(a) * 130, this.guild.y + Math.sin(a) * 130, a + Math.PI);
        m.walkTo(this.guild.x + Math.cos(a) * 34, this.guild.y + Math.sin(a) * 34, 200);
      }
      this.caption('THE ARENA WARS<br><b>GUILD</b><small>est. last Tuesday</small>', 'big', 3200);
    });
    this.once('trophyUp', 52.6, () => {
      this.guildTrophy.visible = true;
      this.audio.play('capture', null);
      this.effects.flash([this.guild.x, this.guild.y, 40], 0xffc83a, 30000, 300, 0.6);
      for (const m of [...this.mice, ...this.guildMice]) { m.pose = 'cheer'; m.face = this.guild.clone(); }
    });

    // --- the arena rises, everyone respawns
    this.once('arena', 55.4, () => {
      this.say('n7b');
      this.audio.play('crowd', null);
      for (const w of this.walls) w.visible = true;
      this.counter.classList.remove('on');
      this.caption('DEATH WAS<br><b>NOT PERMANENT</b>', 'stamp', 2000);
      for (const c of this.chunks) c.mesh.visible = false;
      const ring = this.cast.length;
      this.cast.forEach((a, i) => {
        a.revive();
        a.dead = false; a.firing = false; a.pose = null;
        const ang = (i / ring) * Math.PI * 2;
        a.place(Math.cos(ang) * 110, Math.sin(ang) * 110, ang + Math.PI);
        a.face = V(0, 0, 0);
      });
    });
    if (T > 55.4 && T < 58.8) {
      const k = ease(clamp01((T - 55.4) / 3));
      for (const w of this.walls) {
        w.position.z = -150 + k * 150;
        if (Math.random() < 0.3 && k < 1) this.effects.chunks.spawn({ pos: [w.position.x, w.position.y, 4], vel: [(Math.random() - 0.5) * 80, (Math.random() - 0.5) * 80, 60], life: 1.2, size: 10, endSize: 26, color: 0x9a8a70, drag: 1.5 });
      }
      this.shake = Math.max(this.shake, 0.25);
    }
    this.once('glory', 56.8, () => this.caption('FOR GLORY.', 'card', 1300));
    this.once('honour', 58.1, () => this.caption('FOR HONOUR.', 'card', 1300));
    this.once('nugget2', 59.4, () => this.caption('FOR THE GOLDEN <b>TROPHY.</b>', 'card', 1600));

    // --- the Mouse King declares the games open
    this.once('king', 61.2, () => {
      const k = this.king;
      k.m.root.visible = true;
      k.place(0, 60, 0);
      k.pos.z = 40; // on the crate
      k.face = V(0, -40, 40);
      k.pose = 'cheer';
      this.audio.narrate('m4');
      this.tag(k, 'THE MOUSE KING', 1800, 1);
    });

    // --- title
    this.once('title', 63.2, () => {
      this.say('n8');
      this.flash(1);
      this.boom(V(0, 120, 30), true);
      this.cast.forEach((a, i) => {
        const x = (i - (this.cast.length - 1) / 2) * 30;
        a.place(x, 20 + Math.abs(x) * 0.3, -Math.PI / 2 + x * 0.004);
        a.face = V(0, -230, 30);
        a.pose = i % 2 ? 'cheer' : null;
      });
      const t = makeTrophy();
      this.fox.pose = 'trophy';
      this.fox.m.setWeapon(null);
      this.fox.m.chest.add(t);
      t.scale.setScalar(0.9);
      t.position.set(4, this.fox.m.B.h - 3 - this.fox.m.chestY + 17, 0);
      t.rotation.x = -Math.PI / 2;
      this.caption('<span>BEAST</span><b>WARS</b>', 'logo', 7000);
      for (const s of [-1, 1]) this.effects.confetti([s * 90, 60, 90], [0xff8a2a, 0xffd23a, 0xffffff, 0x4aff9a, 0xff4ad8]);
    });
    this.once('title2', 65, () => {
      for (const s of [-1, 1]) this.boom(V(s * 160, 160, 40));
      this.caption('press any key', 'hint', 5000);
    });
  }

  // the nugget breaks into gold chunks that bounce across the picnic
  shatter() {
    for (const c of this.chunks) {
      c.mesh.visible = true;
      c.pos.set(0, 0, 8);
      const a = Math.random() * Math.PI * 2, sp = 80 + Math.random() * 160;
      c.vel.set(Math.cos(a) * sp, Math.sin(a) * sp, 180 + Math.random() * 220);
    }
  }

  updateGold(dt) {
    for (const c of this.chunks) {
      if (!c.mesh.visible) continue;
      if (c.melting !== undefined && c.carrier) {
        // dropped into the cauldron
        c.melting += dt;
        const k = clamp01(c.melting / 0.6);
        c.pos.lerp(V(this.guild.x, this.guild.y, 26 - k * 10), k);
        if (k >= 1) {
          c.mesh.visible = false;
          this.effects.glow.spawn({ pos: [this.guild.x, this.guild.y, 28], vel: [0, 0, 160], life: 0.6, size: 10, endSize: 0, color: 0xffa030 });
          this.audio.play('plasma_hit', [this.guild.x, this.guild.y, 28]);
          c.carrier.carry = null;
        }
      } else if (c.carrier) {
        const r = c.carrier.m.root.position;
        c.pos.set(r.x, r.y, r.z + 16);
      } else {
        c.vel.z -= 800 * dt;
        c.pos.addScaledVector(c.vel, dt);
        if (c.pos.z < 1.6) { c.pos.z = 1.6; c.vel.multiplyScalar(0.45); c.vel.z = Math.abs(c.vel.z) * 0.5; }
      }
      c.mesh.position.copy(c.pos);
      c.mesh.rotation.x += dt * 3; c.mesh.rotation.y += dt * 2;
    }
    if (this.guildTrophy.visible) {
      const k = ease(clamp01((this.t - 52.6) / 1.5));
      this.guildTrophy.position.set(this.guild.x, this.guild.y, 10 + k * 40);
      this.guildTrophy.rotation.z += dt * 1.5;
    }
    this.molten.material.emissiveIntensity = 1 + Math.sin(this.t * 7) * 0.25;
    this.guildLight.position.set(this.guild.x, this.guild.y, 40);
    this.guildLight.intensity = this.t > 47.4 ? 50000 * (0.9 + Math.random() * 0.2) : 0;
    if (Math.random() < dt * 20) this.effects.glow.spawn({ pos: [this.guild.x + (Math.random() - 0.5) * 20, this.guild.y + (Math.random() - 0.5) * 20, 26], vel: [0, 0, 50], life: 0.7, size: 3, endSize: 0, color: 0xff8a20 });
  }

  update(dt) {
    if (this.done) return;
    dt = Math.min(0.05, dt);
    // freeze frames hold everything still for a beat (real time)
    let sdt = dt * this.slowmo;
    if (this.freeze > 0) { this.freeze -= dt; sdt = 0; }
    this.t += sdt;
    this.script(sdt);
    for (const a of this.actors) {
      if (a.stagger > 0) { a.stagger -= sdt; if (a.stagger <= 0 && !a.goal) a.vel.set(0, 0, a.vel.z); }
      a.update(sdt);
    }
    this.updateGold(sdt);
    // missiles
    this.missiles = this.missiles.filter((m) => {
      m.pos.addScaledVector(m.dir, m.speed * sdt);
      this.effects.moveRocket(m.key, m.pos.toArray(), m.dir.toArray());
      if (m.pos.distanceTo(m.to) < m.speed * sdt * 1.5 + 6 || m.pos.z < 0) {
        this.effects.removeRocket(m.key);
        m.onHit?.(m.to.clone());
        return false;
      }
      return true;
    });
    this.nugget.rotation.z += sdt;
    // the campfire flickers and spits embers; the aurora ripples
    this.auroraU.uTime.value += dt;
    this.fireLight.intensity = 26000 * (0.82 + Math.random() * 0.18 + Math.sin(this.t * 13) * 0.06);
    for (const f of this.flames) {
      const k = 0.8 + Math.sin(this.t * 11 + f.userData.phase) * 0.2 + Math.random() * 0.1;
      f.scale.set(k, k, 0.7 + Math.random() * 0.5);
      f.position.x = f.userData.base.x + Math.sin(this.t * 7 + f.userData.phase) * 1.5;
    }
    if (Math.random() < dt * 30) this.effects.glow.spawn({ pos: [this.fire.x + (Math.random() - 0.5) * 10, this.fire.y + (Math.random() - 0.5) * 10, 18], vel: [(Math.random() - 0.5) * 30, (Math.random() - 0.5) * 30, 90 + Math.random() * 80], life: 1.4, size: 1.4, endSize: 0, color: 0xffa040, drag: 0.4 });
    if (this.burning) { this.burning.scale.setScalar(0.8 + Math.random() * 0.5); }
    // (rockets carry their own light: render/effects.js)
    this.halo.scale.setScalar(1 + Math.sin(this.t * 4) * 0.12);
    this.effects.update(sdt);
    // camera: shot, shake, roll; a whip-pan blur on every standoff cut
    const sh = this.shot(this.t);
    if (sh && this.t >= 19.8 && this.t < 23.4) sh.look.lerp(this.crate.position, clamp01((this.t - 20) / 0.6));
    if (sh) {
      this.shake = Math.max(0, this.shake - dt * 1.8);
      const j = this.shake * 3;
      this.cam.position.copy(sh.pos).add(V((Math.random() - 0.5) * j, (Math.random() - 0.5) * j, (Math.random() - 0.5) * j));
      this.cam.up.set(0, 0, 1);
      this.cam.lookAt(sh.look);
      if (sh.roll) this.cam.rotateZ(sh.roll);
      this.cam.fov = sh.fov;
      if (sh.cut !== undefined && sh.cut !== this.lastCut) {
        this.lastCut = sh.cut;
        const c = this.renderer.domElement;
        c.style.filter = 'blur(6px)';
        clearTimeout(this.blurT);
        this.blurT = setTimeout(() => { c.style.filter = ''; }, 70);
        this.audio.play('switch', null);
      }
    }
    const w = this.renderer.domElement.clientWidth, h = this.renderer.domElement.clientHeight;
    this.cam.aspect = w / Math.max(1, h);
    this.cam.updateProjectionMatrix();
    const fwd = new THREE.Vector3(); this.cam.getWorldDirection(fwd);
    this.audio.setListener?.(this.cam.position.toArray(), fwd.toArray());
    // name tags follow their actors
    if (this.tags) {
      this.tags = this.tags.filter((g) => {
        if (this.t > g.until + 1) return false;
        const p = g.actor.m.root.position.clone().add(V(0, 0, 28)).project(this.cam);
        g.d.style.left = `${(p.x * 0.5 + 0.5) * 100}%`;
        g.d.style.top = `${(-p.y * 0.5 + 0.5) * 100}%`;
        return true;
      });
    }
    this.dome.position.copy(this.cam.position);
    this.stars.position.copy(this.cam.position);
    this.renderer.autoClear = true;
    this.renderer.render(this.scene, this.cam);
    if (this.t >= LENGTH) this.finish();
  }

  finish() {
    if (this.done) return;
    this.done = true;
    window.removeEventListener('keydown', this.onKey);
    this.overlay.classList.add('gone');
    setTimeout(() => this.overlay.remove(), 600);
    this.effects.clear();
    this.effects.dispose(); // (its canvas textures and instance buffers: the traverse below misses those)
    for (const a of this.actors) a.m.dispose();
    this.scene.traverse((o) => { if (o.isMesh && !sharedGeometry(o.geometry)) o.geometry?.dispose(); }); // (not a gun's: every copy shares it)
    this.onDone?.(this.t >= LENGTH); // (true: watched to the end, not skipped)
  }
}
