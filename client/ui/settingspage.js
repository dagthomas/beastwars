// Settings split into categories: a side nav (top tabs on narrow screens)
// with a sliding indicator, one section shown at a time, a quick fade/slide
// between them, and a search box that finds a setting across all of them.
// The last category is remembered. `animate` off (the pause menu) makes
// switching instant.

const KEY = 'beastwars.settingsCat';
// the rows search hides and shows (only leaves count: a candidate holding
// other candidates is a container, shown while any of its rows match)
const ROWS = '.set-sec > :not(.set-h), .set-sec .toggles > *, .mix-grid > *, .voice-setup > *, #voice-body > *, #binds tr, .map-credits > *, .wsens-body > *, .wsens-rows > *';

// visible words of a row: its text without the dropdowns' option lists or
// current values, plus titles and aria-labels
function rowText(el) {
  let s = '';
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement.closest('select, .ui-select, .ui-select-value') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  while (walk.nextNode()) s += walk.currentNode.textContent + ' ';
  for (const x of [el, ...el.querySelectorAll('[title], [aria-label]')]) s += ` ${x.title || ''} ${x.getAttribute?.('aria-label') || ''}`;
  return s.replace(/\s+/g, ' ').toLowerCase();
}

export class SettingsPage {
  constructor(root, { onShow, key = KEY } = {}) {
    this.root = root;
    this.nav = root.querySelector('.set-nav');
    this.body = root.querySelector('.set-body');
    this.ink = root.querySelector('.set-nav-ink');
    this.tabs = [...this.nav.querySelectorAll('[role=tab]')];
    this.secs = new Map([...root.querySelectorAll('.set-sec')].map((s) => [s.dataset.cat, s]));
    this.search = root.querySelector('#set-search');
    this.empty = root.querySelector('#set-empty');
    this.onShow = onShow;
    this.key = key; // (the Mouse panel remembers its own category)
    this.animate = true;
    let saved = null;
    try { saved = localStorage.getItem(this.key); } catch { /* storage off */ }
    this.cat = this.secs.has(saved) ? saved : this.tabs[0].dataset.cat;

    for (const t of this.tabs) {
      t.addEventListener('click', () => this.show(t.dataset.cat, { focus: 'heading' }));
      t.addEventListener('keydown', (e) => this.navKey(e, t));
    }
    this.search?.addEventListener('input', () => this.filter(this.search.value));
    this.search?.addEventListener('keydown', (e) => {
      // Esc empties the box first (and only then closes Settings)
      if (e.key === 'Escape' && this.search.value) { e.preventDefault(); e.stopPropagation(); this.search.value = ''; this.filter(''); }
    });
    addEventListener('resize', () => this.moveInk(true));
    this.show(this.cat, { instant: true, save: false });
  }

  get vertical() { return getComputedStyle(this.nav).flexDirection.startsWith('column'); }

  /** Show a category ('gameplay', 'controls', 'pro', 'graphics', 'audio', 'voice', 'hud', 'access', 'credits'). */
  show(cat, { instant = !this.animate, focus = null, save = true } = {}) {
    if (!this.secs.has(cat)) cat = this.cat;
    if (this.search?.value) { this.search.value = ''; this.filter('', true); }
    const changed = cat !== this.cat;
    this.cat = cat;
    for (const [k, s] of this.secs) s.hidden = k !== cat;
    for (const t of this.tabs) {
      const on = t.dataset.cat === cat;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
    }
    const sec = this.secs.get(cat);
    if (changed) {
      this.body.scrollTop = 0;
      if (!instant) { sec.classList.remove('set-in'); void sec.offsetWidth; sec.classList.add('set-in'); }
    }
    this.moveInk(instant);
    if (save) try { localStorage.setItem(this.key, cat); } catch { /* storage off */ }
    this.onShow?.(cat);
    if (focus === 'heading') sec.querySelector('.set-h')?.focus({ preventScroll: true });
    else if (focus === 'tab') this.tabs.find((t) => t.dataset.cat === cat)?.focus({ preventScroll: true });
  }

  navKey(e, t) {
    const i = this.tabs.indexOf(t), n = this.tabs.length;
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
    const j = step ? (i + step + n) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : null;
    if (j == null) return;
    e.preventDefault();
    this.show(this.tabs[j].dataset.cat, { focus: 'tab' });
  }

  moveInk(instant = false) {
    const t = this.tabs.find((x) => x.dataset.cat === this.cat);
    const ink = this.ink;
    if (!t || !ink || !t.offsetParent) return;
    ink.style.opacity = this.search?.value ? '0' : '';
    if (instant) ink.style.transition = 'none';
    if (this.vertical) {
      ink.style.width = '';
      ink.style.height = `${t.offsetHeight}px`;
      ink.style.transform = `translateY(${t.offsetTop}px)`;
    } else {
      ink.style.height = '';
      ink.style.width = `${t.offsetWidth}px`;
      ink.style.transform = `translateX(${t.offsetLeft}px)`;
      // keep the active tab in view in the scrolling tab strip
      const nav = this.nav;
      if (t.offsetLeft < nav.scrollLeft) nav.scrollLeft = t.offsetLeft - 8;
      else if (t.offsetLeft + t.offsetWidth > nav.scrollLeft + nav.clientWidth) nav.scrollLeft = t.offsetLeft + t.offsetWidth - nav.clientWidth + 8;
    }
    if (instant) { void ink.offsetWidth; ink.style.transition = ''; }
  }

  // find a setting by name across the categories
  filter(q, quiet = false) {
    q = q.trim().toLowerCase();
    for (const el of this.root.querySelectorAll('.sf-hide')) el.classList.remove('sf-hide');
    this.root.classList.toggle('set-searching', !!q);
    if (!q) {
      this.empty.classList.add('hidden');
      for (const [k, s] of this.secs) s.hidden = k !== this.cat;
      this.moveInk(true);
      if (!quiet) this.onShow?.(this.cat);
      return;
    }
    const all = [...this.body.querySelectorAll(ROWS)];
    const leaves = all.filter((r) => !all.some((o) => o !== r && r.contains(o)));
    const boxes = all.filter((r) => !leaves.includes(r));
    let found = 0;
    for (const [, s] of this.secs) {
      const whole = rowText(s.querySelector('.set-h')).includes(q); // "voice" shows the whole voice section
      let any = false;
      for (const l of leaves) {
        if (!s.contains(l)) continue;
        // (rows in a part that's switched off, like the per-weapon sensitivities, stay out)
        const hit = !l.closest('[hidden]:not(.set-sec)') && (whole || rowText(l).includes(q));
        if (hit) any = true; else l.classList.add('sf-hide');
      }
      s.hidden = !any;
      if (any) found++;
    }
    for (const b of boxes) if (!leaves.some((l) => b.contains(l) && !l.classList.contains('sf-hide'))) b.classList.add('sf-hide');
    this.empty.classList.toggle('hidden', found > 0);
    this.body.scrollTop = 0;
    this.moveInk(true);
    this.onShow?.('search');
  }
}
