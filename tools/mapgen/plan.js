// Top-down plan of an arena model, one panel per level: walkable floor
// coloured by height (dark = low, bright = high), solid black, sky tinted
// blue, details grey, and markers for items (weapons red, armor/health
// green, spawns white, pads cyan, teleporters magenta).
//
//   node tools/mapgen/plan.js <name> <out.png> [z levels, default 0,192,384]
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CELL } from './lib.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const [name, out, levelsArg] = process.argv.slice(2);
const { default: make } = await import(pathToFileURL(path.join(here, 'maps', `${name}.js`)).href);
const a = make();
const levels = (levelsArg || '0,192,384').split(',').map(Number);
const [bx0, by0, bx1, by1] = a.bounds;
const S = 6; // pixels per cell
const W = ((bx1 - bx0) / CELL) * S, H = ((by1 - by0) / CELL) * S;
const PW = W * levels.length + 8 * (levels.length - 1);
const img = Buffer.alloc(PW * H * 3, 24);
const px = (x, y, c) => { if (x >= 0 && y >= 0 && x < PW && y < H) img.set(c, (y * PW + x) * 3); };
const zs = a.extra.filter((o) => o.mins && o.type !== 'create_jump_pad' && o.type !== 'create_teleporter');

// the colour of the cell at (wx, wy) on level L: the floor's height, a drop
// below the level, stairs or another solid
function cellColour(wx, wy, L) {
  const z = L + 40;
  const spans = a.cols.get(Math.floor(wx / CELL) * 100003 + Math.floor(wy / CELL)) || [];
  const sp = spans.find(([s, e]) => z > s && z < e);
  if (!sp) return [0, 0, 0];
  const f = Math.max(0, Math.min(1, (sp[0] - L + 192) / 384));
  const sky = sp[1] >= a.zTop;
  let c = [Math.round(60 + 150 * f), Math.round(60 + 150 * f), Math.round(50 + 120 * f + (sky ? 60 : 0))];
  if (sp[0] < L - 8) c = [70, 30, 30]; // a drop below this level
  const d = zs.find((o) => wx > o.mins[0] && wx < o.maxs[0] && wy > o.mins[1] && wy < o.maxs[1] && o.maxs[2] > L - 8 && o.mins[2] < L + 120);
  if (d) c = d.type === 'create_stairs' || d.type === 'create_wedge' ? [150, 120, 60] : [110, 110, 110];
  return c;
}

// the pads, teleporters, weapons, items and spawns near level L, as dots
function markExtras(L, mark) {
  for (const o of a.extra) {
    if (o.type === 'create_jump_pad' && Math.abs(o.mins[2] - L) < 100) { mark((o.mins[0] + o.maxs[0]) / 2, (o.mins[1] + o.maxs[1]) / 2, [0, 255, 255], 4); mark(o.apex[0], o.apex[1], [0, 140, 140], 2); }
    if (o.type === 'create_teleporter' && Math.abs(o.mins[2] - L) < 100) mark((o.mins[0] + o.maxs[0]) / 2, (o.mins[1] + o.maxs[1]) / 2, [255, 0, 255], 4);
    if (o.type === 'create_teleporter' && Math.abs(o.destination[2] - L) < 100) mark(o.destination[0], o.destination[1], [140, 0, 140], 2);
    if (o.type !== 'create_entity' || !o.origin || Math.abs(o.origin[2] - 16 - L) > 100 && Math.abs(o.origin[2] - 24 - L) > 100) continue;
    const c = o.classname;
    const col = c.startsWith('weapon') ? [255, 40, 40] : c.startsWith('info_player') ? [255, 255, 255] : c.startsWith('item') ? [40, 255, 40] : c.startsWith('ammo') ? [255, 160, 0] : null;
    if (col) mark(o.origin[0], o.origin[1], col, c === 'item_armor_shard' || c === 'item_health_small' ? 1 : 3);
  }
}

levels.forEach((L, li) => {
  const ox = li * (W + 8);
  for (let i = 0; i < W / S; i++) {
    for (let j = 0; j < H / S; j++) {
      const c = cellColour(bx0 + i * CELL + CELL / 2, by0 + j * CELL + CELL / 2, L);
      for (let u = 0; u < S; u++) for (let v = 0; v < S; v++) px(ox + i * S + u, H - 1 - (j * S + v), c);
    }
  }
  markExtras(L, (x, y, col, r = 3) => {
    const cx = ox + ((x - bx0) / CELL) * S, cy = H - 1 - ((y - by0) / CELL) * S;
    for (let u = -r; u <= r; u++) for (let v = -r; v <= r; v++) px(Math.round(cx + u), Math.round(cy + v), col);
  });
});

// PNG
const raw = Buffer.alloc((PW * 3 + 1) * H);
for (let y = 0; y < H; y++) img.copy(raw, y * (PW * 3 + 1) + 1, y * PW * 3, (y + 1) * PW * 3);
const chunk = (t, d) => { const b = Buffer.alloc(8 + d.length + 4); b.writeUInt32BE(d.length, 0); b.write(t, 4, 'latin1'); d.copy(b, 8); b.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(t, 'latin1'), d])), 8 + d.length); return b; };
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(PW, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 2;
fs.writeFileSync(out, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
console.log(out, `${PW}x${H}`);
