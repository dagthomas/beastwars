// Mouse DPI x game sensitivity: eDPI and cm per 360°. Beastwars turns like
// Quake 3: m_yaw 0.022° per mouse count, times the sensitivity.

export const M_YAW = 0.022;

const ok = (n) => Number.isFinite(n) && n > 0;

/** eDPI: DPI x sensitivity (null if either is missing). */
export function eDpi(dpi, sens) {
  return ok(dpi) && ok(sens) ? dpi * sens : null;
}

/** Centimetres of mouse travel for a full 360° turn: 360 / (DPI/2.54 x m_yaw x sens). */
export function cmPer360(dpi, sens, yaw = M_YAW) {
  return ok(dpi) && ok(sens) ? 360 / ((dpi / 2.54) * yaw * sens) : null;
}

/** The same in inches. */
export function inPer360(dpi, sens, yaw = M_YAW) {
  const cm = cmPer360(dpi, sens, yaw);
  return cm == null ? null : cm / 2.54;
}
