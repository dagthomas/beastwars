// Flat 2D icons (inline SVG) for weapons, items and powerups. Weapons are
// letters (RL, LG...) or side-on silhouettes drawn on a 64x24 grid, both
// filled with currentColor.
import { settings } from '../settings.js';

const W = (d, extra = '') => `<svg class="ico wico" viewBox="0 0 64 24" aria-hidden="true"><path fill="currentColor" d="${d}"/>${extra}</svg>`;

const WEAPON_PICTURES = {
  // chainsaw: rear handle loop, engine block, wrap handle, a long toothed bar
  gt: W('M2 9h3v-3h7v3h2l1-3h10l2 2v8h-2l-1 2H5l-3-2z M5 9v5h7V9z M28 9h30a4 4 0 0 1 0 8H28z M30 7l2 2 2-2 2 2 2-2 2 2 2-2 2 2 2-2 2 2 2-2 2 2 2-2 2 2 2-2v2H30z M30 19l2-2 2 2 2-2 2 2 2-2 2 2 2-2 2 2 2-2 2 2 2-2 2 2 2-2 2 2v-2H30z',
    '<path d="M30 13h26" stroke="rgba(0,0,0,.35)" stroke-width="1.2"/>'),
  // machine gun: stock, body, magazine, long barrel
  mg: W('M4 10l8-2h10l2-2h14v4h20v3H38v2h-6l-2 7h-5l1-7h-4l-2 3h-6l-2-3H4z'),
  // shotgun: twin barrels, pump and wooden stock
  sg: W('M3 12l10-3h14v-2h33v3H34v3h26v3H30l-1 5h-6l1-5h-4l-3 2H3z'),
  // grenade launcher: fat tube with a drum
  gl: W('M5 11l9-2h6a6 6 0 0 1 12 0h26v8H32a6 6 0 0 1-12 0h-2l-2 4h-5l1-4H5z', '<circle cx="26" cy="13" r="3" fill="rgba(0,0,0,.35)"/>'),
  // rocket launcher: long tube, sight, fins at the back
  rl: W('M2 8l5 2h53l2-2v10l-2-2H44l-2 6h-5l1-6h-8l-2 4h-5l1-4H7l-5 2z M30 5h8v3h-8z'),
  // lightning gun: coiled body with a bolt at the muzzle
  lg: W('M4 11l8-2h30v8H28l-2 5h-5l1-5h-6l-2 2H4z M18 7h3v12h-3z M25 7h3v12h-3z M32 7h3v12h-3z M44 7l12 5-7 1 10 6-14-5 6-1z'),
  // railgun: long slim barrel with twin rails and scope
  rg: W('M3 12l9-2h50v4H40v2h-8l-2 5h-5l1-5h-6l-2 2H3z M16 8h38v1H16z M16 15h38v1H16z M24 5h10v3H24z'),
  // plasma gun: blocky body with energy cells on top
  pg: W('M5 11l7-3h36l6 3h6v4h-6l-6 2H30l-2 5h-5l1-5h-6l-2 2H5z M16 4h4v4h-4z M24 4h4v4h-4z M32 4h4v4h-4z'),
  // BFG: huge chunky cannon with a glowing core
  bfg: W('M3 9l8-3h34l7 3h9v8h-9l-7 3H34l-2 4h-6l1-4h-5l-2 2H3z', '<circle cx="54" cy="13" r="3.5" fill="rgba(160,255,160,.9)"/>'),
};

// Weapons as letters (the default, like Quake players write them: RL, LG,
// RG...) in the HUD's display font, on the same 64x24 grid as the pictures;
// Settings > HUD & crosshair can switch back to the silhouettes
const WEAPON_ABBR = { gt: 'GT', mg: 'MG', sg: 'SG', gl: 'GL', rl: 'RL', lg: 'LG', rg: 'RG', pg: 'PG', bfg: 'BFG' };
const L = (t) => `<svg class="ico wico wabbr" viewBox="0 0 64 24" aria-hidden="true"><text x="32" y="20.5" text-anchor="middle" font-family="'Russo One', 'Arial Black', Impact, sans-serif" font-size="${t.length > 2 ? 19 : 22}" letter-spacing="1" fill="currentColor">${t}</text></svg>`;
export const WEAPON_ICONS = {};
for (const w of Object.keys(WEAPON_PICTURES)) {
  Object.defineProperty(WEAPON_ICONS, w, { enumerable: true, get: () => (settings.weaponIcons === 'pictures' ? WEAPON_PICTURES[w] : L(WEAPON_ABBR[w])) });
}

const S = (body, vb = '0 0 24 24') => `<svg class="ico" viewBox="${vb}" aria-hidden="true">${body}</svg>`;

export const ICONS = {
  health: S('<path fill="currentColor" d="M9 2h6v7h7v6h-7v7H9v-7H2V9h7z"/>'),
  armor: S('<path fill="currentColor" d="M12 2l9 3v6c0 5.5-3.8 9.7-9 11-5.2-1.3-9-5.5-9-11V5z"/><path fill="rgba(0,0,0,.25)" d="M12 5v14c3.4-1.1 6-4.2 6-8V7z"/>'),
  skull: S('<path fill="currentColor" d="M12 2c5 0 9 3.6 9 8.3 0 2.8-1.4 4.6-3 5.7V20h-3v-2h-2v2h-2v-2H9v2H6v-4c-1.6-1.1-3-2.9-3-5.7C3 5.6 7 2 12 2zm-3.5 8a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm7 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4z"/>'),
  quad: S('<path fill="currentColor" d="M12 1l10 11-10 11L2 12z"/><path fill="rgba(255,255,255,.55)" d="M12 5l6 7-6 7-6-7z"/>'),
  battlesuit: S('<path fill="currentColor" d="M7 3h10l3 4-2 3v11H6V10L4 7z"/><path fill="rgba(0,0,0,.3)" d="M9 11h6v2H9z"/>'),
  haste: S('<path fill="currentColor" d="M3 17l7-1 2-7 4 2 5-6 1 8-4 1-1 5H7z"/><path fill="currentColor" opacity=".5" d="M1 8h6v2H1zM2 12h5v2H2z"/>'),
  invis: S('<path fill="currentColor" opacity=".55" d="M12 3c4.4 0 8 3.4 8 7.7V21l-2.7-2-2.6 2-2.7-2-2.7 2-2.6-2L4 21V10.7C4 6.4 7.6 3 12 3z"/><circle cx="9" cy="10" r="1.6" fill="#000"/><circle cx="15" cy="10" r="1.6" fill="#000"/>'),
  regen: S('<circle cx="12" cy="12" r="10" fill="currentColor" opacity=".35"/><path fill="currentColor" d="M10 4h4v6h6v4h-6v6h-4v-6H4v-4h6z"/>'),
  flight: S('<path fill="currentColor" d="M12 12c-3-5-7-7-11-6 2 2 3 4 3 6 2-1 5-1 8 0zm0 0c3-5 7-7 11-6-2 2-3 4-3 6-2-1-5-1-8 0z"/><circle cx="12" cy="14" r="2.5" fill="currentColor"/>'),
  ammo: S('<path fill="currentColor" d="M5 9h4v12H5zM10 7h4v14h-4zM15 9h4v12h-4z"/><path fill="currentColor" opacity=".6" d="M5 7l2-4 2 4zM10 5l2-4 2 4zM15 7l2-4 2 4z"/>'),
  trophy: S('<path fill="currentColor" d="M6 3h12v3h3c0 4-2 6-5 6.5A5 5 0 0 1 13 15v3h4v3H7v-3h4v-3a5 5 0 0 1-3-2.5C5 12 3 10 3 6h3zm0 5H5c.3 1.7 1 2.7 2 3.2zm12 0v3.2c1-.5 1.7-1.5 2-3.2z"/>'),
  gear: S('<path fill="currentColor" d="M10 2h4l.6 2.6 2.2 1 2.3-1.4 2.8 2.8-1.4 2.3 1 2.2L24 12v0l-2.6.6-1 2.2 1.4 2.3-2.8 2.8-2.3-1.4-2.2 1L14 22h-4l-.6-2.6-2.2-1-2.3 1.4-2.8-2.8 1.4-2.3-1-2.2L0 12l2.6-.6 1-2.2-1.4-2.3 2.8-2.8 2.3 1.4 2.2-1zM12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z"/>'),
  mouse: S('<path fill="currentColor" d="M11 2.1V9H5V8a7 7 0 0 1 6-5.9zM13 2.1A7 7 0 0 1 19 8v1h-6zM5 11h14v4a7 7 0 0 1-14 0z"/>'),
  play: S('<path fill="currentColor" d="M7 4l13 8-13 8z"/>'),
  hud: S('<path fill="none" stroke="currentColor" stroke-width="2" d="M3 8V4h4M17 4h4v4M21 16v4h-4M7 20H3v-4"/><path fill="currentColor" d="M11 7h2v3h-2zM11 14h2v3h-2zM7 11h3v2H7zM14 11h3v2h-3z"/>'),
  paw: S('<ellipse cx="12" cy="15.5" rx="5" ry="4.5" fill="currentColor"/><ellipse cx="5.5" cy="10" rx="2.2" ry="2.8" fill="currentColor"/><ellipse cx="18.5" cy="10" rx="2.2" ry="2.8" fill="currentColor"/><ellipse cx="9" cy="6" rx="2.2" ry="2.8" fill="currentColor"/><ellipse cx="15" cy="6" rx="2.2" ry="2.8" fill="currentColor"/>'),
  fullscreen: S('<path fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="square" d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>'),
  music: S('<path fill="currentColor" d="M9 3l11-2v14.5a3.5 3.5 0 1 1-2-3.16V5.4L11 6.7v10.8A3.5 3.5 0 1 1 9 14.34z"/>'),
  mic: S('<rect x="8.5" y="2" width="7" height="12" rx="3.5" fill="currentColor"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M5 11a7 7 0 0 0 14 0M12 18v4M8.5 22h7"/>'),
  mute: S('<path fill="currentColor" d="M3 9h4l5-5v16l-5-5H3z"/><path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" d="M15 9l6 6M21 9l-6 6"/>'),
  eye: S('<path fill="currentColor" d="M12 5C6.5 5 2.7 9.2 1 12c1.7 2.8 5.5 7 11 7s9.3-4.2 11-7c-1.7-2.8-5.5-7-11-7zm0 11.5a4.5 4.5 0 1 1 0-9 4.5 4.5 0 0 1 0 9z"/><circle fill="currentColor" cx="12" cy="12" r="2.2"/>'),
  sound: S('<path fill="currentColor" d="M3 9h4l5-5v16l-5-5H3z"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/>'),
  dice: S('<rect x="3" y="3" width="18" height="18" rx="4" fill="currentColor"/><g fill="#000" opacity=".55"><circle cx="8" cy="8" r="1.6"/><circle cx="16" cy="16" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="16" cy="8" r="1.6"/><circle cx="8" cy="16" r="1.6"/></g>'),
};

export function itemIcon(item) {
  if (item.startsWith('weapon_')) return WEAPON_ICONS[item.slice(7)] || ICONS.ammo;
  if (item.startsWith('ammo_')) return ICONS.ammo;
  if (item.startsWith('health')) return ICONS.health;
  if (item.startsWith('armor')) return ICONS.armor;
  if (item.startsWith('powerup_')) return ICONS[item.slice(8)] || ICONS.quad;
  return ICONS.ammo;
}

// medal art (shared/medals.js): a badge per medal, in currentColor
export const MEDAL_ICONS = {
  firstblood: S('<path fill="currentColor" d="M12 2c3 4.5 6 8 6 11.5a6 6 0 0 1-12 0C6 10 9 6.5 12 2z"/><path fill="rgba(255,255,255,.45)" d="M9.5 13.5a2.5 2.5 0 0 0 2.5 2.5v1.6a4 4 0 0 1-4-4z"/>'),
  multikill: S('<path fill="currentColor" d="M5 3l3 5-3 5h3l3-5-3-5zm6 0l3 5-3 5h3l3-5-3-5z"/><path fill="currentColor" opacity=".55" d="M4 16h16v2H4zm2 3h12v2H6z"/>'),
  megakill: S('<path fill="currentColor" d="M12 1l2.6 6.6L21 5l-2.6 6.8L23 15l-6.9.6L15 22l-3-5-3 5-1.1-6.4L1 15l4.6-3.2L3 5l6.4 2.6z"/><circle cx="12" cy="12.5" r="3" fill="rgba(0,0,0,.35)"/>'),
  airrocket: S('<path fill="currentColor" d="M14 3l7 0 0 7-3-2-5 5-3-3 5-5z"/><path fill="currentColor" d="M8 12l4 4-4 5-5-5z" opacity=".7"/><circle cx="6" cy="6" r="2" fill="currentColor" opacity=".5"/>'),
  airgrenade: S('<circle cx="11" cy="14" r="6" fill="currentColor"/><path fill="currentColor" d="M13 6h4v3h-4z"/><path fill="rgba(0,0,0,.3)" d="M6 13h10v2H6z"/><path fill="currentColor" opacity=".55" d="M18 2l3 3-2 1-2-2z"/>'),
  impressive: S('<path fill="currentColor" d="M12 2l3 6 6.5 1-4.7 4.5 1.1 6.5L12 17l-5.9 3 1.1-6.5L2.5 9 9 8z"/><path fill="rgba(255,255,255,.5)" d="M12 6l1.6 3.3 3.6.5-2.6 2.5.6 3.6L12 14.2z"/>'),
  humiliation: S('<path fill="currentColor" d="M7 9V5a2 2 0 0 1 4 0v3-4a2 2 0 0 1 4 0v4-2a2 2 0 0 1 4 0v7c0 4-3 7-7 7s-7-3-7-6v-3a2 2 0 0 1 2-2z"/>'),
};
