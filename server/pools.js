// Server-hosted arenas are capped per pool: 1v1 (mode 'tourney') rooms are
// cheap (two players, no bots as a rule), the rest (FFA, TDM, CTF, RA, CA,
// Freeze Tag) usually run with bots and cost several times more.
// BEASTWARS_MAX_ROOMS_DUEL / BEASTWARS_MAX_ROOMS set the caps.

export const POOLS = ['duel', 'arena'];
export const POOL_NAMES = { duel: '1v1', arena: 'FFA / team' };

export const poolOf = (mode) => (mode === 'tourney' ? 'duel' : 'arena');

export function poolCaps(env = process.env) {
  const n = (v, d) => { const x = Number(v ?? d); return Number.isFinite(x) ? Math.max(0, Math.floor(x)) : d; };
  return { duel: n(env.BEASTWARS_MAX_ROOMS_DUEL, 10), arena: n(env.BEASTWARS_MAX_ROOMS, 5) };
}

export function fullText(pool, caps) {
  return `Our ${POOL_NAMES[pool]} servers are full (${caps[pool]} arenas)`;
}

// why a room may not switch from mode `from` to `to`, or null if it may
export function poolRefusal({ counts, caps }, from, to) {
  const a = poolOf(from), b = poolOf(to);
  if (a === b || counts[b] < caps[b]) return null;
  return `${fullText(b, caps)}: can't switch this arena to that mode now`;
}
