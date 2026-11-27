// Pro mode: per-weapon mouse sensitivity (like the "weapon 7; sensitivity 2"
// binds of Q3 pro configs). settings.weaponSens = { enabled, gt: 2.5, rg: null, ... }:
// a number is that weapon's own sensitivity, null (or missing) uses the
// global one. Off, or for spectators, everything uses the global sensitivity.

import { WEAPON_ORDER } from '../shared/game.js';

export const SENS_MIN = 0.05;
export const SENS_MAX = 50;

/** A sensitivity clamped to the allowed range, or null if it isn't a number. */
export function clampSens(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.max(SENS_MIN, Math.min(SENS_MAX, n));
}

/** Clean up a saved weaponSens: { enabled: bool, [weapon]: number|null } for every weapon. */
export function sanitizeWeaponSens(ws) {
  const src = ws && typeof ws === 'object' ? ws : {};
  const out = { enabled: src.enabled === true };
  for (const w of WEAPON_ORDER) out[w] = clampSens(src[w]);
  return out;
}

/**
 * The sensitivity mouse look uses: the held weapon's own value when pro mode
 * is on and that weapon has one, else the global sensitivity.
 */
export function lookSensitivity(s, weapon, { spectating = false } = {}) {
  const global = clampSens(s?.sensitivity) ?? 3;
  const ws = s?.weaponSens;
  if (spectating || !ws?.enabled || !weapon || !WEAPON_ORDER.includes(weapon)) return global;
  return clampSens(ws[weapon]) ?? global;
}
