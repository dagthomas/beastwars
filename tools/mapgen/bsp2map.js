// Decompiles a Quake 3 BSP back to an editable .map for study: every world
// and brush-model brush (from its planes), patches (patchDef2 from their
// control points) and all point entities.
//
//   node tools/mapgen/bsp2map.js <pk3> <mapname> <out.map>
import fs from 'node:fs';
import { Pk3 } from '../../server/pk3.js';
import { parseBsp } from '../../server/bsp.js';

const [pk3, name, out] = process.argv.slice(2);
const b = parseBsp(new Pk3(pk3).read(`maps/${name}.bsp`));

const f = (v) => (Math.abs(v - Math.round(v)) < 1e-3 ? String(Math.round(v)) : v.toFixed(3));
const cross = (a, c) => [a[1] * c[2] - a[2] * c[1], a[2] * c[0] - a[0] * c[2], a[0] * c[1] - a[1] * c[0]];
const norm = (a) => { const l = Math.hypot(...a); return a.map((x) => x / l); };

// three points on the plane n.x = d, wound so q3map's PlaneFromPoints gives n:
// normal = (p0 - p1) x (p2 - p1)
function planePoints([nx, ny, nz, d]) {
  const n = [nx, ny, nz];
  const ref = Math.abs(nz) > 0.9 ? [1, 0, 0] : [0, 0, 1];
  const u = norm(cross(ref, n)), v = cross(n, u); // u x v = n
  const p1 = n.map((x) => x * d);
  const s = 128;
  const p0 = p1.map((x, i) => x + u[i] * s), p2 = p1.map((x, i) => x + v[i] * s);
  return [p0, p1, p2].map((p) => `( ${p.map(f).join(' ')} )`).join(' ');
}

function brushText(bi) {
  const br = b.brushes[bi];
  const lines = ['{'];
  for (let k = 0; k < br.numSides; k++) {
    const side = b.sides[br.firstSide + k];
    const sh = b.shaders[side.shader]?.name || b.shaders[br.shader]?.name || 'common/caulk';
    lines.push(`${planePoints(b.planes[side.plane])} ${sh.replace(/^textures\//, '')} 0 0 0 0.5 0.5 0 0 0`);
  }
  lines.push('}');
  return lines.join('\n');
}

function patchText(s) {
  const sh = b.shaders[s.shader].name.replace(/^textures\//, '');
  const v = b.verts;
  const rows = [];
  for (let i = 0; i < s.patchWidth; i++) {
    const cols = [];
    for (let j = 0; j < s.patchHeight; j++) {
      const k = s.firstVert + j * s.patchWidth + i;
      cols.push(`( ${f(v.xyz[k * 3])} ${f(v.xyz[k * 3 + 1])} ${f(v.xyz[k * 3 + 2])} ${f(v.st[k * 2])} ${f(v.st[k * 2 + 1])} )`);
    }
    rows.push(`( ${cols.join(' ')} )`);
  }
  return `{\npatchDef2\n{\n${sh}\n( ${s.patchWidth} ${s.patchHeight} 0 0 0 )\n(\n${rows.join('\n')}\n)\n}\n}`;
}

const outText = [];
b.entities.forEach((e, ei) => {
  const keys = Object.entries(e).filter(([k]) => k !== 'model').map(([k, val]) => `"${k}" "${val}"`);
  const parts = [`// entity ${ei}`, '{', ...keys];
  const mi = ei === 0 ? 0 : e.model?.startsWith('*') ? +e.model.slice(1) : -1;
  if (mi >= 0) {
    const m = b.models[mi];
    for (let k = 0; k < m.numBrushes; k++) parts.push(brushText(m.firstBrush + k));
    for (let k = 0; k < m.numSurfaces; k++) {
      const s = b.surfaces[m.firstSurface + k];
      if (s.type === 2 && s.patchWidth && s.patchHeight) parts.push(patchText(s));
    }
  }
  parts.push('}');
  outText.push(parts.join('\n'));
});
fs.writeFileSync(out, outText.join('\n'));
console.log(out, `${b.models[0].numBrushes} world brushes, ${b.surfaces.filter((s) => s.type === 2).length} patches, ${b.entities.length} entities`);
