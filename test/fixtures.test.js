// Procedural stand-ins for Quake 3 images we don't ship (server/bsp.js):
// lamps whose image is in the retail pak0 (base_light, gothic_light, ...)
// become light fixtures (a housing with a glowing lens, client/render/
// fx-world.js), pak0's light beams get a procedural falloff, and jump pads
// whose pulsing stage image is missing get a soft ring instead of flashing
// the whole pad (Wicked's pads blinked white). The BWM carries the new data
// in optional trailing sections, so older files still load.
// The real-map checks use Wicked (cpm1a) from maps/ or BEASTWARS_MAPS and
// are skipped without it (pk3s aren't in git).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureKind, FIX, parseBsp, convertBsp } from '../server/bsp.js';
import { Pk3 } from '../server/pk3.js';
import { bwmLayout } from '../shared/bwm.js';

test('fixture family from the shader name and shape', () => {
  assert.equal(fixtureKind('textures/base_light/ceil1_38_20k', 64, 64), FIX.panel);
  assert.equal(fixtureKind('textures/base_light/pjceil1_39_1k', 16, 16), FIX.panel);
  assert.equal(fixtureKind('textures/base_light/lt2_4000', 32, 32), FIX.tube);
  assert.equal(fixtureKind('textures/lun_cpm18/rust1_lt_1000', 32, 32), FIX.tube);
  // a long lamp is a tube whatever its name
  assert.equal(fixtureKind('textures/base_light/baslt4_1_2k', 32, 128), FIX.tube);
  assert.equal(fixtureKind('textures/base_light/ceil1_4', 128, 16), FIX.tube);
  assert.equal(fixtureKind('textures/base_light/proto_light', 32, 32), FIX.round);
  assert.equal(fixtureKind('models/mapobjects/spotlamp/spotlamp_l', 40, 40), FIX.round);
  assert.equal(fixtureKind('textures/gothic_light/ironcrosslt2_5000', 64, 64), FIX.cage);
  assert.equal(fixtureKind('textures/base_light/trianglelight', 48, 48), FIX.panel);
  assert.equal(fixtureKind('textures/base_light/light1red_5000', 32, 32), FIX.generic);
});

// A BWM with just glow and additive geometry, laid out as shared/bwm.js reads
// it; `extra` adds the fixture / beam sections.
function tinyBwm(extra) {
  const pad4 = (n) => (n + 3) & ~3;
  const counts = { verts: 0, glowVerts: 3, brushes: 0, planes: 0, additiveVerts: 3 };
  if (extra) Object.assign(counts, { glowFixVerts: 3, additiveFxVerts: 3 });
  const header = Buffer.from(JSON.stringify({ name: 't', counts }));
  const parts = [Buffer.from('BWM1'), Buffer.alloc(4), header, Buffer.alloc(pad4(header.length) - header.length)];
  parts[1].writeUInt32LE(header.length);
  const f32 = (a) => Buffer.from(new Float32Array(a).buffer);
  const u8 = (a) => Buffer.concat([Buffer.from(a), Buffer.alloc(pad4(a.length) - a.length)]);
  parts.push(f32([0, 0, 0, 1, 0, 0, 0, 1, 0]), u8([255, 200, 100, 255, 200, 100, 255, 200, 100])); // glow
  parts.push(f32([0, 0, 0, 0, 0, 1, 1, 0, 1]), u8([9, 9, 9, 9, 9, 9, 9, 9, 9])); // additive
  if (extra) {
    parts.push(f32([0, 0, 32, 128, 1, 0, 32, 128, 0, 1, 32, 128]), u8([90, 90, 95, FIX.tube, 90, 90, 95, FIX.tube, 90, 90, 95, FIX.tube]));
    parts.push(f32([0, 0, 1, 40, 1, 0, 1, 40, 0, 1, 1, 40]));
  }
  const b = Buffer.concat(parts);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.length);
}

test('BWM: fixture and beam sections load, and files without them still do', () => {
  const old = bwmLayout(tinyBwm(false)).mesh;
  assert.equal(old.glowFixUVs, null);
  assert.equal(old.glowFix, null);
  assert.equal(old.additiveFx, null);
  assert.equal(old.additiveColors[0], 9);
  const m = bwmLayout(tinyBwm(true)).mesh;
  assert.deepEqual([...m.glowFixUVs.slice(4, 8)], [1, 0, 32, 128]);
  assert.deepEqual([...m.glowFix.slice(0, 4)], [90, 90, 95, FIX.tube]);
  assert.deepEqual([...m.additiveFx.slice(8, 12)], [0, 1, 1, 40]);
});

// ------------------------------------------------------------ Wicked

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
function wicked() {
  const dirs = [path.join(ROOT, 'maps'), ...(process.env.BEASTWARS_MAPS ? process.env.BEASTWARS_MAPS.split(path.delimiter) : [])];
  for (const d of dirs) {
    const f = path.join(d, 'cpm1a.pk3');
    if (fs.existsSync(f)) {
      const pak = new Pk3(f);
      return { bsp: parseBsp(pak.read('maps/cpm1a.bsp')), conv: convertBsp(parseBsp(pak.read('maps/cpm1a.bsp')), [pak], { name: 'cpm1a' }) };
    }
  }
  return null;
}
const W = wicked();

test('Wicked: pak0 lamps are fixtures, beams procedural, lamp housings not lamps', { skip: !W && 'no cpm1a.pk3' }, () => {
  const m = W.conv.mesh;
  const n = m.glowPositions.length / 3;
  assert.equal(m.glowFixUVs.length, n * 4);
  assert.equal(m.glowFix.length, n * 4);
  const kinds = new Set();
  for (let i = 3; i < m.glowFix.length; i += 4) kinds.add(m.glowFix[i]);
  // baslt4_1 strips (tubes), pjceil panels, proto_light (round); the decker
  // strips have their images: plain glow bands (0)
  for (const k of [FIX.none, FIX.panel, FIX.tube, FIX.round]) assert.ok(kinds.has(k), `fixture kind ${k}`);
  // the housing is a lit metal colour, well below the lens
  for (let i = 0; i < m.glowFix.length; i += 4) if (m.glowFix[i + 3]) assert.ok(m.glowFix[i] < 200, 'housing is not lamp-bright');
  // sfx/beam (flat quads) and the spotlamp cones: procedural beams
  const beams = new Set();
  for (let i = 2; i < m.additiveFx.length; i += 4) beams.add(m.additiveFx[i]);
  assert.ok(beams.has(1) && beams.has(2), `beam kinds ${[...beams]}`);
  // the spotlamp's body is metal, only its lens glows: no glow vertex sits on
  // a corner of the body that isn't also one of the lens's
  const key = (i) => [0, 1, 2].map((k) => Math.round(W.bsp.verts.xyz[i * 3 + k])).join();
  const cornersOf = (re) => {
    const out = new Set();
    for (const s of W.bsp.surfaces) if (re.test(W.bsp.shaders[s.shader].name)) for (let v = s.firstVert; v < s.firstVert + s.numVerts; v++) out.add(key(v));
    return out;
  };
  const body = cornersOf(/spotlamp\/spotlamp$/i), lens = cornersOf(/spotlamp\/spotlamp_l$/i);
  assert.ok(body.size && lens.size, 'the map has spotlamps');
  const glow = new Set();
  for (let i = 0; i < n; i++) glow.add([0, 1, 2].map((k) => Math.round(m.glowPositions[i * 3 + k])).join());
  for (const c of body) if (!lens.has(c)) assert.ok(!glow.has(c), `spotlamp body corner ${c} glows`);
});

test('Wicked: jump pads get a soft ring, not a whole-pad square-wave flash', { skip: !W && 'no cpm1a.pk3' }, () => {
  const pads = (W.conv.meta.anims || []).filter((a) => /_bounce$/.test(a.shader));
  assert.ok(pads.length >= 2, 'both pad shaders animate');
  for (const a of pads) {
    assert.ok(a.pad > 30 && a.pad < 70, `ring radius ${a.pad}`);
    assert.notEqual(a.wave?.func, 'square', 'no strobe');
    assert.ok(a.center && a.axis, 'centred on the pad texture');
    // coloured (amber or a light's colour), not white
    assert.ok(Math.max(...a.color) - Math.min(...a.color) > 0.2, `pad colour ${a.color}`);
  }
});
