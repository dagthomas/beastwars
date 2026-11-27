// BeastWars1on1_2 "Gothic Well": a compact gothic knot around a small
// sunken well open to a burning sky. The Red Armor sits on a plinth on the
// well floor, in plain view of every gallery. Heights:
//   g0   0  the well floor (RA), the crypt passage (fading torches)
//   g1  64  the north-west chapel (SG) and the south-west ossuary (GL, YA)
//   g2 144  north cloister, east walk, sacristy (RL), tower floor (YA)
//   g3 224  west gallery (RL) over the well
//   g4 320  north upper gallery (RG), south terrace (LG), east landing
//   g5 400  the Mega's ledge high in the north-east tower
// Trick jumps: a 256 circle-jump gap from the south terrace to the east
// landing, a 46-unit skill step onto the sacristy altar, and a rocket jump
// from the upper gallery straight onto the Mega ledge.
import { Arena } from '../lib.js';

const g0 = 0, g1 = 64, g2 = 144, g3 = 224, g4 = 320, g5 = 400, TOP = 768;

export default function make() {
  const a = new Arena({
    name: 'beastwars1on1_2', title: 'BeastWars1on1_2: Gothic Well',
    bounds: [-832, -640, 832, 640], zMin: -32, zTop: TOP,
    sky: 'skies/hellsky2',
    worldspawn: { ambient: '11', _color: '1 0.8 0.6' },
    theme: {
      floor: 'gothic_floor/largerblock3b', step: 'gothic_floor/largerblock3b3', wall: 'gothic_block/blocks15',
      wall2: 'gothic_block/blocks17', ceiling: 'gothic_block/blocks10', trim: 'gothic_trim/baseboard09',
      base: 'gothic_trim/baseboard09', rib: 'gothic_trim/metalsupport4h', pillar: 'gothic_trim/metalsupport4h',
      talus: 'gothic_block/blocks18c', edge: 'dsi/cretetrimlight2r', strip: 'dsi/cretetrimlight2r',
      lamp: 'gothic_light/ironcrosslt2_5000', wallLamp: 'gothic_light/ironcrosslt2_1000',
      pad: 'sfx2/red_jumpad', padBase: 'gothic_trim/pitted_rust3_black', tele: 'cosmo_sfx/teleporter',
      ramp: 'gothic_floor/largerblock3b3', pipe: 'gothic_trim/pitted_rust3',
      lampColor: [1, 0.65, 0.35], padLight: [1, 0.4, 0.2], teleLight: [0.8, 0.4, 1],
    },
  });
  a.lampLight = 170;

  // ---- skyline (slate roofs) and wall bands
  a.carve(-832, -640, 576, 832, 640, TOP).zone(-832, -640, 576, 832, 640, TOP, { floor: 'gothic_wall/slateroofc', wall: 'gothic_block/blocks18c' });
  for (const L of [g0, g2, g4]) {
    a.band(L, L + 56, { wall: 'gothic_block/blocks17' });
    a.band(L + 56, L + 64, { wall: 'gothic_trim/baseboard09' });
  }

  // ---- the well (g0 -> sky) and the RA plinth
  a.carve(-256, -224, g0, 256, 224, TOP);
  a.zone(-256, -224, g0, 256, 224, g0 + 1, { floor: 'gothic_floor/largerblock3b4' });
  a.fill(-48, -48, g0, 48, 48, 24);
  a.stairs(128, -32, 256, 224, g0, g2, 'y+'); // well -> north cloister / east walk

  // ---- g0 crypt passage: west under the gallery, then north up to the chapel
  a.carve(-640, -48, g0, -256, 48, 112);
  a.carve(-640, 48, g0, -528, 320, 176);
  a.stairs(-640, 224, -528, 320, g0, g1, 'y+');
  a.zone(-640, -48, g0, -256, 320, 176, { wall: 'gothic_block/blocks18c', wall2: 'gothic_block/blocks18c', floor: 'gothic_floor/largerblock3b3' });

  // ---- g1 north-west chapel and south-west ossuary
  a.carve(-800, 320, g1, -416, 576, 288); // chapel
  a.stairs(-800, 448, -352, 576, g1, g4, 'x+'); // chapel -> upper gallery (long wall stair)
  a.fill(-352, 416, g1, -288, 576, g4); // its landing
  a.carve(-352, 416, g4, -288, 576, 480);
  a.carve(-416, 224, g1, -288, 400, 304); // chapel -> west gallery half-flights
  a.stairs(-416, 224, -288, 400, g1, g3, 'y-');
  a.carve(-800, -576, g1, -416, -176, 320); // ossuary
  a.carve(-640, -176, g0, -512, -48, 112); // crypt -> ossuary steps
  a.stairs(-640, -176, -512, -48, g0, g1, 'y-');

  // ---- g2 north cloister (under the upper gallery), east walk, sacristy
  a.carve(-256, 224, g2, 416, 352, 288); // cloister, open to the well
  a.carve(256, -352, g2, 384, 224, TOP); // east walk, open to the sky
  a.carve(384, -352, g2, 512, -224, TOP); // (the gap under the terrace jump)
  a.carve(384, -608, g2, 800, -352, 320); // sacristy
  a.fill(384, -608, g2, 480, -480, g2 + 46); // the altar: a 46-unit skill step
  a.stairs(512, -576, 640, -352, g2, g4, 'y+'); // sacristy -> east landing
  a.fill(512, -352, g2, 640, -224, g4); // east landing (g4)
  a.carve(512, -352, g4, 640, -224, 448);

  // ---- g3 west gallery over the well
  a.carve(-416, -224, g3, -256, 224, 400);
  a.carve(-320, -224, 400, -256, 224, TOP);

  // ---- g4 north upper gallery and south terrace
  a.carve(-288, 224, g4, 416, 512, 480); // upper gallery (over the cloister)
  a.carve(-256, 224, 480, 256, 352, TOP); // (its front open to the sky)
  a.carve(-416, -480, g4, 256, -224, TOP); // south terrace, open to the sky
  a.carve(-416, -384, g3, -288, -224, g4); // west gallery -> terrace stairs
  a.stairs(-416, -384, -288, -224, g3, g4, 'y-');

  // ---- north-east tower: floor g2, wall stair to a g4 landing, half-flight to the Mega ledge (g5)
  a.carve(416, 224, g2, 768, 576, 640);
  a.fill(416, 416, g2, 768, 576, g4); // landing
  a.stairs(640, 224, 768, 416, g2, g4, 'y+');
  a.fill(416, 224, g2, 544, 320, g5); // the Mega ledge
  a.stairs(416, 320, 544, 416, g4, g5, 'y-');
  a.carve(352, 416, g4, 416, 512, 448); // upper gallery <-> landing

  // ---- circulation
  a.jumpPad(-160, 0, g0, [-160, 260, 410]); // well -> upper gallery
  a.teleporter(-704, -320, g1, [-128, 448, g4 + 24], 270, 'y'); // ossuary -> upper gallery
  a.teleporter(736, -480, g2, [-352, 128, g3 + 24], 0, 'x'); // sacristy -> west gallery

  // ---- gothic dressing: colonnades, battered bases, buttresses, arches, light lips
  for (const x of [-192, -64, 64, 192]) a.octPillar(x, 240, g2, 288, 16); // cloister colonnade
  for (const x of [-192, 192]) a.octPillar(x, -240, g4, 448, 18); // terrace columns
  a.talus(-256, -176, -256, -64, g0, 40, 'x+');
  a.talus(-256, 64, -256, 176, g0, 40, 'x+');
  a.talus(-208, -224, 208, -224, g0, 40, 'y+');
  a.talus(-208, 224, 96, 224, g0, 40, 'y-');
  for (const x of [-224, 128]) a.buttress(x, -480, g4, 560, 'y+', 48, 24);
  for (const x of [-704, -512]) a.buttress(x, -576, g1, 320, 'y+', 48, 24);
  a.arch(-288, -48, -256, 48, 64, 112, 'x');
  a.arch(-352, 416, -288, 576, 400, 480, 'x');
  a.arch(352, 416, 416, 512, 384, 448, 'x');
  a.stripe(-256, -224, -256, 224, g3 - 20, 'x+');
  a.stripe(-256, 224, 256, 224, g2 - 20, 'y-');
  a.stripe(-256, -224, 256, -224, g4 - 20, 'y+');
  a.stripe(256, -224, 256, -32, g2 - 20, 'x-');

  // ---- the crypt: staggered fading torches, the last one flickering
  a.fadeLamps([[-320, 0, 112], [-416, 0, 112], [-512, 0, 112], [-592, 64, 176], [-592, 160, 176], [-592, 256, 176]], {
    image: 'textures/gothic_light/gothic_light2.jpg', period: 3.5, base: 0.05, amp: 0.95, flicker: 5, size: [32, 32], light: 80, color: [1, 0.55, 0.25],
  });

  // ---- lamps
  for (const [x, y, z] of [[-608, 448, 288], [-480, 384, 288], [-608, -320, 320], [-608, -480, 320], [-96, 288, 288], [160, 288, 288],
    [448, -560, 320], [448, -288, 320], [-352, -96, 400], [-352, 160, 400], [0, 448, 480], [288, 448, 480], [608, 288, 640], [576, -288, 448]]) {
    a.ceilLamp(x, y, z, 32, 32);
  }
  a.light(0, 0, 112, 300, [1, 0.25, 0.15]); // RA
  a.light(480, 272, g5 + 80, 260, [0.3, 0.55, 1]); // Mega

  // ---- items (HP 100 + 6x25 + 4x5 = 270; armor 100 + 2x50 + 3x5 = 215)
  a.item('item_armor_body', 0, 0, 24);
  a.item('item_health_mega', 480, 272, g5);
  a.item('item_armor_combat', 592, 320, g2);
  a.item('item_armor_jacket', -640, -448, g1);
  a.itemRow('item_armor_shard', [160, -288], [240, -288], g4, 3);
  a.item('weapon_rocketlauncher', 448, -400, g2);
  a.item('weapon_rocketlauncher', -352, -128, g3);
  a.item('weapon_railgun', -224, 448, g4);
  a.item('weapon_lightning', 64, -416, g4);
  a.item('weapon_shotgun', -640, 384, g1);
  a.item('weapon_grenadelauncher', -544, -320, g1);
  a.item('item_health', -96, -160, g0); a.item('item_health', -32, -160, g0);
  a.item('item_health', 464, -560, g2 + 46); a.item('item_health', 432, -512, g2 + 46);
  a.item('item_health', 192, 448, g4); a.item('item_health', 256, 448, g4);
  a.itemRow('item_health_small', [-544, 0], [-352, 0], g0, 4);
  a.item('ammo_rockets', 448, -288, g2); a.item('ammo_rockets', -352, 96, g3);
  a.item('ammo_lightning', -160, -416, g4); a.item('ammo_lightning', 320, -192, g2);
  a.item('ammo_shells', -704, 352, g1); a.item('ammo_shells', 64, -160, g0);
  a.item('ammo_slugs', -128, 448, g4);
  a.item('ammo_grenades', -704, -192, g1);

  // ---- spawns (7 over four heights, none near the RA or the Mega)
  a.spawn(704, 512, g4, 180);
  a.spawn(-352, 32, g3, 0);
  a.spawn(-704, 384, g1, 0);
  a.spawn(-688, -480, g1, 90);
  a.spawn(320, -320, g2, 90);
  a.spawn(320, 288, g2, 180);
  a.spawn(-320, -432, g4, 0);

  a.autoCorners({ size: 64 });
  a.autoDress();
  a.autoBeams({ step: 128 });
  return a;
}
