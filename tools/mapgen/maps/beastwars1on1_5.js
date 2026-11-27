// BeastWars1on1_5 "Night Temple": a dark stone temple under a night sky,
// its lips traced in glowing blue strips. A small sky-lit sanctum is the
// core; the Red Armor sits on an octagonal altar on a single column in its
// middle, reached by a narrow ramp from the north loft. Heights:
//   h0   0  the sanctum floor (SG, two pads, steps and arches up)
//   h1  64  the crypt (Mega, amber) and the narthex under the choir (YA)
//   h2 144  west colonnade + west hall (RL), the sacristy (GL)
//   h3 224  east gallery (LG) + east hall (YA)
//   h4 320  north loft (RG on a 48u pulpit), the bell corridor, the split choir (RL)
//   h5 400  the altar (RA)
// Trick jumps: the choir is split by a 256u pit (circle jump), the RG pulpit
// is a 48u skill step, the altar ramp is a ramp jump, and the altar can be
// rocket-jumped from the choir.
import { Arena } from '../lib.js';

const h0 = 0, h1 = 64, h2 = 144, h3 = 224, h4 = 320, h5 = 400, TOP = 832;

export default function make() {
  const a = new Arena({
    name: 'beastwars1on1_5', title: 'BeastWars1on1_5: Night Temple',
    bounds: [-832, -704, 832, 672], zMin: -32, zTop: TOP,
    sky: 'skies/nitesky',
    worldspawn: { ambient: '10', _color: '0.7 0.8 1' },
    theme: {
      floor: 'gothic_floor/largerblock3b', step: 'gothic_floor/largerblock3b3', wall: 'gothic_block/blocks18c', wall2: 'gothic_block/blocks17',
      ceiling: 'gothic_block/blocks10', trim: 'gothic_trim/baseboard09', base: 'gothic_trim/baseboard09', rib: 'gothic_trim/metalsupport4',
      cornice: 'gothic_trim/metalsupport4', edge: 'dsi/cretetrimlight2', strip: 'dsi/cretetrimlight2', pillar: 'gothic_trim/metalsupport4h',
      talus: 'gothic_block/blocks15', lamp: 'base_light/ceil1_30', wallLamp: 'evil8_lights/e8tinylightblue', pad: 'sfx2/blue_jumpad',
      padBase: 'gothic_trim/baseboard09', tele: 'cosmo_sfx/teleporter', ramp: 'gothic_floor/largerblock3b3',
      lampColor: [0.55, 0.7, 1], padLight: [0.3, 0.6, 1], teleLight: [0.6, 0.45, 1],
    },
  });
  a.lampLight = 150;

  // ---- skyline: slate roofs under the night sky
  a.carve(-832, -704, 640, 832, 672, TOP).zone(-832, -704, 640, 832, 672, TOP, { floor: 'gothic_wall/slateroofc', wall: 'gothic_block/blocks15' });
  for (const L of [h0, h2, h4]) {
    a.band(L, L + 48, { wall: 'gothic_block/blocks17' });
    a.band(L + 48, L + 56, { wall: 'gothic_trim/metalsupport4' });
  }

  // ---- the sanctum (h0 -> sky)
  a.carve(-256, -224, h0, 256, 224, TOP);
  a.zone(-256, -224, h0, 256, 224, h0 + 1, { floor: 'gothic_floor/largerblock3b4' });
  a.stairs(-256, -224, -32, -128, h0, h2, 'x-'); // up the south wall to the colonnade
  for (const x0 of [0, 144]) { // two arched steps up into the narthex
    a.carve(x0, -288, h0, x0 + 96, -224, 208);
    a.stairs(x0, -288, x0 + 96, -224, h0, h1, 'y-');
    a.arch(x0, -288, x0 + 96, -224, 160, 208, 'y');
  }

  // ---- the altar: a column, an octagonal top, a narrow ramp from the loft
  a.octPillar(0, 0, h0, h5 - 24, 40);
  a.platform(-64, -64, 64, 64, h5, 24, 24);
  a.ramp(-40, 64, 40, 224, h4, h5, 'y-');

  // ---- h1 crypt (amber) and narthex
  a.carve(-768, -640, h1, -448, -288, 256);
  a.zone(-768, -640, h1, -448, -288, 256, { lampColor: [1, 0.7, 0.35], lamp: 'base_light/ceil1_39', floor: 'gothic_floor/largerblock3b3dim' });
  a.carve(-448, -416, h1, 256, -288, 240); // narthex under the choir
  a.carve(128, -640, h1, 256, -416, 240); // narthex east, down a dog-leg to the sacristy
  a.carve(256, -640, h1, 448, -512, 240);
  a.stairs(320, -640, 448, -512, h1, h2, 'x+');

  // ---- h2 west colonnade, west hall (via the crypt stairwell), sacristy
  a.carve(-448, -224, h2, -256, 224, 352); // colonnade, open to the sanctum
  a.carve(-640, -96, h2, -448, 224, 352); // west hall
  a.carve(-640, -288, h1, -448, -96, 352); // crypt stairwell
  a.stairs(-640, -288, -512, -96, h1, h2, 'y+');
  a.carve(448, -640, h2, 768, -288, 320); // sacristy

  // ---- h3 east gallery and east hall
  a.carve(256, -224, h3, 448, 224, 448); // gallery, open to the sanctum
  a.carve(448, -288, h3, 768, 224, 448); // east hall
  a.carve(640, -288, h2, 768, -32, 448);
  a.stairs(640, -288, 768, -32, h2, h3, 'y+'); // sacristy -> east hall

  // ---- h4 north loft, bell corridor, the split choir
  a.carve(-320, 224, h4, 320, 416, 512); // loft
  a.carve(-256, 224, 512, 256, 288, TOP); // (its front open to the sky)
  a.fill(-320, 288, h4, -224, 416, h4 + 48); // the RG pulpit: a 48u skill step
  a.carve(-640, 480, h4, 768, 608, 464); // bell corridor
  for (const x0 of [-224, 128]) { a.carve(x0, 416, h4, x0 + 96, 480, 432); a.arch(x0, 416, x0 + 96, 480, 384, 432, 'y'); }
  a.carve(-640, 224, h2, -512, 480, 464); // west hall -> bell corridor
  a.stairs(-640, 224, -512, 480, h2, h4, 'y+');
  a.carve(640, 224, h3, 768, 480, 464); // east hall -> bell corridor
  a.stairs(640, 224, 768, 480, h3, h4, 'y+');
  a.carve(-320, -416, h4, -128, -224, 512); // choir, west half
  a.carve(128, -416, h4, 256, -224, 512); // choir, east half
  a.carve(-128, -416, 240, 128, -224, 512); // the pit between them (256u: circle jump)
  a.carve(-256, -288, 512, 256, -224, TOP);
  a.carve(256, -416, h3, 384, -224, 512); // gallery -> choir east
  a.stairs(256, -416, 384, -224, h3, h4, 'y-');

  // ---- pads and teleporters
  a.jumpPad(-176, -64, h0, [-224, -270, 400]); // sanctum -> choir west
  a.jumpPad(176, 96, h0, [300, 96, 370]); // sanctum -> east gallery
  a.teleporter(-608, -576, h1, [0, 544, h4 + 24], 0, 'y'); // crypt -> bell corridor
  a.teleporter(704, -480, h2, [-576, 0, h2 + 24], 0, 'x'); // sacristy -> west hall
  a.teleporter(576, 544, h4, [-192, -352, h1 + 24], 0, 'y'); // bell corridor -> narthex

  // ---- the temple look: light strips on every lip, battered bases, buttresses, columns
  a.stripe(-256, -224, -256, 224, h2 - 20, 'x+');
  a.stripe(256, -224, 256, 224, h3 - 20, 'x-');
  a.stripe(-256, 224, 256, 224, h4 - 20, 'y-');
  a.stripe(-256, -224, -128, -224, h4 - 20, 'y+');
  a.stripe(128, -224, 256, -224, h4 - 20, 'y+');
  a.stripe(-128, -224, 128, -224, 240 - 20, 'y+');
  a.talus(-256, -96, -256, 208, h0, 48, 'x+');
  a.talus(256, -208, 256, 32, h0, 48, 'x-');
  a.talus(-208, 224, 208, 224, h0, 48, 'y-');
  for (const x of [-448, -192, 192, 448]) a.buttress(x, 608, h4, 464, 'y-', 48, 24);
  for (const y of [-544, -384]) a.buttress(768, y, h2, 320, 'x-', 48, 24);
  for (const y of [-576, -352]) a.buttress(-768, y, h1, 256, 'x+', 48, 24);
  for (const [x, y] of [[-256, -224], [256, -224], [-256, 224], [256, 224]]) a.octPillar(x, y, h0, h2 - 16, 24);
  for (const y of [-160, -32, 96]) a.octPillar(-280, y, h2, 352, 16);
  for (const x of [-288, 288]) a.octPillar(x, 248, h4, 512, 18);
  for (const [x, y, z, f] of [[-128, 224, 112, 'y-'], [128, 224, 112, 'y-'], [256, 128, 112, 'x-'], [-256, 64, 64, 'x+'], [-768, -448, 160, 'x+'],
    [768, 96, h3 + 96, 'x-'], [0, 608, h4 + 64, 'y-'], [-448, -560, 160, 'x-']]) {
    a.wallLamp(x, y, z, f, 32, 48);
  }

  // ---- lamps
  for (const [x, y, z] of [[-608, -464, 256], [-544, -352, 240], [-160, -352, 240], [96, -352, 240], [192, -560, 240], [-544, 64, 352],
    [-352, -96, 352], [-352, 128, 352], [608, -480, 320], [352, -128, 448], [352, 128, 448], [576, 0, 448], [-160, 352, 512],
    [160, 352, 512], [-384, 544, 464], [384, 544, 464], [-224, -352, 512], [192, -352, 512]]) {
    a.ceilLamp(x, y, z, 32, 48);
  }
  a.light(0, 0, h5 + 96, 300, [1, 0.3, 0.15]); // RA: warm
  a.light(-608, -464, h1 + 80, 240, [1, 0.6, 0.3]); // Mega: warm
  a.light(-160, 160, h0 + 120, 180, [0.4, 0.55, 1]);

  // ---- items (HP 100 + 6x25 + 4x5 = 270; armor 100 + 2x50 + 3x5 = 215)
  a.item('item_armor_body', 0, 0, h5);
  a.item('item_health_mega', -608, -464, h1);
  a.item('item_armor_combat', -320, -352, h1);
  a.item('item_armor_jacket', 608, 96, h3);
  a.itemRow('item_armor_shard', [-288, -320], [-160, -320], h4, 3);
  a.item('weapon_rocketlauncher', -544, 64, h2);
  a.item('weapon_rocketlauncher', 192, -320, h4);
  a.item('weapon_railgun', -272, 352, h4 + 48);
  a.item('weapon_lightning', 352, 0, h3);
  a.item('weapon_shotgun', -160, 96, h0);
  a.item('weapon_grenadelauncher', 608, -512, h2);
  a.item('item_health', 32, -160, h0); a.item('item_health', 96, -160, h0);
  a.item('item_health', 0, 544, h4); a.item('item_health', 64, 544, h4);
  a.item('item_health', -608, -32, h2); a.item('item_health', -544, -32, h2);
  a.itemRow('item_health_small', [480, 160], [608, 160], h3, 4);
  a.item('ammo_rockets', -608, 160, h2); a.item('ammo_rockets', 224, -352, h4);
  a.item('ammo_lightning', 416, -160, h3); a.item('ammo_lightning', 544, -160, h3);
  a.item('ammo_shells', -96, 160, h0); a.item('ammo_shells', 544, -416, h2);
  a.item('ammo_slugs', -544, 544, h4);
  a.item('ammo_grenades', 704, -384, h2);

  // ---- spawns (7, over five heights)
  a.spawn(-96, 64, h0, 0);
  a.spawn(64, -352, h1, 180);
  a.spawn(-544, 128, h2, 0);
  a.spawn(544, -96, h3, 90);
  a.spawn(-384, 544, h4, 0);
  a.spawn(384, 544, h4, 180);
  a.spawn(544, -576, h2, 90);

  a.autoCorners({ size: 64 });
  a.autoDress();
  a.autoBeams({ step: 128 });
  return a;
}
