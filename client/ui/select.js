// A shadcn/ui-style select for the menus, built on the native <select>.
//
// The native element stays in the DOM (visually hidden) and stays the source
// of truth: the rest of the game keeps reading and writing .value and
// listening for 'change'. A picked item sets select.value and fires 'input'
// and 'change'; when code sets .value / .selectedIndex or rebuilds the
// options, the trigger follows (an instance-level value setter plus a
// MutationObserver on the options).
//
// Touch screens keep the native picker (it's better there). Nothing here
// runs during a match: the popover and its listeners only exist while one
// is open, and that only happens in the menus.

const COARSE = typeof matchMedia === 'function' ? matchMedia('(hover: none) and (pointer: coarse)') : { matches: false };
const SEARCH_MIN = 11; // a search box above lists longer than this (the maps)
const CLOSE_MS = 90;

const CHEVRON = '<svg class="ui-select-chev" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const CHECK = '<svg class="ui-opt-check" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const LENS = '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M10.5 10.5L14 14" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';

const VALUE = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
const INDEX = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex');

const instances = new WeakMap();
let seq = 0;
let current = null; // the open one

/** Is a custom select's popover open? (keyboard handlers elsewhere back off) */
export const selectOpen = () => !!current;

/** Enhance every <select> under root (or root itself). Safe to call again. */
export function enhanceSelects(root = document) {
  if (COARSE.matches) return;
  if (root instanceof HTMLSelectElement) { enhance(root); return; }
  for (const sel of root.querySelectorAll?.('select') ?? []) enhance(sel);
}

// the words of the <label> around a select, without the select's own text
function labelText(sel) {
  if (sel.getAttribute('aria-label')) return sel.getAttribute('aria-label');
  const lab = sel.labels?.[0] || sel.closest('label');
  if (!lab) return '';
  let s = '';
  for (const n of lab.childNodes) {
    if (n.nodeType === 3) s += n.textContent;
    else if (n.nodeType === 1 && n !== sel && !n.classList.contains('ui-select') && n.tagName !== 'SELECT' && n.tagName !== 'INPUT') s += n.textContent;
  }
  return s.replace(/\s+/g, ' ').trim();
}

function enhance(sel) {
  if (instances.has(sel) || sel.multiple || sel.size > 1 || 'native' in sel.dataset) return;
  const id = `ui-sel-${++seq}`;
  const trig = document.createElement('button');
  trig.type = 'button';
  trig.id = id;
  trig.className = 'ui-select';
  trig.setAttribute('role', 'combobox');
  trig.setAttribute('aria-haspopup', 'listbox');
  trig.setAttribute('aria-expanded', 'false');
  trig.setAttribute('aria-controls', `${id}-list`);
  trig.innerHTML = `<span class="ui-select-value"></span>${CHEVRON}`;
  const name = labelText(sel);
  if (name) trig.setAttribute('aria-label', name);
  if (sel.title) trig.title = sel.title;
  const valueEl = trig.firstChild;

  const inst = { sel, trig, id, pop: null, list: null, search: null, items: [], active: null, typed: '', typedAt: 0, keyAt: 0 };
  instances.set(sel, inst);

  inst.sync = () => {
    const o = sel.options[sel.selectedIndex];
    valueEl.textContent = o ? (o.label || o.text) : '';
    trig.classList.toggle('placeholder', !o);
    trig.disabled = sel.disabled;
  };

  // code that sets .value / .selectedIndex updates the trigger too
  for (const [prop, d] of [['value', VALUE], ['selectedIndex', INDEX]]) {
    Object.defineProperty(sel, prop, {
      configurable: true,
      get() { return d.get.call(this); },
      set(v) { d.set.call(this, v); inst.sync(); },
    });
  }
  sel.addEventListener('change', inst.sync);
  sel.addEventListener('focus', () => trig.focus());
  // options rebuilt, renamed ("Server (full)"), disabled...
  new MutationObserver(() => {
    inst.sync();
    if (current === inst) build(inst, true);
  }).observe(sel, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['disabled', 'label', 'selected', 'hidden'] });

  sel.classList.add('ui-native');
  sel.tabIndex = -1;
  sel.setAttribute('aria-hidden', 'true');
  sel.before(trig);
  inst.sync();

  // opens on press, like Radix; the click that follows is ignored. A click
  // with no press (a <label> passing its click on) only focuses.
  trig.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || trig.disabled) return;
    e.preventDefault();
    if (current === inst) close(inst, true);
    else { trig.focus({ preventScroll: true }); open(inst); }
  });
  trig.addEventListener('mousedown', (e) => e.preventDefault());
  trig.addEventListener('click', (e) => {
    e.preventDefault();
    if (e.detail === 0 && performance.now() - inst.keyAt > 400 && current !== inst) trig.focus({ preventScroll: true });
  });
  trig.addEventListener('keydown', (e) => {
    if (current === inst || trig.disabled) return;
    if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
      e.preventDefault();
      e.stopPropagation();
      inst.keyAt = performance.now();
      open(inst, e.key === 'ArrowUp' ? 'last-if-none' : null);
    }
  });
}

// ---------------------------------------------------------------- popover

function build(inst, keepQuery = false) {
  const { sel, id } = inst;
  const query = keepQuery && inst.search ? inst.search.value : '';
  const pop = inst.pop;
  pop.textContent = '';
  inst.items = [];
  inst.search = null;

  const nOpts = sel.options.length;
  if (nOpts >= SEARCH_MIN) {
    const box = document.createElement('div');
    box.className = 'ui-pop-search';
    box.innerHTML = `${LENS}<input type="text" autocomplete="off" spellcheck="false" placeholder="Search…" aria-label="Search" aria-controls="${id}-list" aria-autocomplete="list">`;
    pop.appendChild(box);
    inst.search = box.querySelector('input');
    inst.search.value = query;
    inst.search.addEventListener('input', () => filter(inst, true));
  }

  const list = inst.list = document.createElement('div');
  list.className = 'ui-pop-list';
  list.id = `${id}-list`;
  list.setAttribute('role', 'listbox');
  list.tabIndex = -1;
  list.setAttribute('aria-labelledby', id);
  let n = 0;
  const addOption = (o, parent) => {
    if (o.hidden) return;
    const it = document.createElement('div');
    it.className = 'ui-opt';
    it.id = `${id}-o${n++}`;
    it.setAttribute('role', 'option');
    it.dataset.i = o.index;
    const selected = o.index === sel.selectedIndex;
    const disabled = o.disabled || !!o.parentElement?.disabled;
    it.setAttribute('aria-selected', String(selected));
    if (disabled) it.setAttribute('aria-disabled', 'true');
    it.innerHTML = `${CHECK}<span class="ui-opt-text"></span>`;
    it.lastChild.textContent = o.label || o.text;
    it._text = (o.label || o.text).toLowerCase();
    it._group = o.parentElement?.tagName === 'OPTGROUP' ? o.parentElement.label.toLowerCase() : '';
    it._disabled = disabled;
    parent.appendChild(it);
    inst.items.push(it);
  };
  for (const child of sel.children) {
    if (child.tagName === 'OPTGROUP') {
      const g = document.createElement('div');
      g.className = 'ui-pop-group';
      g.setAttribute('role', 'group');
      const head = document.createElement('div');
      head.className = 'ui-pop-label';
      head.id = `${id}-g${n++}`;
      head.textContent = child.label;
      g.setAttribute('aria-labelledby', head.id);
      g.appendChild(head);
      for (const o of child.children) if (o.tagName === 'OPTION') addOption(o, g);
      list.appendChild(g);
    } else if (child.tagName === 'OPTION') addOption(child, list);
  }
  const empty = document.createElement('div');
  empty.className = 'ui-pop-empty';
  empty.textContent = 'Nothing matches';
  empty.hidden = true;
  list.appendChild(empty);
  inst.empty = empty;
  pop.appendChild(list);

  list.addEventListener('pointermove', (e) => {
    const it = e.target.closest('.ui-opt');
    if (it && !it._disabled && it !== inst.active) setActive(inst, it, false);
  });
  list.addEventListener('click', (e) => {
    const it = e.target.closest('.ui-opt');
    if (it) pick(inst, it);
  });
  // keep the focus where it is (the search box or the list)
  pop.addEventListener('mousedown', (e) => { if (e.target !== inst.search) e.preventDefault(); });

  if (query) filter(inst, false);
  const selIt = inst.items.find((it) => +it.dataset.i === sel.selectedIndex && !it.hidden);
  setActive(inst, selIt && !selIt._disabled ? selIt : navigable(inst)[0] || null, 'center');
}

function filter(inst, fromTyping) {
  const q = inst.search.value.trim().toLowerCase();
  let shown = 0;
  for (const it of inst.items) {
    const hit = !q || it._text.includes(q) || it._group.includes(q);
    it.hidden = !hit;
    if (hit) shown++;
  }
  for (const g of inst.list.querySelectorAll('.ui-pop-group')) g.hidden = !g.querySelector('.ui-opt:not([hidden])');
  inst.empty.hidden = shown > 0;
  if (fromTyping || !inst.active || inst.active.hidden) {
    const nav = navigable(inst);
    const selIt = nav.find((it) => +it.dataset.i === inst.sel.selectedIndex);
    setActive(inst, (q ? nav[0] : selIt) || nav[0] || null, 'start');
  }
  if (fromTyping) place(inst);
}

const navigable = (inst) => inst.items.filter((it) => !it.hidden && !it._disabled);

function setActive(inst, it, scroll = 'nearest') {
  inst.active?.classList.remove('active');
  inst.active = it;
  const focusEl = inst.search || inst.list;
  if (!it) { focusEl.removeAttribute('aria-activedescendant'); return; }
  it.classList.add('active');
  focusEl.setAttribute('aria-activedescendant', it.id);
  if (!scroll) return;
  // scroll the list only (never the page)
  const list = inst.list;
  const top = it.offsetTop, bottom = top + it.offsetHeight;
  if (scroll === 'center') list.scrollTop = top - (list.clientHeight - it.offsetHeight) / 2;
  else if (scroll === 'start') list.scrollTop = Math.max(0, top - 30);
  else if (top < list.scrollTop + 4) list.scrollTop = top - 4 - (it.previousElementSibling?.classList.contains('ui-pop-label') ? it.previousElementSibling.offsetHeight : 0);
  else if (bottom > list.scrollTop + list.clientHeight - 4) list.scrollTop = bottom - list.clientHeight + 4;
}

function move(inst, to) {
  const nav = navigable(inst);
  if (!nav.length) return;
  const i = nav.indexOf(inst.active);
  let j;
  if (to === 'first') j = 0;
  else if (to === 'last') j = nav.length - 1;
  else j = i < 0 ? (to > 0 ? 0 : nav.length - 1) : Math.max(0, Math.min(nav.length - 1, i + to));
  setActive(inst, nav[j]);
}

// type-ahead: "r" jumps to the next item starting with r; "ro" to Rocket...
function typeAhead(inst, ch) {
  const now = performance.now();
  inst.typed = now - inst.typedAt > 600 ? ch : inst.typed + ch;
  inst.typedAt = now;
  const nav = navigable(inst);
  if (!nav.length) return;
  const same = inst.typed.split('').every((c) => c === inst.typed[0]);
  const q = same ? inst.typed[0] : inst.typed;
  const start = Math.max(0, nav.indexOf(inst.active) + (same || inst.typed.length === 1 ? 1 : 0));
  for (let k = 0; k < nav.length; k++) {
    const it = nav[(start + k) % nav.length];
    if (it._text.startsWith(q)) { setActive(inst, it); return; }
  }
}

function pick(inst, it) {
  if (!it || it._disabled) return;
  const { sel } = inst;
  const i = Number(it.dataset.i);
  if (sel.selectedIndex !== i) {
    sel.selectedIndex = i;
    sel.dispatchEvent(new Event('input', { bubbles: true }));
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  }
  close(inst, true);
}

function place(inst) {
  const { pop, trig } = inst;
  const M = 8, GAP = 5;
  const r = trig.getBoundingClientRect();
  const vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
  pop.style.minWidth = `${Math.min(r.width, vw - 2 * M)}px`;
  pop.style.maxWidth = `${Math.min(Math.max(r.width, 440), vw - 2 * M)}px`;
  pop.style.maxHeight = 'none';
  const natural = Math.min(pop.scrollHeight, 360);
  const below = vh - r.bottom - GAP - M, above = r.top - GAP - M;
  const up = below < Math.min(natural, 200) && above > below;
  const h = Math.min(natural, Math.max(120, up ? above : below));
  pop.style.maxHeight = `${h}px`;
  const w = pop.offsetWidth;
  const left = Math.max(M, Math.min(r.left, vw - w - M));
  const top = up ? Math.max(M, r.top - GAP - Math.min(h, pop.offsetHeight)) : Math.min(r.bottom + GAP, vh - M - h);
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
  pop.dataset.side = up ? 'top' : 'bottom';
  pop.style.transformOrigin = `${Math.round(r.left + r.width / 2 - left)}px ${up ? '100%' : '0'}`;
}

function open(inst, how) {
  if (current) close(current, false);
  current = inst;
  const pop = inst.pop = document.createElement('div');
  pop.className = 'ui-pop';
  pop.dataset.state = 'open';
  document.body.appendChild(pop);
  build(inst);
  if (how === 'last-if-none' && inst.sel.selectedIndex < 0) move(inst, 'last');
  place(inst);
  // (re-centre the selected item now that the list has its real height)
  if (inst.active) setActive(inst, inst.active, 'center');
  inst.trig.setAttribute('aria-expanded', 'true');
  inst.trig.classList.add('open');
  (inst.search || inst.list).focus({ preventScroll: true });

  inst.onKey = (e) => onKey(inst, e);
  inst.onDown = (e) => { if (!pop.contains(e.target) && !inst.trig.contains(e.target)) close(inst, false); };
  // (only scrolls that move the trigger: not the list itself, nor a chat log
  // scrolling elsewhere on the page)
  inst.onScroll = (e) => { const t = e.target; if (t === document || (t.contains?.(inst.trig) && !pop.contains(t))) close(inst, false); };
  inst.onResize = () => close(inst, false);
  inst.onBlur = () => close(inst, false);
  addEventListener('keydown', inst.onKey, true);
  document.addEventListener('pointerdown', inst.onDown, true);
  document.addEventListener('scroll', inst.onScroll, true);
  addEventListener('resize', inst.onResize);
  addEventListener('blur', inst.onBlur);
}

function close(inst, refocus) {
  if (current !== inst) return;
  current = null;
  removeEventListener('keydown', inst.onKey, true);
  document.removeEventListener('pointerdown', inst.onDown, true);
  document.removeEventListener('scroll', inst.onScroll, true);
  removeEventListener('resize', inst.onResize);
  removeEventListener('blur', inst.onBlur);
  inst.trig.setAttribute('aria-expanded', 'false');
  inst.trig.classList.remove('open');
  const pop = inst.pop;
  inst.pop = inst.list = inst.search = inst.active = null;
  inst.items = [];
  if (pop) {
    pop.dataset.state = 'closed';
    pop.style.pointerEvents = 'none';
    setTimeout(() => pop.remove(), CLOSE_MS);
  }
  if (refocus && inst.trig.isConnected) inst.trig.focus({ preventScroll: true });
}

// While open, every key goes to the popover first (window, capture phase):
// nothing behind it (Settings' Esc, the HUD editor, the game) sees it.
function onKey(inst, e) {
  const inSearch = !!inst.search && e.target === inst.search;
  const typedText = inSearch && inst.search.value !== '';
  let handled = true;
  switch (e.key) {
    case 'Escape': close(inst, true); break;
    case 'Tab': close(inst, true); break;
    case 'ArrowDown': move(inst, 1); break;
    case 'ArrowUp': move(inst, -1); break;
    case 'PageDown': move(inst, 8); break;
    case 'PageUp': move(inst, -8); break;
    case 'Home': if (typedText) handled = false; else move(inst, 'first'); break;
    case 'End': if (typedText) handled = false; else move(inst, 'last'); break;
    case 'Enter': pick(inst, inst.active); break;
    case ' ': if (inSearch) handled = false; else pick(inst, inst.active); break;
    default:
      handled = false;
      if (!inSearch && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) { typeAhead(inst, e.key.toLowerCase()); handled = true; }
  }
  if (handled) e.preventDefault();
  // typing in the search box still types (default action), but no shortcut
  // elsewhere sees the key
  e.stopImmediatePropagation();
}
