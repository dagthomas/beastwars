// Pro mode: forced enemy colours (CPMA / Quake Live cg_enemyColor). Every
// other player who is an enemy is drawn in one colour you choose, whatever
// beast they picked, optionally "bright" (glowing, like QL's bright skins)
// so they pop out of dark corners. In team modes teammates keep their own
// look, unless a teammate colour is forced too. Relative to the local
// player; a spectator sees everyone as they are.
//
// settings.enemyColors = { enabled, color: '#rrggbb', bright, team, teamColor: '#rrggbb' }

export const ENEMY_SWATCHES = [
  ['#39ff14', 'Neon green'], ['#00ffff', 'Cyan'], ['#ff00ff', 'Magenta'], ['#ffff00', 'Yellow'],
  ['#ff3b30', 'Red'], ['#2f7bff', 'Blue'], ['#ff8c00', 'Orange'], ['#ffffff', 'White'],
];

export const ENEMY_DEFAULT = { enabled: false, color: '#39ff14', bright: true, team: false, teamColor: '#2f7bff' };

const HEX = /^#[0-9a-f]{6}$/;
const hexOr = (v, d) => (typeof v === 'string' && HEX.test(v.toLowerCase()) ? v.toLowerCase() : d);

/** Clean up saved enemy colour settings. */
export function sanitizeEnemyColors(ec) {
  const s = ec && typeof ec === 'object' ? ec : {};
  return {
    enabled: s.enabled === true,
    color: hexOr(s.color, ENEMY_DEFAULT.color),
    bright: s.bright !== false,
    team: s.team === true,
    teamColor: hexOr(s.teamColor, ENEMY_DEFAULT.teamColor),
  };
}

const TEAMS = new Set(['red', 'blue']);

/**
 * Is `other` an enemy of `me`? Null when it doesn't apply (no local player,
 * spectating, the player is me or a spectator). In team modes the other team
 * is the enemy; otherwise (FFA, duel...) everyone else is.
 */
export function isEnemy(me, other, teamMode) {
  if (!me || !other || other.id === me.id) return null;
  if (me.team === 'spectator' || other.team === 'spectator') return null;
  if (teamMode && TEAMS.has(me.team) && TEAMS.has(other.team)) return me.team !== other.team;
  return true;
}

/**
 * The forced look for `other` as `me` sees it: { color: 0xrrggbb, bright } or
 * null to draw them as they chose.
 */
export function forcedLook(ec, me, other, teamMode) {
  const s = sanitizeEnemyColors(ec);
  const enemy = isEnemy(me, other, teamMode);
  if (enemy === null) return null;
  if (enemy) return s.enabled ? { color: parseInt(s.color.slice(1), 16), bright: s.bright } : null;
  return s.team ? { color: parseInt(s.teamColor.slice(1), 16), bright: s.bright } : null;
}

/** A key that changes whenever the forced look does ('' = none). */
export const lookKey = (look) => (look ? `${look.color}|${look.bright ? 1 : 0}` : '');

const mix = (c, t, k) => {
  let out = 0;
  for (const sh of [16, 8, 0]) {
    const a = (c >> sh) & 255, b = (t >> sh) & 255;
    out |= Math.round(a + (b - a) * k) << sh;
  }
  return out;
};

/**
 * Their appearance in the forced colour: the coat in it, belly a paler and
 * accent a darker shade of it (so the beast still reads as a beast), face
 * paint off. Shape, species and parts stay theirs.
 */
export function forcedAppearance(appearance, color) {
  return { ...(appearance || {}), fur: color, belly: mix(color, 0xffffff, 0.35), accent: mix(color, 0x000000, 0.55), face: 'none' };
}
