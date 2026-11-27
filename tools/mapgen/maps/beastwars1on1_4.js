// BeastWars1on1_4 "Rust Forge": a compact red-and-black industrial knot
// around a small sky-lit forge shaft. Heights:
//   h0   0  the forge floor (SG, the elevator, the RA pad, a teleporter up), the west tunnel
//   h1  64  the Mega sump (NW), the furnace room (SW), the horror corridor between them
//   h2 144  south walkway, east walkway, east room (RL, YA)
//   h3 224  north ledge (RG) and the gallery behind it, south landing
//   h4 320  west tower (LG), south deck (RL), north-east landing
//   h5 368  the Red Armor catwalk over the shaft: a 48-unit skill step off the
//           tower's end, or the pad from the forge floor; off by dropping
// Trick jumps: the skill step onto the catwalk; strafe-jump the shaft from
// the south deck to the north ledge (448 across, 96 down); circle-jump from
// the tower to the east walkway (448 across, 176 down); rocket-jump from the
// forge floor onto the north ledge.
import { Arena } from '../lib.js';

const h0 = 0, h1 = 64, h2 = 144, h3 = 224, h4 = 320, h5 = 368, TOP = 768;

export default function make() {
  const a = new Arena({
    name: 'beastwars1on1_4', title: 'BeastWars1on1_4: Rust Forge',
    bounds: [-832, -704, 832, 704], zMin: -32, zTop: TOP,
    sky: 'skies/toxicskytim_dm9',
    worldspawn: { ambient: '10', _color: '1 0.8 0.7' },
    theme: {
      floor: 'evil8_floor/e8cretefloor01b', step: 'evil8_floor/e8clangfloor', wall: 'evil8_wall/e8crete03c', wall2: 'evil8_base/e8metal_red',
      ceiling: 'evil8_base/e8_base1b', trim: 'evil8_trim/e8trim2_red', base: 'evil8_trim/e8trim2_red', rib: 'evil8_base/e8_base1b',
      edge: 'evil8_trim/e8trimlight2_red', strip: 'evil8_trim/e8trimlight2_red', pillar: 'evil8_wall/e8_mtlwall3b', talus: 'evil8_base/e8metal_red',
      lamp: 'evil8_lights/e8_rlight', wallLamp: 'evil8_lights/e8tinylight', pad: 'sfx2/red_jumpad', padBase: 'evil8_trim/e8trim2_red',
      tele: 'cosmo_sfx/teleporter', ramp: 'evil8_floor/e8clangfloor', pipe: 'base_trim/pewter_shiney', lift: 'base_floor/clanggrate',
      fan: 'base_trim/dark_tin2', lampColor: [1, 0.55, 0.35], padLight: [1, 0.35, 0.2], teleLight: [0.8, 0.3, 1],
    },
  });
  a.lampLight = 160;

  // ---- skyline and wall bands
  a.carve(-832, -704, 576, 832, 704, TOP).zone(-832, -704, 576, 832, 704, TOP, { floor: 'evil8_floor/e8cretefloor_tile', wall: 'evil8_wall/e8crete03e' });
  for (const L of [h0, h2, h4]) {
    a.band(L, L + 56, { wall: 'evil8_base/e8metal_red' });
    a.band(L + 56, L + 64, { wall: 'evil8_trim/e8trim2_red' });
  }

  // ---- the forge shaft (h0 -> sky)
  a.carve(-192, -224, h0, 256, 224, TOP);
  a.zone(-192, -224, h0, 256, 224, h0 + 1, { floor: 'evil8_floor/e8cretefloor_tile' });

  // ---- h0 west tunnel, turning north up a half-flight into the sump
  a.carve(-544, -32, h0, -192, 96, 128);
  a.carve(-544, 96, h0, -448, 224, 192);
  a.stairs(-544, 96, -448, 224, h0, h1, 'y+');

  // ---- h1 the Mega sump (NW, blue-lit), its stair well up to the north gallery
  a.carve(-672, 224, h1, -448, 576, 256);
  a.zone(-672, 224, h1, -448, 576, 256, { lampColor: [0.45, 0.6, 1], lamp: 'base_light/ceil1_30', wall2: 'evil8_base/e8metal_blue', talus: 'evil8_base/e8metal_blue' });
  a.carve(-448, 224, h1, -320, 416, 384);
  a.stairs(-448, 224, -320, 416, h1, h3, 'y+');

  // ---- the horror corridor: sump -> furnace room, low and narrow, lit only by fading lamps
  a.carve(-704, 352, h1, -672, 448, 192); // its doorway from the sump
  a.carve(-800, -320, h1, -704, 448, 192);
  a.carve(-800, -320, h1, -544, -224, 192); // the bend into the furnace room
  a.zone(-800, -320, h1, -672, 448, 192, { wall: 'evil8_base/e8_base1b', wall2: 'evil8_base/e8_base1b', floor: 'base_floor/clanggrate', base: 'evil8_base/e8_base1b', rib: 'evil8_base/e8_base1b' });
  a.fadeLamps([[-752, 384, 192], [-752, 288, 192], [-752, 192, 192], [-752, 96, 192], [-752, 0, 192], [-752, -96, 192], [-752, -192, 192], [-672, -272, 192], [-592, -272, 192]],
    { period: 4.5, flicker: 4, light: 70, color: [1, 0.6, 0.4] });

  // ---- h1 the furnace room (SW): half-flight up to the south walkway, wall stairs to the south landing
  a.carve(-544, -576, h1, -224, -224, 288);
  a.carve(-544, -576, h1, -224, -480, 400);
  a.stairs(-544, -576, -224, -480, h1, h3, 'x+');
  a.carve(-224, -352, h2, -192, -256, 288);
  a.stairs(-352, -352, -224, -256, h1, h2, 'x+');

  // ---- h2 south walkway, east walkway (open to the shaft), east room
  a.carve(-192, -352, h2, 544, -224, 288);
  a.zone(-192, -352, h2, 544, -224, 288, { floor: 'base_floor/clanggrate' });
  a.carve(256, -224, h2, 416, 224, 304);
  a.carve(256, -224, 304, 320, 224, TOP); // its lip open to the sky
  a.carve(416, -224, h2, 800, 224, 320);
  a.carve(672, 224, h2, 800, 544, 512); // east wall stairs up to the NE landing
  a.stairs(672, 224, 800, 544, h2, h4, 'y+');
  for (const y of [-160, 0, 160]) a.octPillar(416, y, h2, 304, 16);

  // ---- h3 north ledge (open to the shaft), the gallery behind it, a half-flight down to the east walkway
  a.carve(-192, 224, h3, 256, 416, 448);
  a.carve(-192, 224, 448, 256, 288, TOP);
  a.carve(-448, 416, h3, 544, 608, 384);
  a.carve(256, 224, h2, 416, 352, 448);
  a.stairs(256, 224, 416, 352, h2, h3, 'y+');
  a.carve(544, 416, h3, 672, 544, 512); // half-flight up to the NE landing
  a.stairs(544, 416, 672, 544, h3, h4, 'y+');

  // ---- h3 south landing, h4 south deck (its front over the walkway, open to the sky)
  a.carve(-224, -576, h3, 96, -448, 400);
  a.carve(96, -576, h3, 224, -448, 512);
  a.stairs(96, -576, 224, -448, h3, h4, 'x+');
  a.carve(224, -640, h4, 544, -352, 512);
  a.carve(-416, -352, h4, 544, -224, TOP);

  // ---- h4 west tower over the shaft's west side, the NE landing
  a.carve(-416, -224, h4, -192, 64, 544);
  a.carve(-256, -224, 544, -192, 64, TOP);
  a.carve(544, 544, h4, 800, 672, 512);

  // ---- h5 the RA catwalk (48 above the tower: a skill step)
  a.platform(-192, -32, 160, 32, h5, 16, 24, ['max-min', 'max-max']);

  // ---- circulation
  a.elevator(192, -96, 256, 0, h0, h2);
  a.jumpPad(-64, 128, h0, [40, 24, 448]);
  a.teleporter(96, -160, h0, [320, -576, h4 + 24], 90, 'y'); // forge floor -> south deck
  a.teleporter(-528, 400, h1, [608, -96, h2 + 24], 180, 'x'); // Mega sump -> east room
  a.teleporter(-416, -416, h1, [736, 608, h4 + 24], 180, 'y'); // furnace room -> NE landing

  // ---- lips, battered bases, pillars, buttresses
  a.stripe(-192, -224, -192, 64, h4 - 20, 'x+');
  a.stripe(256, -224, 256, 224, h2 - 20, 'x-');
  a.stripe(-192, 224, 256, 224, h3 - 20, 'y-');
  a.stripe(-192, -224, 256, -224, h2 - 20, 'y+');
  a.stripe(-192, -224, 256, -224, h4 - 20, 'y+');
  a.talus(-192, -208, -192, -48, h0, 40, 'x+');
  a.talus(-192, 112, -192, 208, h0, 40, 'x+');
  a.talus(-176, 224, 240, 224, h0, 40, 'y-');
  a.talus(-176, -224, 48, -224, h0, 40, 'y+');
  a.talus(256, 16, 256, 208, h0, 40, 'x-');
  for (const [x, y] of [[-192, -224], [256, -224], [-192, 224], [256, 224]]) a.octPillar(x, y, h0, h2 - 16, 24);
  for (const x of [288, 480]) a.buttress(x, -640, h4, 512, 'y+', 48, 24);
  for (const y of [-160, 32]) a.buttress(800, y, h2, 320, 'x-', 48, 24);

  // ---- industrial: pipes, fans, grates
  a.pipe(-192, -344, 268, 544, -344, 268, 6);
  a.pipe(-176, -360, 248, 544, -360, 248, 4);
  a.pipe(788, -224, h2 + 16, 788, -224, 320, 8);
  a.pipe(-528, 80, 112, -208, 80, 112, 5);
  a.pipe(-784, 432, h1, -784, 432, 192, 6);
  a.carve(544, -128, 320, 672, 0, 352); a.fan(608, -64, 332, 52, 260);
  a.carve(-624, 288, 256, -496, 416, 288); a.fan(-560, 352, 268, 52, 200);
  a.carve(-64, 448, 384, 64, 576, 416); a.fan(0, 512, 396, 52, 240);

  // ---- lamps
  for (const [x, y, z] of [[-560, 480, 256], [-384, 0, 128], [-384, 256, 384], [-416, -416, 288], [-288, -320, 288], [96, -288, 288],
    [400, -288, 288], [544, 96, 320], [736, -96, 320], [736, 384, 512], [32, 320, 448], [-256, 512, 384], [256, 512, 384],
    [-96, -512, 400], [384, -512, 512], [-304, -96, 544], [672, 608, 512]]) {
    a.ceilLamp(x, y, z, 32, 64);
  }
  a.light(96, 0, h5 + 96, 280, [1, 0.25, 0.15]); // RA
  a.light(-560, 528, h1 + 80, 240, [0.35, 0.6, 1]); // Mega
  a.light(32, 0, h0 + 80, 200, [1, 0.45, 0.2]); // the forge glow

  // ---- items (HP 100 + 6x25 + 4x5 = 270; armor 100 + 2x50 + 3x5 = 215)
  a.item('item_armor_body', 96, 0, h5);
  a.itemRow('item_armor_shard', [-128, 0], [0, 0], h5, 3);
  a.item('item_health_mega', -560, 528, h1);
  a.item('item_armor_combat', -576, 256, h1);
  a.item('item_armor_jacket', 704, -128, h2);
  a.item('weapon_rocketlauncher', 560, 32, h2);
  a.item('weapon_rocketlauncher', 384, -576, h4);
  a.item('weapon_railgun', 192, 384, h3);
  a.item('weapon_lightning', -320, -128, h4);
  a.item('weapon_shotgun', 0, -128, h0);
  a.item('weapon_grenadelauncher', -448, -320, h1);
  a.item('item_health', 160, 128, h0); a.item('item_health', 160, 176, h0);
  a.item('item_health', -64, 512, h3); a.item('item_health', 0, 512, h3);
  a.item('item_health', 256, -480, h4); a.item('item_health', 320, -480, h4);
  a.itemRow('item_health_small', [336, -160], [336, 96], h2, 4);
  a.item('ammo_rockets', 736, 64, h2); a.item('ammo_rockets', 480, -448, h4);
  a.item('ammo_lightning', -384, -64, h4); a.item('ammo_lightning', -256, 544, h3);
  a.item('ammo_shells', 128, 192, h0); a.item('ammo_shells', -640, 320, h1);
  a.item('ammo_slugs', 384, 512, h3);
  a.item('ammo_grenades', -480, -288, h1);

  // ---- spawns (7 over five heights)
  a.spawn(608, -160, h2, 180);
  a.spawn(672, 608, h4, 180);
  a.spawn(448, -512, h4, 90);
  a.spawn(-352, -160, h4, 90);
  a.spawn(-288, -432, h1, 90);
  a.spawn(128, -96, h0, 180);
  a.spawn(-128, 544, h3, 270);

  a.autoCorners({ size: 64 });
  a.autoDress();
  a.autoBeams({ step: 128 });
  return a;
}
