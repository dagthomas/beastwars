// Range sliders for the menus: the filled part of the track follows the
// value (a CSS variable, --p, from 0 to 1), and some sliders show a value
// bubble over the thumb while dragged. Like select.js this is menu-only: a
// few listeners on each slider, nothing that runs on its own.

const VALUE = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
const done = new WeakSet();
let bubble = null;

/** Enhance every range input under root. Safe to call again. */
export function enhanceRanges(root = document) {
  for (const r of root.querySelectorAll?.('input[type=range]') ?? []) enhanceRange(r);
}

function fill(r) {
  const min = r.min === '' ? 0 : Number(r.min), max = r.max === '' ? 100 : Number(r.max);
  const p = max > min ? (Number(VALUE.get.call(r)) - min) / (max - min) : 0;
  r.style.setProperty('--p', String(Math.max(0, Math.min(1, p)).toFixed(4)));
}

// what the bubble says: data-bubble="raw" the value (+ data-unit),
// data-bubble="#id" that element's value (a paired number field), else a
// percentage (volumes); the proportion sliders show their row's text
function bubbleText(r) {
  const v = Number(r.value), b = r.dataset.bubble;
  if (b === 'raw') return `${v}${r.dataset.unit || ''}`;
  if (b?.startsWith('#')) return `${document.getElementById(b.slice(1))?.value ?? v}${r.dataset.unit || ''}`;
  const row = r.closest('.slider');
  if (row) return row.querySelector('.v')?.textContent || `${Math.round(v * 100)}%`;
  return `${Math.round(v * 100)}%`;
}
const wantsBubble = (r) => r.dataset.bubble !== 'off' && (r.dataset.bubble != null || /^set-(vol|mic-gain)/.test(r.id) || !!r.closest('.slider'));

function showBubble(r) {
  if (!bubble) {
    bubble = document.createElement('div');
    bubble.className = 'ui-bubble';
    bubble.setAttribute('aria-hidden', 'true');
  }
  if (!bubble.isConnected) document.body.appendChild(bubble);
  const rect = r.getBoundingClientRect();
  const p = Number(r.style.getPropertyValue('--p')) || 0;
  const THUMB = 16;
  bubble.textContent = bubbleText(r);
  bubble.style.left = `${rect.left + THUMB / 2 + p * (rect.width - THUMB)}px`;
  bubble.style.top = `${rect.top - 6}px`;
  bubble.classList.add('on');
}
const hideBubble = () => bubble?.classList.remove('on');

function enhanceRange(r) {
  if (done.has(r)) return;
  done.add(r);
  r.classList.add('ui-range');
  // code that sets .value (Settings opening, a double-click reset) moves the fill
  Object.defineProperty(r, 'value', {
    configurable: true,
    get() { return VALUE.get.call(this); },
    set(v) { VALUE.set.call(this, v); fill(this); },
  });
  let dragging = false;
  r.addEventListener('input', () => { fill(r); if (dragging) showBubble(r); });
  r.addEventListener('change', () => fill(r));
  if (wantsBubble(r)) {
    const end = () => {
      dragging = false;
      hideBubble();
      removeEventListener('pointerup', end, true);
      removeEventListener('pointercancel', end, true);
    };
    r.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      dragging = true;
      // (the value jumps to the pointer after this event)
      requestAnimationFrame(() => { if (dragging) showBubble(r); });
      addEventListener('pointerup', end, true);
      addEventListener('pointercancel', end, true);
    });
  }
  fill(r);
}

/**
 * A slider and a number field showing the same setting. The number field is
 * the one the game's handlers listen to ('change'); the slider drives it.
 * toNum maps a slider position to the setting, toRange back (for non-linear
 * sliders). Setting num.value from code moves the slider too.
 */
export function pairRange(range, num, { toNum = (v) => v, toRange = (v) => v } = {}) {
  let driving = false;
  range.addEventListener('input', () => {
    driving = true;
    num.value = String(toNum(Number(range.value)));
    num.dispatchEvent(new Event('change', { bubbles: true }));
    driving = false;
  });
  const follow = () => {
    if (driving || num.value === '') return;
    const v = Number(num.value);
    if (Number.isFinite(v)) range.value = String(toRange(v));
  };
  num.addEventListener('input', follow);
  num.addEventListener('change', follow);
  Object.defineProperty(num, 'value', {
    configurable: true,
    get() { return VALUE.get.call(this); },
    set(v) { VALUE.set.call(this, v); follow(); },
  });
  follow();
}