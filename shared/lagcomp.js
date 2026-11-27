// One interpolation for both ends of lag compensation (Unlagged's rule:
// the server rewinds with exactly the maths the client drew with).
//
// The client draws a remote player at renderTime = serverTime - interpDelay
// between two of the samples it received (client/game.js interpolate); the
// fire command carries that renderTime (vt) and the server rewinds every
// other player to it over its own history of the same samples
// (shared/room.js rewound). Both call sampleAt, so for the same samples and
// the same time they land on the same point: a cubic Hermite through the
// two samples using their velocities (it follows strafe and jump curves),
// a straight line when the velocities don't explain the move (pads,
// knockback, landing), and a short extrapolation (at most EXTRAP_MS) past
// the newest sample.

export const EXTRAP_MS = 100;

// The client's render delay for the remote players, from how old each one's
// samples are when they reach it (lags, ms): one snapshot interval and a
// little (SNAP_MARGIN: 62 Hz snapshots) past the typical player's, so their newest sample is nearly always ahead
// of render time. A laggier one is covered up to OUTLIER_MS more and drawn
// extrapolated beyond that (well inside EXTRAP_MS), rather than drawing
// everyone that far in the past for one bad connection.
export const OUTLIER_MS = 60;
export const SNAP_MARGIN = 22;
export function renderDelay(lags, min = 30, max = 250) {
  if (!lags.length) return min;
  const s = [...lags].sort((a, b) => a - b);
  const median = s[(s.length - 1) >> 1];
  return Math.max(min, Math.min(max, Math.min(s[s.length - 1], median + OUTLIER_MS) + SNAP_MARGIN));
}
const DEG_WRAP = (d) => d - 360 * Math.round(d / 360);

// s: samples sorted by .t, each { t, o: [x, y, z], v: [vx, vy, vz], a: [pitch, yaw] }.
// Writes out.o / out.v / out.a (arrays) and returns the later of the two
// samples (its discrete state, crouch / ground / weapon, is what's drawn),
// or null when there are none.
export function sampleAt(s, rt, out) {
  if (!s.length) return null;
  let a = s[0], b = s[0];
  for (let i = 0; i < s.length; i++) {
    if (s[i].t <= rt) a = s[i];
    if (s[i].t >= rt) {
      // (samples sharing a time stamp: the newest one counts)
      while (i + 1 < s.length && s[i + 1].t === s[i].t) i++;
      b = s[i];
      break;
    }
    b = s[i];
  }
  const f = b.t > a.t ? Math.max(0, Math.min(1, (rt - a.t) / (b.t - a.t))) : 1;
  const T = (b.t - a.t) / 1000;
  let hermite = T > 0 && T < 0.25;
  if (hermite) {
    for (let k = 0; k < 3; k++) {
      const guess = a.o[k] + (a.v[k] + b.v[k]) * 0.5 * T;
      if (Math.abs(guess - b.o[k]) > 24) { hermite = false; break; }
    }
  }
  const f2 = f * f, f3 = f2 * f;
  const h00 = 2 * f3 - 3 * f2 + 1, h10 = f3 - 2 * f2 + f, h01 = -2 * f3 + 3 * f2, h11 = f3 - f2;
  for (let k = 0; k < 3; k++) {
    out.o[k] = hermite
      ? h00 * a.o[k] + h10 * T * a.v[k] + h01 * b.o[k] + h11 * T * b.v[k]
      : a.o[k] + (b.o[k] - a.o[k]) * f;
    out.v[k] = a.v[k] + (b.v[k] - a.v[k]) * f;
  }
  // past the newest sample: carry on along its velocity for a moment
  if (rt > b.t && b === s[s.length - 1]) {
    const dt = Math.min(EXTRAP_MS, rt - b.t) / 1000;
    for (let k = 0; k < 3; k++) out.o[k] = b.o[k] + b.v[k] * dt;
  }
  out.a[0] = a.a[0] + (b.a[0] - a.a[0]) * f;
  out.a[1] = a.a[1] + DEG_WRAP(b.a[1] - a.a[1]) * f;
  return b;
}
