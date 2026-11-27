// Settings scroll feel (after Codrops' WebGL text demos, without WebGL):
// inertial wheel scrolling, rows that bend and stretch with the scroll speed
// (each row lagging a little more the further down it sits, so it ripples)
// and spring back straight at rest, and rows that fade up the first time
// they come into view.
//
// It drives the container's real scrollTop, so the scrollbar, keyboard
// scrolling, focus-into-view and touch all stay native (touch never makes
// wheel events). Menu only: main.js turns it off for the pause menu's
// Settings, and it's off with reduced motion or "Reduce flashing". The loop
// only runs while something moves, and the transforms are cleared at rest.

const ROWS = [
  '.set-sec > *', '.toggles > *', '.mix-grid > *', '.voice-setup > *', '#voice-body > *',
  '#binds tr', '#set-crosshair > *', '.xh-picker > *', '.map-credits > *',
].join(', ');
const SKEW_MAX = 4, SCALE_MAX = 0.06;

const reduced = () => document.documentElement.classList.contains('reduce-flash') || matchMedia('(prefers-reduced-motion: reduce)').matches;

export class SmoothScroll {
  constructor(el) {
    this.el = el;
    this.on = false;
    this.rows = [];
    this.target = this.current = 0;
    this.lastSet = -1;
    this.prevTop = 0;
    this.vel = 0;
    this.raf = 0;
    this.dragging = false; // a slider is being dragged: no wheel scrolling
    this.frame = this.frame.bind(this);
    this.onWheel = this.onWheel.bind(this);
    this.onScroll = this.onScroll.bind(this);
    this.io = null;
  }

  /** Turn on (menu) or off (in a match, or motion reduced). Call on open. */
  enable(want) {
    const on = !!want && !reduced();
    if (on !== this.on) {
      this.on = on;
      if (on) {
        this.el.addEventListener('wheel', this.onWheel, { passive: false });
        this.el.addEventListener('scroll', this.onScroll, { passive: true });
        this.el.addEventListener('pointerdown', this.onDown = (e) => { if (e.target.matches?.('input[type=range]')) this.dragging = true; });
        addEventListener('pointerup', this.onUp = () => { this.dragging = false; }, true);
        this.el.classList.add('ui-smooth');
      } else {
        this.el.removeEventListener('wheel', this.onWheel);
        this.el.removeEventListener('scroll', this.onScroll);
        this.el.removeEventListener('pointerdown', this.onDown);
        removeEventListener('pointerup', this.onUp, true);
        this.el.classList.remove('ui-smooth');
      }
    }
    this.refresh();
  }

  /** After the content changed (another category shown): re-measure. */
  refresh() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.moving = false;
    this.clear();
    this.collect();
    if (this.on) {
      this.sync();
      this.revealRows();
    } else {
      // everything visible, nothing waiting to fade in
      this.io?.disconnect();
      this.io = null;
      for (const r of this.el.querySelectorAll('.sr-wait')) r.classList.remove('sr-wait');
    }
  }

  // the leaf rows: a candidate that holds other candidates isn't one
  collect() {
    const all = [...this.el.querySelectorAll(ROWS)];
    this.rows = all.filter((r) => !all.some((o) => o !== r && r.contains(o)));
    // where each row sits in the scrolled content (read once, not per frame)
    const box = this.el.getBoundingClientRect(), top = this.el.scrollTop;
    for (const r of this.rows) {
      const b = r.getBoundingClientRect();
      r._v = 0;
      r._y = b.height ? b.top - box.top + top : null;
    }
    this.h = Math.max(1, box.height);
  }

  sync() {
    this.target = this.current = this.prevTop = this.el.scrollTop;
    this.lastSet = -1;
  }

  // fade + rise the first time each row scrolls into view
  revealRows() {
    if (!('IntersectionObserver' in window)) return;
    let batch = 0, batchT = 0;
    this.io ??= new IntersectionObserver((entries) => {
      const now = performance.now();
      if (now - batchT > 120) { batch = 0; batchT = now; }
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const r = e.target;
        r.style.setProperty('--sr-d', `${Math.min(batch++, 12) * 28}ms`);
        r.classList.remove('sr-wait');
        r.classList.add('sr-in');
        this.io.unobserve(r);
        setTimeout(() => r.classList.remove('sr-in'), 700);
      }
    }, { root: this.el, threshold: 0.05 });
    for (const r of this.rows) {
      if (!r.dataset.srDone) { r.dataset.srDone = '1'; r.classList.add('sr-wait'); }
      // (rows of a hidden category wait until it's shown; observing twice is harmless)
      if (r.classList.contains('sr-wait')) this.io.observe(r);
    }
  }

  onWheel(e) {
    if (e.ctrlKey || this.dragging) { if (this.dragging) e.preventDefault(); return; }
    if (e.target.closest?.('textarea')) return;
    let dy = e.deltaY;
    if (e.deltaMode === 1) dy *= 16; else if (e.deltaMode === 2) dy *= this.el.clientHeight;
    const max = this.el.scrollHeight - this.el.clientHeight;
    if (max <= 0) return;
    e.preventDefault();
    this.target = Math.max(0, Math.min(max, this.target + dy));
    this.kick();
  }

  // a scroll we didn't make (keys, scrollbar, focus): follow it
  onScroll() {
    const top = this.el.scrollTop;
    if (Math.abs(top - this.lastSet) > 1.5) { this.target = this.current = top; }
    this.kick();
  }

  kick() {
    if (this.raf) return;
    if (!this.moving) this.lastT = performance.now() - 16.7;
    this.moving = true;
    this.raf = requestAnimationFrame(this.frame);
  }

  // all the easing is per 60 Hz frame, scaled by the real frame time (f), so
  // it feels the same at 60, 144 or 240 Hz
  frame(now) {
    this.raf = 0;
    const f = Math.max(0.1, Math.min(6, (now - this.lastT) / 16.667));
    this.lastT = now;
    const ease = (k) => 1 - (1 - k) ** f;
    const el = this.el;
    if (Math.abs(this.target - this.current) > 0.3) {
      this.current += (this.target - this.current) * ease(0.14);
      el.scrollTop = this.current;
      this.lastSet = el.scrollTop;
    } else if (this.current !== this.target) {
      this.current = this.target;
      el.scrollTop = this.current;
      this.lastSet = el.scrollTop;
    }
    const top = el.scrollTop;
    const dv = top - this.prevTop;
    this.prevTop = top;
    this.vel += (dv / f - this.vel) * ease(0.35); // (px per 60 Hz frame)
    // bend: each row follows the velocity, lower rows a bit later
    let moving = Math.abs(this.vel) > 0.05 || this.current !== this.target;
    for (const r of this.rows) {
      if (r._y == null) continue;
      const y = (r._y - top) / this.h;
      if (y < -0.2 || y > 1.2) { if (r._v) { r._v = 0; r.style.transform = ''; } continue; }
      const k = 0.32 - 0.2 * Math.max(0, Math.min(1, y));
      r._v += (this.vel - r._v) * ease(k);
      if (Math.abs(r._v) < 0.02) {
        if (r._v !== 0) { r._v = 0; r.style.transform = ''; }
        continue;
      }
      moving = true;
      const skew = Math.max(-SKEW_MAX, Math.min(SKEW_MAX, r._v * 0.07));
      const sy = 1 + Math.min(SCALE_MAX, Math.abs(r._v) * 0.0025);
      r.style.transform = `skewY(${skew.toFixed(3)}deg) scaleY(${sy.toFixed(4)})`;
    }
    if (moving) this.kick();
    else { this.vel = 0; this.moving = false; this.clear(); }
  }

  clear() { for (const r of this.rows) { r._v = 0; r.style.transform = ''; } }
}
