// The HUD's match clock text (client/game.js hudClock).
//
// timelimit: minutes (0: none, the clock counts up); elapsedMs: match time
// played; suddenDeath: the room said a tie at the time limit plays on.
// A clock past its limit with no intermission is sudden death too (a player
// who joined after the room announced it), once it has been past long enough
// that the room would have ended a match that wasn't tied.
export const SUDDEN_DEATH_GRACE_MS = 2000;

export function matchClock({ timelimit, elapsedMs, phase, suddenDeath = false, intermission = false }) {
  if (phase !== 'match') return { text: 'WARMUP', low: false };
  const limitMs = timelimit * 60000;
  if (timelimit > 0 && !intermission && (suddenDeath || elapsedMs >= limitMs + SUDDEN_DEATH_GRACE_MS)) {
    return { text: 'SUDDEN DEATH', low: true, sudden: true };
  }
  let secs = timelimit > 0 ? Math.max(0, timelimit * 60 - elapsedMs / 1000) : elapsedMs / 1000;
  secs = Math.floor(secs);
  return { text: `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`, low: timelimit > 0 && secs <= 30 };
}
