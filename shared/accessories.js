// Accessories: cosmetic gear a beast wears (hats, glasses, neckwear, back
// pieces), one per slot. Unlocked with badges (medals) earned in matches;
// the count is kept in the browser for now (client/unlocks.js), so the
// server only checks that an equipped id exists and sits in its slot.
// Purely cosmetic: gear never changes the hitbox or the beast's height.

export const ACC_SLOTS = ['head', 'eyes', 'neck', 'back', 'armor'];
export const ACC_SLOT_LABELS = { head: 'Head', eyes: 'Eyes', neck: 'Neck', back: 'Back', armor: 'Armour' };

// id: { slot, label, cost (badges earned to unlock it; 0 = a starter) }
export const ACCESSORIES = {
  cap: { slot: 'head', label: 'Cap', cost: 0 },
  party: { slot: 'head', label: 'Party hat', cost: 0 },
  beanie: { slot: 'head', label: 'Beanie', cost: 5 },
  cowboy: { slot: 'head', label: 'Cowboy hat', cost: 15 },
  tophat: { slot: 'head', label: 'Top hat', cost: 30 },
  viking: { slot: 'head', label: 'Viking helmet', cost: 60 },
  crown: { slot: 'head', label: 'Crown', cost: 100 },
  specs: { slot: 'eyes', label: 'Round specs', cost: 0 },
  shades: { slot: 'eyes', label: 'Shades', cost: 5 },
  aviators: { slot: 'eyes', label: 'Aviators', cost: 12 },
  monocle: { slot: 'eyes', label: 'Monocle', cost: 40 },
  bandana: { slot: 'neck', label: 'Bandana', cost: 0 },
  bowtie: { slot: 'neck', label: 'Bow tie', cost: 8 },
  collar: { slot: 'neck', label: 'Spiked collar', cost: 20 },
  chain: { slot: 'neck', label: 'Gold chain', cost: 25 },
  backpack: { slot: 'back', label: 'Backpack', cost: 0 },
  cape: { slot: 'back', label: 'Cape', cost: 50 },
  jetpack: { slot: 'back', label: 'Jetpack', cost: 75 },
  // armour, after the character cards (sculpted: tools/beastparts/parts_gear.py)
  harness: { slot: 'armor', label: 'Harness', cost: 0 },
  mech: { slot: 'armor', label: 'Mech plates', cost: 20 },
  servo: { slot: 'armor', label: 'Servo frame', cost: 45 },
};

// { slot: id } with only known ids in their own slot
export function sanitizeAcc(acc) {
  const out = {};
  if (!acc || typeof acc !== 'object' || Array.isArray(acc)) return out;
  for (const slot of ACC_SLOTS) {
    const id = acc[slot];
    if (typeof id === 'string' && Object.hasOwn(ACCESSORIES, id) && ACCESSORIES[id].slot === slot) out[slot] = id;
  }
  return out;
}

export const isUnlocked = (id, badges) => Object.hasOwn(ACCESSORIES, id) && (Number(badges) || 0) >= ACCESSORIES[id].cost;
// what crossing from `before` to `after` badges unlocks
export function newlyUnlocked(before, after) {
  return Object.keys(ACCESSORIES).filter((id) => ACCESSORIES[id].cost > before && ACCESSORIES[id].cost <= after);
}
// the next unlock after `badges` (null when everything is unlocked)
export function nextUnlock(badges) {
  let best = null;
  for (const [id, a] of Object.entries(ACCESSORIES)) if (a.cost > badges && (!best || a.cost < ACCESSORIES[best].cost)) best = id;
  return best;
}
