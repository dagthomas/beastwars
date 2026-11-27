// Small DOM helpers the menus share.

// text made safe to put in innerHTML
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// replay a CSS animation class
export const restart = (el, cls) => { el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); };

// call fn at most every ms milliseconds; the last call in a burst always runs
export function throttle(fn, ms) {
  let last = 0, timer = null, args;
  const run = () => { timer = null; last = performance.now(); fn(...args); };
  return (...a) => {
    args = a;
    if (timer) return;
    const wait = last + ms - performance.now();
    if (wait <= 0) run(); else timer = setTimeout(run, wait);
  };
}
