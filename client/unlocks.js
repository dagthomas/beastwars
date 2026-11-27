// Gear unlocks: badges (medals) the local player earned, counted in this
// browser (localStorage) for now. Every accessory has a badge threshold
// (shared/accessories.js); crossing one unlocks it. Nothing here is checked
// by the server: gear is cosmetic and it accepts any valid equipped id.
import { ACCESSORIES, ACC_SLOTS, isUnlocked, newlyUnlocked } from '/shared/accessories.js';

const KEY = 'beastwars.badges', SEEN = 'beastwars.gearSeen';

function read(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}
function write(key, v) {
  try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* private mode, full */ }
}

// { total, byType: { medal: count } }
export function badgeStats() {
  const v = read(KEY);
  const total = v && Number.isFinite(Number(v.total)) ? Math.max(0, Math.floor(Number(v.total))) : 0;
  const byType = {};
  if (v && v.byType && typeof v.byType === 'object') {
    for (const [k, n] of Object.entries(v.byType)) if (/^[a-z0-9_]{1,24}$/i.test(k) && Number.isFinite(Number(n))) byType[k] = Math.max(0, Math.floor(Number(n)));
  }
  return { total, byType };
}

// one more badge earned: returns the accessory ids it unlocked
export function recordBadge(type) {
  const s = badgeStats();
  const before = s.total;
  s.total++;
  const k = /^[a-z0-9_]{1,24}$/i.test(String(type)) ? String(type) : 'other';
  s.byType[k] = (s.byType[k] || 0) + 1;
  write(KEY, s);
  return newlyUnlocked(before, s.total);
}

export const unlocked = (id) => isUnlocked(id, badgeStats().total);

// unlocked since the Gear tab last showed them (the NEW tags)
export function unseenUnlocks() {
  const seen = new Set(read(SEEN) || []);
  const total = badgeStats().total;
  return Object.keys(ACCESSORIES).filter((id) => ACCESSORIES[id].cost > 0 && isUnlocked(id, total) && !seen.has(id));
}
export function markSeen(ids) {
  const seen = new Set(read(SEEN) || []);
  for (const id of ids) seen.add(id);
  write(SEEN, [...seen]);
}

// gear that is equipped but not (or no longer) unlocked here comes off
export function wearable(acc) {
  const total = badgeStats().total, out = {};
  for (const slot of ACC_SLOTS) if (acc?.[slot] && isUnlocked(acc[slot], total)) out[slot] = acc[slot];
  return out;
}
