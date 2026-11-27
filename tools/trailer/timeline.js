// Trailer timeline: where each voice-over line starts, the sections around
// them, and named cue marks on spoken words (from the word timestamps in
// <dir>/words.json). Writes <dir>/timeline.json for client/trailer.html and
// tools/trailer/mix.py.
//
//   node tools/trailer/timeline.js [dir=X:/KODE/beastwars-trailer]
import fs from 'node:fs';
import path from 'node:path';

const dir = process.argv[2] || 'X:/KODE/beastwars-trailer';
const words = JSON.parse(fs.readFileSync(path.join(dir, 'words.json'), 'utf8'));

// voice-over starts (seconds into the trailer)
const VO = {
  '01_open': 0.5, '02_inspiration': 11.2, '03_nq3al': 18.6, '04_tech_intro': 26.0, '05_tech_pmove': 28.6, '15_bhop': 39.5,
};
// everything after the freeze shot (and its bunny-hop lesson) moves by BHOP
const BHOP = 11.4;
const LATER = {
  '06_tech_maps': 39.8, '07_tech_net': 46.4, '08_modes': 52.4, '09_creatures_intro': 61.4, '10_creatures': 65.6,
  '11_action': 74.2, '12_badges': 85.0, '14_extras': 94.4, '13_end': 105.4,
};
for (const [k, v] of Object.entries(LATER)) VO[k] = +(v + BHOP).toFixed(3);
const SECTIONS = [
  ['open', 0, 11.0], ['inspiration', 11.0, 18.4], ['nq3al', 18.4, 25.8], ['freeze', 25.8, 39.6 + BHOP],
  ...[['maps', 39.6, 46.2], ['net', 46.2, 52.2], ['modes', 52.2, 61.2], ['creatures', 61.2, 74.0], ['action', 74.0, 94.0],
    ['extras', 94.0, 105.0], ['end', 105.0, 113.5]].map(([id, a, b]) => [id, +(a + BHOP).toFixed(3), +(b + BHOP).toFixed(3)]),
];

// the time a word is spoken: line id + the word (its n-th occurrence)
function at(line, word, n = 0) {
  const alts = Array.isArray(word) ? word : [word];
  const w = words[line].words.filter((x) => alts.some((a) => x.w.toLowerCase().replace(/[^a-z0-9]/g, '') === a || x.w.toLowerCase().replace(/[^a-z0-9]/g, '').startsWith(a)));
  if (!w[n]) throw new Error(`no "${word}" #${n} in ${line}: ${words[line].words.map((x) => x.w).join(' ')}`);
  return +(VO[line] + w[n].s).toFixed(3);
}

const marks = {
  slam: at('01_open', 'is') + 0.25,
  wicked: at('02_inspiration', 'rocket'),
  rocketjumps: at('02_inspiration', 'rocket'), railguns: at('02_inspiration', 'rail'), dialup: at('02_inspiration', 'dial'),
  nq3al: at('03_nq3al', 'norwegian'), takk: at('03_nq3al', 'tack'),
  freeze: at('04_tech_intro', 'freeze'),
  strafe: at('05_tech_pmove', 'strafe'), movement: at('05_tech_pmove', 'movement'), ported: at('05_tech_pmove', 'ported'),
  fps125: at('05_tech_pmove', '125'), real: at('05_tech_pmove', 'real'),
  b_trick: at('15_bhop', 'here'), b_turn: at('15_bhop', 'turn'), b_frame: at('15_bhop', 'frame'), b_land: at('15_bhop', 'land'),
  b_jump: at('15_bhop', 'jump'), b_friction: at('15_bhop', 'friction'), b_hop: at('15_bhop', 'hop'), b_faster: at('15_bhop', 'faster'),
  b_end: +(VO['15_bhop'] + words['15_bhop'].dur).toFixed(3),
  m_converted: at('06_tech_maps', 'converted'), m_light: at('06_tech_maps', 'light'), m_jump: at('06_tech_maps', 'jump'), m_tele: at('06_tech_maps', 'teleporters'),
  n_threads: at('07_tech_net', 'room'), n_udp: at('07_tech_net', 'udp'), n_install: at('07_tech_net', 'installer'), n_click: at('07_tech_net', 'click'),
  ffa: at('08_modes', 'free'), tdm: at('08_modes', 'team'), ctf: at('08_modes', 'capture'), duel: at('08_modes', ['1', 'one']),
  ra: at('08_modes', 'rocket'), ca: at('08_modes', 'clan'), ft: at('08_modes', 'freeze'),
  spin: at('09_creatures_intro', 'spin'),
  fox: at('10_creatures', 'fox'), croc: at('10_creatures', 'crocodile'), owl: at('10_creatures', 'owl'), fish: at('10_creatures', 'angry'),
  every: at('10_creatures', 'every'),
  showtime: at('11_action', 'showtime'),
  excellent: at('12_badges', 'excellent'), impressive: at('12_badges', 'impressive'), humiliation: at('12_badges', 'humiliation'),
  x_hud: at('14_extras', 'build'), x_drag: at('14_extras', 'drag'), x_size: at('14_extras', 'size'), x_mouse: at('14_extras', 'plug'),
  x_dpi: at('14_extras', 'dpi'), x_maths: at('14_extras', 'maths'),
  e_free: at('13_end', 'free'), e_friend: at('13_end', 'friend'),
};

const timeline = {
  fps: 30,
  duration: SECTIONS[SECTIONS.length - 1][2],
  sections: SECTIONS.map(([id, start, end]) => ({ id, start, end })),
  vo: Object.entries(VO).map(([id, start]) => ({ id, start, dur: words[id].dur })),
  marks,
};
fs.writeFileSync(path.join(dir, 'timeline.json'), JSON.stringify(timeline, null, 1));
console.log(`timeline: ${timeline.duration} s, ${Object.keys(marks).length} marks`);
for (const v of timeline.vo) {
  const s = timeline.sections.find((x) => v.start >= x.start && v.start < x.end);
  if (v.start + v.dur > s.end + 0.01) console.warn(`  ! ${v.id} runs past its section ${s.id} (${(v.start + v.dur).toFixed(2)} > ${s.end})`);
}
