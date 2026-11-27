// BeastWars1on1_3 "Skywalk": a compact Aerowalk-style knot around a small
// sky-lit void. Heights:
//   h0   0  the void bottom (SG, the pad, the elevator, a teleporter up), the tunnel
//   h1  64  the Mega nook (amber; a YA round the tunnel corner)
//   h2 136  south walkway, east walkway, east room (RL, YA)
//   h3 208  west ledge (LG), north-west room
//   h4 304  north balcony (RG), north corridor (RL), south deck
//   h5 368  the Red Armor bridge over the void: up from the deck, off by dropping
import { Arena } from '../lib.js';

const h0 = 0, h1 = 64, h2 = 136, h3 = 208, h4 = 304, h5 = 368, TOP = 768;

export default function make() {
  const a = new Arena({
    name: 'beastwars1on1_3', title: 'BeastWars1on1_3: Skywalk',
    bounds: [-800, -640, 800, 640], zMin: -32, zTop: TOP,
    sky: 'skies/pj_dm10sky',
    worldspawn: { ambient: '12', _color: '0.85 0.9 1' },
    theme: {
      floor: 'base_floor/tilefloor7', step: 'base_floor/clang_floor2', wall: 'base_wall/atech2_c', wall2: 'base_wall/bluemetal2',
      ceiling: 'base_trim/dark_tin2', trim: 'base_trim/pewter_shiney', base: 'base_trim/dark_tin2', rib: 'base_trim/pewter_shiney',
      edge: 'dsi/cretetrimlight2', strip: 'dsi/cretetrimlight2', pillar: 'base_support/x_support2', talus: 'base_wall/bluemetal2',
      lamp: 'base_light/ceil1_30', wallLamp: 'base_light/light1blue', pad: 'sfx2/blue_jumpad', padBase: 'base_trim/dark_tin2',
      tele: 'cosmo_sfx/teleporter', ramp: 'base_floor/clang_floor2', pipe: 'base_trim/pewter_shiney', lift: 'base_floor/clanggrate',
      lampColor: [0.75, 0.85, 1], padLight: [0.3, 0.7, 1], teleLight: [0.7, 0.4, 1],
    },
  });
  a.lampLight = 170;

  // ---- skyline and wall bands
  a.carve(-800, -640, 576, 800, 640, TOP).zone(-800, -640, 576, 800, 640, TOP, { floor: 'base_floor/clang_floor3b', wall: 'base_wall/atech3_a' });
  for (const L of [h0, h2, h4]) {
    a.band(L, L + 56, { wall: 'base_wall/bluemetal2' });
    a.band(L + 56, L + 64, { wall: 'base_trim/dark_tin2' });
  }

  // ---- the void (h0 -> sky)
  a.carve(-224, -192, h0, 224, 192, TOP);
  a.zone(-224, -192, h0, 224, 192, h0 + 1, { floor: 'base_floor/metaltechfloor01final' });

  // ---- h0 tunnel west under the ledge, turning south to the nook
  a.carve(-608, -96, h0, -224, 32, 128);
  a.carve(-608, -256, h0, -480, -96, 128);
  a.stairs(-608, -256, -480, -160, h0, h1, 'y-');

  // ---- h1 the Mega nook (amber)
  a.carve(-736, -576, h1, -416, -256, 224);
  a.zone(-736, -576, h1, -416, -256, 224, { lampColor: [1, 0.7, 0.35], lamp: 'base_light/ceil1_39', wall: 'base_wall/basewall03', wall2: 'base_wall/basewall01', floor: 'base_floor/metaltechfloor01final' });
  a.carve(-416, -448, h1, -288, -320, 224); // up to the south walkway
  a.stairs(-416, -448, -288, -320, h1, h2, 'y+');

  // ---- h2 south walkway, east walkway, east room
  a.carve(-416, -320, h2, 352, -192, 272); // south walkway (open to the void)
  a.carve(224, -320, h2, 352, 192, TOP); // east walkway (open to the sky)
  a.carve(352, -448, h2, 736, 0, 320); // east room
  a.carve(352, 0, h2, 480, 256, 480); // east stair well
  a.stairs(352, 0, 480, 256, h2, h4, 'y+');

  // ---- h3 west ledge and the north-west room
  a.carve(-416, -192, h3, -224, 192, 448); // west ledge, open to the void
  a.carve(-288, -192, 448, -224, 192, TOP);
  a.carve(-416, -320, h2, -288, -192, 448); // half-flight ledge <-> south walkway
  a.stairs(-416, -320, -288, -192, h2, h3, 'y+');
  a.carve(-736, -64, h3, -416, 448, 448); // north-west room
  a.carve(-416, 192, h3, -288, 384, 448); // ledge -> balcony stairs
  a.stairs(-416, 192, -288, 384, h3, h4, 'y+');
  a.carve(-736, 384, h3, -608, 512, 448);
  a.stairs(-736, 320, -608, 512, h3, h4, 'y+'); // north-west room -> north corridor

  // ---- h4 north balcony, north corridor, south deck
  a.carve(-288, 192, h4, 480, 384, 480); // balcony
  a.carve(-224, 192, 480, 224, 256, TOP); // (its front open to the sky)
  a.carve(-736, 448, h4, 480, 576, 432); // corridor behind it
  a.carve(-160, 384, h4, -32, 448, 416); // doorways
  a.carve(224, 384, h4, 352, 448, 416);
  a.carve(-416, -576, h4, 416, -192, 448); // south deck
  a.carve(-224, -256, 448, 224, -192, TOP);

  // ---- h5 the RA bridge: half-flight up from the deck, ends short of the balcony
  a.stairs(-48, -320, 48, -192, h4, h5, 'y+');
  a.platform(-48, -192, 48, 128, h5, 16, 24, ['min-max', 'max-max']);

  // ---- circulation
  a.elevator(160, -64, 224, 64, h0, h2);
  a.jumpPad(-96, 0, h0, [-96, 230, 420]);
  a.teleporter(96, -128, h0, [-288, -512, h4 + 24], 90, 'y'); // void bottom -> south deck
  a.teleporter(-672, -448, h1, [384, 512, h4 + 24], 180, 'x'); // nook -> north corridor
  a.teleporter(672, -192, h2, [-640, 128, h3 + 24], 0, 'x'); // east room -> north-west room

  // ---- Chiroptera-style lips and battered bases round the void
  a.stripe(-224, -192, -224, 192, h3 - 20, 'x+');
  a.stripe(224, -192, 224, 192, h2 - 20, 'x-');
  a.stripe(-224, 192, 224, 192, h4 - 20, 'y-');
  a.stripe(-224, -192, 224, -192, h2 - 20, 'y+');
  a.talus(-224, 48, -224, 176, h0, 40, 'x+');
  a.talus(-176, 192, 176, 192, h0, 40, 'y-');
  a.talus(-176, -192, 48, -192, h0, 40, 'y+');
  for (const [x, y] of [[-224, -192], [224, -192], [-224, 192], [224, 192]]) a.octPillar(x, y, h0, h2 - 16, 24);
  for (const x of [-224, 224]) a.octPillar(x, 384, h4, 480, 16);
  for (const x of [-416, 416]) a.octPillar(x, -192, h4, 448, 16);

  // ---- pipes and fans
  a.pipe(-416, -304, 256, 352, -304, 256, 6);
  a.pipe(720, -448, 192, 720, 0, 192, 8);
  a.pipe(-592, -96, 112, -240, -96, 112, 5);
  a.carve(-640, -480, 224, -512, -352, 256); a.fan(-576, -416, 236, 52, 220);
  a.carve(512, -320, 320, 640, -192, 352); a.fan(576, -256, 332, 52, 260);

  // ---- lamps
  for (const [x, y, z] of [[-576, -320, 224], [-416, -32, 128], [-544, -32, 128], [0, -256, 272], [-288, -256, 272], [288, -256, 272],
    [448, -384, 320], [640, -64, 320], [-576, 64, 448], [-576, 320, 448], [0, 320, 480], [320, 320, 480], [-512, 512, 432],
    [128, 512, 432], [-128, -448, 448], [192, -448, 448], [416, 128, 480]]) {
    a.ceilLamp(x, y, z, 32, 64);
  }
  a.light(0, -32, h5 + 96, 280, [1, 0.25, 0.15]); // RA
  a.light(-576, -416, h1 + 80, 240, [0.4, 0.65, 1]); // Mega
  a.light(0, 0, h0 + 80, 200, [0.3, 0.5, 1]);

  // ---- items (HP 100 + 6x25 + 4x5 = 270; armor 100 + 2x50 + 3x5 = 215)
  a.item('item_armor_body', 0, -32, h5);
  a.itemRow('item_armor_shard', [0, -160], [0, 64], h5, 3);
  a.item('item_health_mega', -576, -416, h1);
  a.item('item_armor_combat', -512, -32, h0);
  a.item('item_armor_jacket', 576, -384, h2);
  a.item('weapon_rocketlauncher', 448, -128, h2);
  a.item('weapon_rocketlauncher', -224, 512, h4);
  a.item('weapon_railgun', 384, 288, h4);
  a.item('weapon_lightning', -320, 0, h3);
  a.item('weapon_shotgun', 0, -96, h0);
  a.item('weapon_grenadelauncher', -96, -256, h2);
  a.item('item_health', -160, 128, h0); a.item('item_health', -96, 160, h0);
  a.item('item_health', 96, 512, h4); a.item('item_health', 160, 512, h4);
  a.item('item_health', -352, -512, h4); a.item('item_health', -288, -512, h4);
  a.itemRow('item_health_small', [288, -256], [288, -64], h2, 4);
  a.item('ammo_rockets', 640, -384, h2); a.item('ammo_rockets', -96, 288, h4);
  a.item('ammo_lightning', -352, 128, h3); a.item('ammo_lightning', -640, 0, h3);
  a.item('ammo_shells', 128, 96, h0); a.item('ammo_shells', -480, -512, h1);
  a.item('ammo_slugs', 320, 512, h4);
  a.item('ammo_grenades', 160, -256, h2);

  // ---- spawns (6 over four heights)
  a.spawn(576, -64, h2, 180);
  a.spawn(0, 512, h4, 0);
  a.spawn(256, -448, h4, 180);
  a.spawn(-320, -128, h3, 90);
  a.spawn(-640, 256, h3, 270);
  a.spawn(128, 32, h0, 180);

  a.autoCorners({ size: 64 });
  a.autoDress({ ribEvery: 96, ribMinWall: 128 });
  a.autoBeams({ step: 128 });
  return a;
}
