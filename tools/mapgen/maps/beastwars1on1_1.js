// BeastWars1on1_1 "Foundry Spire": a compact rust-and-gold tech knot round
// a small sky-lit field, the Mega exposed on a dais in its middle. Heights:
//   f0   0  the field (MH, SG), the low alcove under the north balcony
//   f1  48  west gallery (a 48-unit skill step up from the field), west room (RL), NW tower floor, SW hall
//   f2 144  south walkway (GL), east room + east back room (YA)
//   f3 224  north-east landing (LG)
//   f4 304  north balcony, north corridor (RL), south deck (RG), the sky-bridge stub
//   f5 384  the Red Armor perch, cantilevered over the NW tower
// Trick jumps: the field -> west gallery skill step (48); the strafe-jump gap
// from the sky-bridge stub to the north balcony (320); a ramp jump off the
// field ramp; rocket jump from the south walkway up to the deck.
import { Arena } from '../lib.js';

const f0 = 0, f1 = 48, f2 = 144, f3 = 224, f4 = 304, f5 = 384, TOP = 768;

export default function make() {
  const a = new Arena({
    name: 'beastwars1on1_1', title: 'BeastWars1on1_1: Foundry Spire',
    bounds: [-832, -704, 832, 704], zMin: -32, zTop: TOP,
    sky: 'skies/xproto_sky_tourney2',
    worldspawn: { ambient: '13', _color: '1 0.88 0.72' },
    theme: {
      floor: 'base_floor/tilefloor7', step: 'base_floor/metaltechfloor01final', wall: 'base_wall/basewall01', wall2: 'base_wall/basewall03',
      ceiling: 'base_trim/dark_tin2', trim: 'base_trim/pewter', base: 'base_trim/dark_tin2', rib: 'base_support/x_support',
      edge: 'dsi/cretetrimlight2r', strip: 'dsi/cretetrimlight2r', pillar: 'base_support/x_support2', talus: 'base_wall/basewall03',
      lamp: 'base_light/ceil1_39', wallLamp: 'base_light/runway', pad: 'sfx2/jump_pad02', padBase: 'base_trim/dark_tin2',
      tele: 'cosmo_sfx/teleporter', ramp: 'base_floor/metaltechfloor01final', pipe: 'base_trim/pewter', lift: 'base_floor/clanggrate',
      lampColor: [1, 0.8, 0.55], padLight: [1, 0.6, 0.25], teleLight: [0.7, 0.4, 1],
    },
  });
  a.lampLight = 170;

  // ---- skyline and wall bands
  a.carve(-832, -704, 608, 832, 704, TOP).zone(-832, -704, 608, 832, 704, TOP, { floor: 'base_floor/clang_floor3b', wall: 'base_wall/atech3_a' });
  for (const L of [f0, f2, f4]) {
    a.band(L, L + 56, { wall: 'base_wall/basewall03' });
    a.band(L + 56, L + 64, { wall: 'base_trim/dark_tin2' });
  }

  // ---- f0 the field (sky) and the low alcove under the north balcony
  a.carve(-288, -256, f0, 288, 256, TOP);
  a.zone(-288, -256, f0, 288, 384, f0 + 1, { floor: 'base_floor/metaltechfloor01final' });
  a.fill(-48, -48, f0, 48, 48, 24); // the Mega's dais
  a.carve(-288, 256, f0, 288, 384, 208);
  a.ramp(96, -224, 288, -128, f0, f2, 'x+'); // field -> east room (a ramp to jump off)
  a.stairs(-288, 160, -224, 256, f0, f1, 'x-'); // half-flight to the west gallery

  // ---- f1 west gallery (open to the field), west room, NW tower, SW hall
  a.carve(-512, -256, f1, -288, 256, 224);
  a.carve(-800, -128, f1, -512, 128, 208); // west room
  a.carve(-800, 128, f1, -512, 544, 512); // NW tower
  a.stairs(-800, 160, -672, 544, f1, f4, 'y+');
  a.carve(-800, 544, f4, -512, 672, 432); // tower stair top -> north corridor
  a.carve(-800, -672, f1, -480, -256, 560); // SW hall
  a.carve(-704, -256, f1, -576, -128, 208); // west room <-> SW hall
  a.fill(-800, -672, f1, -480, -608, f4); // SW landing (meets the south deck)
  a.stairs(-800, -608, -672, -256, f1, f4, 'y-');

  // ---- f2 south walkway, east room, east back room
  a.carve(-512, -384, f2, 512, -256, 272);
  a.carve(-480, -384, f1, -384, -256, 272);
  a.stairs(-480, -384, -384, -256, f1, f2, 'x+'); // SW hall -> south walkway
  a.carve(288, -256, f2, 608, 128, 320); // east room, a ledge over the field
  a.carve(608, -384, f2, 800, 128, 368); // east back room

  // ---- f3 north-east landing
  a.carve(512, 128, f3, 800, 512, 416);
  a.carve(672, 128, f2, 800, 256, 416);
  a.stairs(672, 128, 800, 256, f2, f3, 'y+');
  a.stairs(512, 320, 608, 448, f3, f4, 'x-'); // -> north balcony

  // ---- f4 north balcony, north corridor, south deck, the sky-bridge stub
  a.carve(-512, 256, f4, 512, 448, 480);
  a.carve(-288, 256, 480, 288, 320, TOP); // balcony front open to the sky
  a.carve(-512, 512, f4, 672, 672, 432); // north corridor
  a.carve(-160, 448, f4, -32, 512, 416); // doorways
  a.carve(160, 448, f4, 288, 512, 416);
  a.carve(-480, -672, f4, 512, -256, 448); // south deck (over the walkway)
  a.carve(-288, -320, 448, 288, -256, TOP);
  a.platform(-48, -256, 48, -64, f4, 16, 24, ['min-max', 'max-max']); // stub: 320 short of the balcony

  // ---- f5 the RA perch: a block on the balcony's west end + a slab over the tower
  a.fill(-512, 320, f4, -416, 448, f5);
  a.fill(-608, 320, f5 - 16, -512, 448, f5);
  a.carve(-608, 320, f5, -416, 448, 512);
  a.stairs(-416, 320, -320, 448, f4, f5, 'x-');

  // ---- circulation
  a.elevator(-160, -256, -32, -192, f0, f2); // field -> south walkway
  a.jumpPad(192, 128, f0, [192, 320, 410]); // field -> north balcony
  a.teleporter(704, -256, f2, [-608, 224, f1 + 24], 270, 'x'); // east back -> NW tower
  a.teleporter(608, 592, f4, [-608, -448, f1 + 24], 0, 'x'); // north corridor -> SW hall
  a.teleporter(704, 384, f3, [-384, -544, f4 + 24], 0, 'x'); // NE landing -> south deck

  // ---- architecture: colonnade under the balcony, pillars, buttresses, talus, lips
  for (const x of [-192, 192]) a.octPillar(x, 256, f0, 208, 20);
  for (const x of [-512, 512]) a.octPillar(x, 256, f4, 480, 16);
  for (const y of [-96, 96]) a.octPillar(-512, y, f1, 208, 14);
  for (const x of [-256, 128]) a.buttress(x, -672, f4, 448, 'y+', 48, 24);
  for (const x of [-288, 32, 352]) a.buttress(x, 672, f4, 432, 'y-', 40, 20);
  a.talus(288, -96, 288, 128, f0, 48, 'x-');
  a.talus(-224, -256, 64, -256, f0, 40, 'y+');
  a.stripe(-288, -256, -288, 160, f1 - 20, 'x+');
  a.stripe(288, -128, 288, 256, f2 - 20, 'x-');
  a.stripe(-288, -256, 288, -256, f2 - 20, 'y+');
  a.stripe(-288, 256, 288, 256, f4 - 20, 'y-');
  a.stripe(-288, -256, -48, -256, f4 - 20, 'y+');

  // ---- pipes and a fan
  a.pipe(-288, 368, 192, 288, 368, 192, 6);
  a.pipe(784, -384, 240, 784, 128, 240, 8);
  a.pipe(-512, -272, 256, 512, -272, 256, 5);
  a.carve(640, -160, 368, 768, -32, 400); a.fan(704, -96, 380, 52, 240);

  // ---- lamps
  for (const [x, y, z] of [[-400, -128, 224], [-400, 128, 224], [-656, 0, 208], [-608, 352, 512], [-640, -448, 560],
    [-256, -320, 272], [256, -320, 272], [448, -64, 320], [704, 32, 368], [656, 320, 416], [-96, 320, 208], [96, 320, 208],
    [0, 384, 480], [352, 384, 480], [-384, 592, 432], [96, 592, 432], [-192, -480, 448], [256, -480, 448], [-512, 384, 512]]) {
    a.ceilLamp(x, y, z, 32, 64);
  }
  a.light(0, 0, 112, 280, [0.35, 0.6, 1]); // Mega
  a.light(-528, 384, f5 + 96, 280, [1, 0.25, 0.15]); // RA

  // ---- items (HP 100 + 6x25 + 4x5 = 270; armor 100 + 2x50 + 3x5 = 215)
  a.item('item_health_mega', 0, 0, 24);
  a.item('item_armor_body', -528, 384, f5);
  a.itemRow('item_armor_shard', [-288, 352], [-160, 352], f4, 3);
  a.item('item_armor_combat', 736, -32, f2);
  a.item('item_armor_jacket', -560, -560, f1);
  a.item('weapon_rocketlauncher', -656, 0, f1);
  a.item('weapon_rocketlauncher', 0, 592, f4);
  a.item('weapon_railgun', -384, -608, f4);
  a.item('weapon_lightning', 608, 224, f3);
  a.item('weapon_shotgun', -160, 128, f0);
  a.item('weapon_grenadelauncher', 128, -320, f2);
  a.item('item_health', -160, 320, f0); a.item('item_health', -96, 320, f0);
  a.item('item_health', 384, -192, f2); a.item('item_health', 448, -192, f2);
  a.item('item_health', -384, 592, f4); a.item('item_health', -320, 592, f4);
  a.itemRow('item_health_small', [-400, -192], [-400, 0], f1, 4);
  a.item('ammo_rockets', -736, -96, f1); a.item('ammo_rockets', 256, 592, f4);
  a.item('ammo_lightning', 736, 448, f3); a.item('ammo_lightning', 512, 64, f2);
  a.item('ammo_shells', 32, -176, f0); a.item('ammo_shells', -544, -336, f1);
  a.item('ammo_slugs', -192, -608, f4);
  a.item('ammo_grenades', 256, -320, f2);

  // ---- spawns (7 over five heights)
  a.spawn(-592, 96, f1, 0);
  a.spawn(608, 192, f3, 180);
  a.spawn(192, -512, f4, 90);
  a.spawn(704, -160, f2, 180);
  a.spawn(448, 592, f4, 180);
  a.spawn(-624, -400, f1, 0);
  a.spawn(-400, 192, f1, 270);

  a.autoCorners({ size: 64 });
  a.autoDress();
  a.autoBeams({ step: 128 });
  return a;
}
