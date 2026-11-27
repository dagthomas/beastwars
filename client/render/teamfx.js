// Team visuals: CTF flags (a pole with a waving cloth over a glowing base
// ring; carried on the carrier's back, or lying where it was dropped) and a
// small team-coloured diamond floating over every player in team modes.
import * as THREE from 'three';

const COLOR = { red: 0xff3b30, blue: 0x2f7bff };

function makeFlag(team) {
  const g = new THREE.Group();
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.7, 60, 6), new THREE.MeshLambertMaterial({ color: 0xc8ccd4, flatShading: true }));
  pole.rotation.x = Math.PI / 2; pole.position.z = 30;
  g.add(pole);
  const knob = new THREE.Mesh(new THREE.IcosahedronGeometry(1.8, 0), new THREE.MeshLambertMaterial({ color: 0xffd060, emissive: 0x805010, flatShading: true }));
  knob.position.z = 61;
  g.add(knob);
  const clothGeo = new THREE.PlaneGeometry(24, 15, 8, 4);
  clothGeo.rotateX(Math.PI / 2);          // hang in the x/z plane
  clothGeo.translate(12, 0, 50);          // off the top of the pole
  const cloth = new THREE.Mesh(clothGeo, new THREE.MeshLambertMaterial({ color: COLOR[team], emissive: COLOR[team], emissiveIntensity: 0.35, side: THREE.DoubleSide, flatShading: true }));
  g.add(cloth);
  const base = clothGeo.attributes.position.array.slice();
  g.userData = { cloth, base };
  return g;
}

function makeBase(team) {
  const ring = new THREE.Mesh(new THREE.RingGeometry(20, 26, 32), new THREE.MeshBasicMaterial({ color: COLOR[team], transparent: true, opacity: 0.55, side: THREE.DoubleSide, forceSinglePass: true, depthWrite: false, fog: false }));
  const glow = new THREE.Mesh(new THREE.CircleGeometry(20, 32), new THREE.MeshBasicMaterial({ color: COLOR[team], transparent: true, opacity: 0.12, side: THREE.DoubleSide, forceSinglePass: true, depthWrite: false, fog: false }));
  const g = new THREE.Group();
  g.add(ring, glow);
  return g;
}

export class TeamFx {
  constructor(scene) {
    this.scene = scene;
    this.group = new THREE.Group();
    scene.add(this.group);
    this.flags = {};
    this.bases = {};
    for (const t of ['red', 'blue']) {
      this.flags[t] = makeFlag(t);
      this.bases[t] = makeBase(t);
      this.flags[t].visible = this.bases[t].visible = false;
      this.group.add(this.flags[t], this.bases[t]);
    }
    this.markers = new Map();
    this.markerGeo = new THREE.OctahedronGeometry(3.2, 0);
    this.markerMat = {
      red: new THREE.MeshBasicMaterial({ color: COLOR.red, fog: false }),
      blue: new THREE.MeshBasicMaterial({ color: COLOR.blue, fog: false }),
    };
  }

  // flags: server flag info [{t, s, c, p, b}]; players: the game's player map
  update(dt, time, { flags, players, myId, teamMode }) {
    for (const t of ['red', 'blue']) {
      const info = flags?.find((f) => f.t === t);
      const flag = this.flags[t], base = this.bases[t];
      flag.visible = base.visible = !!info;
      if (!info) continue;
      base.position.set(info.b[0], info.b[1], info.b[2] - 23);
      base.children[0].material.opacity = 0.4 + 0.2 * Math.sin(time * 3);
      if (info.s === 'taken') {
        const c = players.get(info.c);
        if (!c || info.c === myId || !c.render || c.render.d) { flag.visible = false; continue; }
        // on the carrier's back, leaning back
        const yaw = THREE.MathUtils.degToRad(c.render.a[1]);
        flag.position.set(c.render.o[0] - Math.cos(yaw) * 10, c.render.o[1] - Math.sin(yaw) * 10, c.render.o[2] - 14);
        flag.rotation.set(0, -0.35, yaw + Math.PI);
      } else {
        flag.position.set(info.p[0], info.p[1], info.p[2] - 24);
        flag.rotation.set(info.s === 'dropped' ? 1.2 : 0, 0, time * (info.s === 'dropped' ? 0 : 0.4));
      }
      // wave the cloth
      const pos = flag.userData.cloth.geometry.attributes.position;
      const b = flag.userData.base;
      for (let i = 0; i < pos.count; i++) {
        const x = b[i * 3] ;
        const along = Math.max(0, x) / 24;
        pos.array[i * 3 + 1] = b[i * 3 + 1] + Math.sin(x * 0.35 - time * 7 + (t === 'red' ? 0 : 1.5)) * 2.4 * along;
      }
      pos.needsUpdate = true;
    }
    // team markers over heads
    const seen = new Set();
    if (teamMode) {
      for (const p of players.values()) {
        if (p.id === myId || !p.model?.root.visible || p.render?.d || !this.markerMat[p.team]) continue;
        let m = this.markers.get(p.id);
        if (!m) { m = new THREE.Mesh(this.markerGeo, this.markerMat[p.team]); this.group.add(m); this.markers.set(p.id, m); }
        m.material = this.markerMat[p.team];
        m.position.set(p.render.o[0], p.render.o[1], p.render.o[2] + 52 + Math.sin(time * 3 + p.id) * 1.5);
        m.rotation.z = time * 2;
        m.visible = true;
        seen.add(p.id);
      }
    }
    for (const [id, m] of this.markers) if (!seen.has(id)) m.visible = false;
  }
}
