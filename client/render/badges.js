// Badges over a player's head: one icon per powerup they carry (the HUD's
// own icons, in the powerup's colour), plus a red cross for health over 100
// and a gold shield for armor over 100. Sprites, so they always face the
// camera; depth tested, so walls still hide them.
import * as THREE from 'three';
import { ICONS, WEAPON_ICONS } from '../ui/icons.js';

const textures = new Map();
function iconTexture(icon, color) {
  const key = `${icon}|${color}`;
  let tex = textures.get(key);
  if (tex) return tex;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  textures.set(key, tex);
  const hex = '#' + color.toString(16).padStart(6, '0');
  const g = c.getContext('2d');
  // a dark disc with a coloured ring, the icon in the middle
  g.fillStyle = 'rgba(10,8,7,0.72)';
  g.beginPath(); g.arc(64, 64, 58, 0, Math.PI * 2); g.fill();
  g.lineWidth = 8; g.strokeStyle = hex;
  g.beginPath(); g.arc(64, 64, 54, 0, Math.PI * 2); g.stroke();
  // ('w:rg': a weapon's silhouette, the best accuracy with it: accuracy.js)
  const wide = icon.startsWith('w:');
  const [w, h] = wide ? [92, 35] : [72, 72];
  const svg = (wide ? WEAPON_ICONS[icon.slice(2)] : ICONS[icon])
    .replace('<svg ', `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" `)
    .replaceAll('currentColor', hex);
  const img = new Image();
  img.onload = () => { g.drawImage(img, 64 - w / 2, 64 - h / 2, w, h); tex.needsUpdate = true; };
  img.src = 'data:image/svg+xml,' + encodeURIComponent(svg);
  return tex;
}

const _right = new THREE.Vector3();

export class Badges {
  constructor(scene) {
    this.group = new THREE.Group();
    this.sprites = [];
    this.key = '';
    scene.add(this.group);
  }

  // list: [{ icon, color }], at a player origin, for a camera; top: the
  // head's height over the origin (beasts' proportions differ)
  set(list, origin, camera, time, top = 34) {
    const key = list.map((b) => b.icon).join();
    if (key !== this.key) {
      this.key = key;
      while (this.sprites.length < list.length) {
        const s = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthWrite: false, fog: false }));
        s.scale.set(10, 10, 1);
        this.group.add(s);
        this.sprites.push(s);
      }
      this.sprites.forEach((s, i) => {
        s.visible = i < list.length;
        if (s.visible) { s.material.map = iconTexture(list[i].icon, list[i].color); s.material.needsUpdate = true; }
      });
    }
    this.group.visible = list.length > 0;
    if (!list.length) return;
    // a row above the head, across the view, bobbing gently
    _right.setFromMatrixColumn(camera.matrixWorld, 0);
    const n = list.length;
    for (let i = 0; i < n; i++) {
      const off = (i - (n - 1) / 2) * 11;
      this.sprites[i].position.set(origin[0] + _right.x * off, origin[1] + _right.y * off, origin[2] + Math.max(40, top + 14) + Math.sin(time * 3 + i) * 1.5);
    }
  }

  hide() { this.group.visible = false; }

  dispose() { this.group.parent?.remove(this.group); for (const s of this.sprites) s.material.dispose(); }
}
