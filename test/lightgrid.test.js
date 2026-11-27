// Q3 light grid sampling (client/render/lightgrid.js) against hand-made
// grids: ioq3's colour shift, trilinear blending, skipped wall cells and the
// direction bytes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { LightGrid } from '../client/render/lightgrid.js';

const near = (a, b, eps = 1e-3) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

// 2x1x1 grid, 64 units apart, origin 0: cell bytes [ambient rgb, directed rgb, lng, lat]
function grid(cells, dims = [2, 1, 1]) {
  const data = new Uint8Array(cells.length * 8);
  cells.forEach((c, i) => data.set(c, i * 8));
  return new LightGrid({ origin: [0, 0, 0], size: [64, 64, 128], dims }, data);
}

test('light grid: colour shift and trilinear blend', () => {
  // ambient 40 -> 40 * 4 / 255; directed 200 red -> overbright, scaled back to 1
  const g = grid([[40, 40, 40, 200, 100, 0, 0, 0], [20, 20, 20, 0, 0, 0, 0, 0]]);
  const at0 = g.sample([0, 0, 0]);
  near(at0.ambient[0], 160 / 255);
  near(at0.directed[0], 1); near(at0.directed[1], 0.5); near(at0.directed[2], 0);
  const mid = g.sample([32, 0, 0]);
  near(mid.ambient[0], (160 + 80) / 2 / 255);
  near(mid.directed[0], 0.5);
  // clamped to the grid outside it
  near(g.sample([-500, 0, 0]).ambient[0], 160 / 255);
});

test('light grid: cells inside walls are skipped, the rest renormalised', () => {
  const g = grid([[50, 25, 0, 0, 0, 0, 0, 0], [0, 0, 0, 255, 255, 255, 0, 0]]);
  const s = g.sample([48, 0, 0]); // mostly in the wall cell: only the lit one counts
  near(s.ambient[0], 200 / 255); near(s.ambient[1], 100 / 255);
  assert.equal(grid([[0, 0, 0, 0, 0, 0, 0, 0]], [1, 1, 1]).sample([0, 0, 0]), null);
});

test('light grid: direction bytes (6: angle from +z, 7: around z)', () => {
  const dir = (lng, lat) => grid([[10, 10, 10, 100, 100, 100, lng, lat]], [1, 1, 1]).sample([0, 0, 0]).dir;
  const up = dir(0, 0);
  near(up[2], 1);
  const east = dir(64, 0); // 90 degrees from +z, around z 0: +x
  near(east[0], 1); near(east[2], 0);
  const north = dir(64, 64); // around z 90 degrees: +y
  near(north[1], 1);
  const down = dir(128, 0);
  near(down[2], -1);
});
