// Medals: flair for a stylish frag or shot, awarded by the room (room.js)
// and shown by the client. Each is worth some style points, kept apart from
// frags (the frag limit still decides a match) and shown as tokens on the
// scoreboard and at the end of the match.
export const MEDALS = {
  firstblood: { name: 'First Blood', points: 1, color: 0xff4a4a, text: 'the first kill of the match' },
  multikill: { name: 'Multikill', points: 2, color: 0xffd166, text: 'two kills in 3 seconds' },
  megakill: { name: 'Megakill', points: 4, color: 0xff7a1a, text: 'three or more kills in a row, fast' },
  airrocket: { name: 'Airshot', points: 3, color: 0xff8a40, text: 'a direct rocket on someone in the air' },
  airgrenade: { name: 'Air Grenade', points: 4, color: 0xa8ff60, text: 'a direct grenade on someone in the air' },
  impressive: { name: 'Impressive', points: 2, color: 0x40ff70, text: 'two rail hits in a row' },
  humiliation: { name: 'Humiliation', points: 3, color: 0xff5ad8, text: 'a Gauntlet kill' },
};
export const MEDAL_ORDER = ['megakill', 'multikill', 'airgrenade', 'airrocket', 'impressive', 'humiliation', 'firstblood'];
