// Simple items (Pro, like Quake 3's cg_simpleItems): every pickup on the
// map drawn as a flat icon that faces the camera instead of its model.
// One instanced quad mesh for the whole map (one draw), its icons the HUD's
// (ui/icons.js) drawn once into a transparent atlas in each item's colour
// with a dark outline. No spin, no lights, no shells or beams; it bobs with
// the item and folds away while the item is taken or out of sight.
import * as THREE from 'three';
import { itemIcon } from '../ui/icons.js';

const CELL = 128, COLS = 8;
// world size of each kind's icon (units)
const sizeOf = (def) => {
  if (def.kind === 'weapon') return 34;
  if (def.kind === 'ammo') return 15;
  if (def.kind === 'powerup') return 30;
  if (def.kind === 'health') return def.amount === 100 ? 28 : def.amount >= 50 ? 22 : def.amount >= 25 ? 18 : 12;
  if (def.kind === 'armor') return def.amount === 5 ? 12 : 26;
  return 18;
};

// the colour of its model (world.js: healthModel / armorModel), else the item's
const ARMOR_COL = { 5: 0x60c060, 25: 0x60c060, 50: 0xf0c020, 100: 0xe0302a };
const HEALTH_COL = { 5: 0x6aff6a, 25: 0xffe040, 50: 0xff9a30, 100: 0x40a0ff };
const iconColor = (def, fallback) => (def.kind === 'armor' ? ARMOR_COL[def.amount] : def.kind === 'health' ? HEALTH_COL[def.amount] : null) ?? fallback;

export class SimpleItems {
  // views: WorldView.itemViews ({ type, def, color, origin, holder, group })
  constructor(parent, views) {
    this.views = views;
    const keys = [...new Set(views.map((v) => v.type))];
    const rows = Math.max(1, Math.ceil(keys.length / COLS));
    const canvas = document.createElement('canvas');
    canvas.width = CELL * COLS; canvas.height = CELL * rows;
    this.tex = new THREE.CanvasTexture(canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace; // (the output pass encodes it back: true colours)
    this.tex.generateMipmaps = true;
    this.tex.minFilter = THREE.LinearMipmapLinearFilter;
    const cellOf = new Map();
    keys.forEach((k, i) => {
      const c = i % COLS, r = Math.floor(i / COLS);
      cellOf.set(k, [c / COLS, 1 - (r + 1) / rows, (c + 1) / COLS, 1 - r / rows]);
      this.draw(canvas, k, views.find((v) => v.type === k), c * CELL, r * CELL);
    });

    const n = views.length;
    const base = new THREE.PlaneGeometry(1, 1);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = base.index;
    geo.setAttribute('position', base.getAttribute('position'));
    geo.setAttribute('uv', base.getAttribute('uv'));
    this.pos = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3);
    this.shown = new THREE.InstancedBufferAttribute(new Float32Array(n), 1);
    const cell = new Float32Array(n * 4), size = new Float32Array(n);
    views.forEach((v, i) => {
      cell.set(cellOf.get(v.type), i * 4);
      size[i] = sizeOf(v.def);
      this.pos.setXYZ(i, v.origin[0], v.origin[1], v.origin[2]);
    });
    geo.setAttribute('iPos', this.pos);
    geo.setAttribute('iShown', this.shown);
    geo.setAttribute('iCell', new THREE.InstancedBufferAttribute(cell, 4));
    geo.setAttribute('iSize', new THREE.InstancedBufferAttribute(size, 1));
    geo.instanceCount = n;
    this.pos.setUsage(THREE.DynamicDrawUsage);
    this.shown.setUsage(THREE.DynamicDrawUsage);
    const mat = new THREE.ShaderMaterial({
      uniforms: { map: { value: this.tex } },
      vertexShader: `
        attribute vec3 iPos; attribute vec4 iCell; attribute float iSize; attribute float iShown;
        varying vec2 vUv;
        void main() {
          vUv = mix(iCell.xy, iCell.zw, uv);
          vec4 mv = viewMatrix * vec4(iPos, 1.0);
          mv.xy += position.xy * iSize * iShown; // (taken: folded to a point)
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        uniform sampler2D map;
        varying vec2 vUv;
        void main() {
          vec4 c = texture2D(map, vUv);
          if (c.a < 0.35) discard; // (cut out: no sorting, writes depth)
          gl_FragColor = vec4(c.rgb, 1.0);
        }`,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.name = 'simpleItems';
    parent.add(this.mesh);
  }

  // an icon in its item's colour with a dark outline, into its atlas cell
  draw(canvas, type, view, x, y) {
    const col = '#' + new THREE.Color().setHex(iconColor(view.def, view.color ?? 0xffd060), THREE.SRGBColorSpace).getHexString(THREE.SRGBColorSpace);
    const wide = type.startsWith('weapon_');
    const w = CELL - 16, h = wide ? Math.round(w * 24 / 64) : w;
    const svg = itemIcon(type).replace('<svg ', `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" `).replaceAll('currentColor', col);
    const img = new Image();
    img.onload = () => {
      const g = canvas.getContext('2d');
      const dx = x + (CELL - w) / 2, dy = y + (CELL - h) / 2;
      g.save();
      g.shadowColor = 'rgba(0,0,0,0.95)';
      g.shadowBlur = 6;
      for (let i = 0; i < 3; i++) g.drawImage(img, dx, dy, w, h); // (the outline builds up)
      g.restore();
      this.tex.needsUpdate = true;
    };
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  // each frame: where each item bobs, and whether it's there to see
  update() {
    const P = this.pos.array, S = this.shown.array;
    for (let i = 0; i < this.views.length; i++) {
      const v = this.views[i];
      S[i] = v.holder.visible && v.group.visible ? 1 : 0;
      P[i * 3 + 2] = v.group.position.z;
    }
    this.pos.needsUpdate = true;
    this.shown.needsUpdate = true;
  }

  dispose() {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.tex.dispose();
  }
}
