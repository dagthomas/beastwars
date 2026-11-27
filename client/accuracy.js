// Best accuracy per weapon in the match: for each weapon, the player with the
// highest hit rate (hits / shots, shared/room.js stats: sh and hi, shotgun
// pellets one by one) among those who fired it enough to count. Their
// icon shows over their head in the match (render/badges.js) and in the
// line-up at the end (render/victory.js).
import { WEAPONS } from '/shared/game.js';

// shots before a weapon's accuracy counts (shotgun: pellets, 11 a shot)
const MIN_SHOTS = { mg: 40, sg: 44, gl: 6, rl: 8, lg: 60, rg: 5, pg: 30, bfg: 4 };

// players: [{ id, stats }] -> Map id -> [{ w, pct }] (best first by weapon order)
export function accuracyAwards(players) {
  const best = new Map(); // weapon -> { id, acc }
  for (const p of players) {
    const st = p.stats;
    if (!st?.sh) continue;
    for (const w of Object.keys(MIN_SHOTS)) {
      const sh = st.sh[w] || 0, hi = st.hi?.[w] || 0;
      if (sh < MIN_SHOTS[w] || !hi) continue;
      const acc = hi / sh;
      const b = best.get(w);
      if (!b || acc > b.acc) best.set(w, { id: p.id, acc });
    }
  }
  const out = new Map();
  for (const w of Object.keys(WEAPONS)) {
    const b = best.get(w);
    if (!b) continue;
    if (!out.has(b.id)) out.set(b.id, []);
    out.get(b.id).push({ w, pct: Math.round(b.acc * 100) });
  }
  return out;
}
