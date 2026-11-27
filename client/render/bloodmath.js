// Blood tuning: pure numbers (no three.js), so the mapping from a hit's
// damage to spray, wounds and their decay is unit tested (test/blood.test.js).
//
// Blood setting: 'full' (default), 'reduced' (fewer particles, no floor
// drops) or 'off' (no blood at all; gibs become a neutral puff).

export const SPRAY_MIN = 15;   // a hit this big sprays from where it landed
export const WOUND_MIN = 25;   // and this big opens a bleeding wound
export const MAX_WOUNDS = 3;   // per player
const WOUND_MIN_S = 1.5;
const WOUND_MAX_S = 6;
export const DROP_CAP = 64;    // floor drops alive at once (the oldest is reused)
export const DROP_LIFE = [4, 6]; // seconds a floor drop lasts (fading out at the end)

export const bloodLevel = (v) => (v === 'off' ? 0 : v === 'reduced' ? 1 : 2);
// particle count multiplier for a blood level
export const bloodScale = (level) => (level >= 2 ? 1 : level === 1 ? 0.45 : 0);

const clamp01 = (x) => Math.max(0, Math.min(1, x));

// 0 at the spray threshold .. 1 at 100+ damage (a direct rocket, a rail)
export const severity = (dmg) => clamp01((dmg - SPRAY_MIN) / (100 - SPRAY_MIN));

// The directional spray on a hit: how many droplets (before budget()), how
// big and how fast. A machine-gun bullet (7) sprays nothing, a shotgun blast
// or plasma a little, a rail (100) or a direct rocket a lot.
export function sprayParams(dmg, level = 2) {
  if (dmg < SPRAY_MIN || level <= 0) return { count: 0, mist: 0, size: 0, speed: 0, life: 0 };
  const s = severity(dmg);
  const k = bloodScale(level);
  return {
    count: Math.max(3, Math.round((8 + 34 * s) * k)),  // 8 .. 42 droplets
    mist: Math.max(1, Math.round((2 + 8 * s) * k)),     // 2 .. 10 fading puffs
    size: 1.3 + 1.9 * s,                               // droplet radius 1.3 .. 3.2
    speed: 170 + 330 * s,                              // 170 .. 500 u/s along the shot
    life: 0.6 + 0.6 * s,                               // gone in 0.6 .. 1.2 s
  };
}

// How long a wound bleeds: nothing below WOUND_MIN, 1.5 s at 25 up to 6 s at
// 100 or more (a little faster than linear at the low end, so a shotgun
// blast bleeds briefly and a rail properly).
export function woundDuration(dmg) {
  if (dmg < WOUND_MIN) return 0;
  const x = clamp01((dmg - WOUND_MIN) / (100 - WOUND_MIN));
  return WOUND_MIN_S + (WOUND_MAX_S - WOUND_MIN_S) * Math.sqrt(x);
}

// How strongly a wound bleeds at time t of its duration (1 .. 0)
export const woundIntensity = (t, dur) => (dur > 0 ? Math.pow(clamp01(1 - t / dur), 1.4) : 0);

// Drips per second from a wound of this damage at full intensity
export const dripRate = (dmg) => 3 + 9 * clamp01((dmg - WOUND_MIN) / 75);

// Seconds until the next squirt (a pulse of a few droplets), shorter for
// worse wounds; weak wounds (intensity below 0.35) only drip
export const squirtGap = (dmg) => 0.9 - 0.45 * clamp01((dmg - WOUND_MIN) / 75);

// Healing shortens wounds: every point healed takes 0.12 s off what is left
// (a 25 health = 3 s); 50 or more in one go (large health, mega) stops them.
export function healedRemaining(remaining, amount) {
  if (amount >= 50) return 0;
  return Math.max(0, remaining - Math.max(0, amount) * 0.12);
}

// The screen-edge pulse on your own wounds: opacity at time `t` (seconds)
// for a bleed strength 0..1. With reduced flashing it's a steady faint tint.
export function selfTint(strength, t, reduceFlash) {
  if (strength <= 0) return 0;
  if (reduceFlash) return 0.1 * clamp01(strength);
  // a heartbeat: two quick beats, then a rest (about 80 bpm)
  const ph = (t * 1.35) % 1;
  const beat = Math.max(Math.exp(-((ph - 0.08) ** 2) / 0.003), 0.7 * Math.exp(-((ph - 0.3) ** 2) / 0.003));
  return clamp01(strength) * (0.1 + 0.26 * beat);
}
