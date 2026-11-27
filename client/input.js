// Keyboard/mouse input with pointer lock and rebindable actions. Mouse
// deltas accumulate between physics frames and are consumed each frame,
// like Q3's IN_MouseMove. Mouse buttons are codes 'Mouse0'..'Mouse4' and the
// wheel produces one-shot 'WheelUp' / 'WheelDown' presses.

import { settings } from './settings.js';

const SETTLE_MS = 400; // how long the window must stay still before a pointer lock

export class Input {
  constructor(canvas) {
    this.canvas = canvas;
    this.held = new Set();
    this.dx = 0;
    this.dy = 0;
    this.locked = false;
    this.enabled = false;
    this.pressed = []; // one-shot codes since last consume
    this.capture = null; // rebinding callback

    document.addEventListener('keydown', (e) => {
      if (this.capture) { e.preventDefault(); this.finishCapture(e.code === 'Escape' ? null : e.code, e.code === 'Escape'); return; }
      if (!this.enabled || e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
      if (!e.repeat) this.pressed.push(e.code);
      this.held.add(e.code);
      if (this.isBound(e.code) || e.code === 'Tab') e.preventDefault();
    });
    document.addEventListener('keyup', (e) => { this.held.delete(e.code); });
    window.addEventListener('blur', () => this.held.clear());

    document.addEventListener('mousemove', (e) => {
      if (!this.locked) return;
      this.dx += e.movementX;
      this.dy += e.movementY;
    });
    document.addEventListener('mousedown', (e) => {
      if (this.capture) { e.preventDefault(); this.finishCapture('Mouse' + e.button); return; }
      if (!this.locked) return;
      const code = 'Mouse' + e.button;
      this.held.add(code);
      this.pressed.push(code);
    });
    document.addEventListener('mouseup', (e) => { this.held.delete('Mouse' + e.button); });
    document.addEventListener('contextmenu', (e) => { if (this.locked || this.capture) e.preventDefault(); });
    document.addEventListener('wheel', (e) => {
      if (this.capture) { this.finishCapture(e.deltaY < 0 ? 'WheelUp' : 'WheelDown'); return; }
      if (this.locked && e.deltaY) this.pressed.push(e.deltaY < 0 ? 'WheelUp' : 'WheelDown');
    }, { passive: true });
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === canvas;
      if (!this.locked) this.held.clear();
      this.onLockChange?.(this.locked);
    });
    // When the window last changed size (fullscreen switches included): a
    // pointer lock asked for mid-change can leave Windows with a tiny cursor
    // clip box in the top-left corner, so lock() waits for it to settle
    this.settledAt = 0;
    const moved = () => { this.settledAt = performance.now() + SETTLE_MS; };
    window.addEventListener('resize', moved);
    document.addEventListener('fullscreenchange', moved);
  }

  isBound(code) {
    for (const codes of Object.values(settings.binds)) if (codes.includes(code)) return true;
    return false;
  }

  // Wait for the next key / mouse button / wheel for rebinding.
  captureNext(cb) { this.capture = cb; }
  finishCapture(code, cancelled = false) {
    const cb = this.capture;
    this.capture = null;
    setTimeout(() => cb(cancelled ? undefined : code), 0);
  }

  // Pointer lock with raw input (unadjustedMovement). Without raw input
  // Chrome keeps re-centring a hidden cursor, and on some Windows setups
  // (several monitors, display scaling) that fails: the cursor reaches the
  // screen edge and turning stops dead in that direction. So plain pointer
  // lock is only a fallback where raw input is really unsupported, not for
  // any rejection (Chrome also rejects a re-lock right after Esc; the next
  // click then gets raw input again).
  // Lock only once the window has settled: no size or fullscreen change for
  // SETTLE_MS, the canvas at full size, the page visible and focused.
  // Otherwise try again shortly (the caller's click still counts as the
  // user gesture for a little while; if it has expired, the next click on
  // the canvas locks). Raw input (unadjustedMovement) can be switched off
  // in Settings (settings.rawMouse).
  lock(tries = 0) {
    if (this.locked || this.locking) return;
    clearTimeout(this.lockT);
    const c = this.canvas;
    const unsettled = performance.now() < this.settledAt || c.clientWidth < innerWidth * 0.9 || c.clientHeight < innerHeight * 0.9 ||
      document.visibilityState !== 'visible' || !document.hasFocus();
    if (unsettled) {
      if (tries < 20) this.lockT = setTimeout(() => this.lock(tries + 1), 100);
      return;
    }
    let p;
    const raw = settings.rawMouse !== false;
    try { p = raw ? c.requestPointerLock({ unadjustedMovement: true }) : c.requestPointerLock(); } catch (e) { p = Promise.reject(e); }
    if (!p || !p.then) { this.raw = null; return; } // older API (Firefox): no promise, no option
    // (a request the browser never answers, as one made long after the
    // last click can be, mustn't block the next click's: give up on it)
    const req = this.locking = {};
    const done = () => { if (this.locking === req) this.locking = null; };
    setTimeout(done, 1000);
    p.then(() => { this.raw = raw; }, (e) => {
      if (e?.name !== 'NotSupportedError') return;
      const q = this.canvas.requestPointerLock();
      if (q?.then) q.then(() => { this.raw = false; }, () => {});
    }).finally(done);
  }

  unlock() { clearTimeout(this.lockT); if (document.pointerLockElement) document.exitPointerLock(); }

  // Is any key bound to `action` held?
  down(action) {
    const codes = settings.binds[action];
    if (!codes) return false;
    for (const c of codes) if (c && this.held.has(c)) return true;
    return false;
  }

  consumeMouse() {
    const d = [this.dx, this.dy];
    this.dx = 0; this.dy = 0;
    return d;
  }

  // Returns the list of actions triggered since last call.
  consumeActions() {
    const out = [];
    for (const code of this.pressed) {
      for (const [action, codes] of Object.entries(settings.binds)) {
        if (codes.includes(code)) out.push(action);
      }
      if (code === 'Escape') out.push('escape');
    }
    this.pressed = [];
    return out;
  }
}
