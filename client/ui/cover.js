// Cover page transition (after Codrops' "Cover Page Transition", 2022): a
// full-screen shape sweeps over the page with a bulging leading edge, the
// view is switched behind it, and it carries on off the other side. An
// orange layer leads, a dark one follows a beat later.
//
//   cover({ dir: 'up', swap, reveal, focus })
//     dir     'up': in from the bottom and out through the top (opening);
//             'down': the mirror (going back)
//     swap    switches the view while the screen is covered (may be async)
//     reveal  element that rises into place as it's uncovered (optional)
//     focus   element (or a function giving one) to focus once uncovered
//
// Plain rAF tweens of the path numbers; no library. While it runs, pointer
// and key input are swallowed and a second call is ignored (a double click
// can't queue two). With reduced motion or "Reduce flashing" it's a 150 ms
// fade instead. The overlay is display:none when idle.

const NS = 'http://www.w3.org/2000/svg';
const COVER_MS = 560, REVEAL_MS = 620, LAG_MS = 110;
const easeIn = (t) => t * t * t * t; // power4.in
const easeOut = (t) => 1 - (1 - t) * (1 - t); // power2.out

let root = null, paths = null, busy = false;

export const coverBusy = () => busy;
const reduced = () => document.documentElement.classList.contains('reduce-flash') || matchMedia('(prefers-reduced-motion: reduce)').matches;

function ensure() {
  if (root) return;
  root = document.createElement('div');
  root.id = 'ui-cover';
  root.setAttribute('aria-hidden', 'true');
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('preserveAspectRatio', 'none');
  paths = ['lead', 'body'].map((c) => {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('class', c);
    svg.appendChild(p);
    return p;
  });
  root.appendChild(svg);
  document.body.appendChild(root);
}

// The shape: one edge along the screen's side (base), the other a quadratic
// curve whose ends sit at `a` and middle control point at `b` (0..100).
const shape = (base, a, b) => `M 0 ${base} V ${a.toFixed(2)} Q 50 ${b.toFixed(2)} 100 ${a.toFixed(2)} V ${base} z`;
// [a, b] keyframes at t = 0, .5, 1 (the middle one is the bulge)
const lerp3 = (k, t) => {
  const [p, q] = t < 0.5 ? [k[0], k[1]] : [k[1], k[2]];
  const u = t < 0.5 ? t * 2 : (t - 0.5) * 2;
  return [p[0] + (q[0] - p[0]) * u, p[1] + (q[1] - p[1]) * u];
};
// cover phase: from the entry side to full; reveal phase: full to gone
const PHASES = {
  up: {
    cover: { base: 100, k: [[100, 100], [50, 0], [0, 0]] },
    reveal: { base: 0, k: [[100, 100], [50, 0], [0, 0]] },
  },
  down: {
    cover: { base: 0, k: [[0, 0], [50, 100], [100, 100]] },
    reveal: { base: 100, k: [[0, 0], [50, 100], [100, 100]] },
  },
};

function tween(ms, step) {
  return new Promise((done) => {
    const t0 = performance.now();
    const frame = (now) => {
      const t = Math.min(1, (now - t0) / ms);
      step(t);
      if (t < 1) requestAnimationFrame(frame); else done();
    };
    requestAnimationFrame(frame);
  });
}

// one phase for both layers: the first path listed leads, the other lags
function phase({ base, k }, ms, ease, order) {
  const [first, second] = order;
  const total = ms + LAG_MS;
  return tween(total, (T) => {
    const now = T * total;
    const t1 = ease(Math.min(1, now / ms));
    const t2 = ease(Math.max(0, Math.min(1, (now - LAG_MS) / ms)));
    first.setAttribute('d', shape(base, ...lerp3(k, t1)));
    second.setAttribute('d', shape(base, ...lerp3(k, t2)));
  });
}

const block = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };

export async function cover({ dir = 'up', swap, reveal, focus } = {}) {
  if (busy) return false;
  busy = true;
  ensure();
  const quick = reduced();
  root.className = `on ${dir}${quick ? ' fade' : ''}`;
  addEventListener('keydown', block, true);
  addEventListener('keyup', block, true);
  // keep focus off whatever is going away (and away from the game)
  const active = document.activeElement;
  if (active && active !== document.body) active.blur?.();
  const [lead, body] = paths;
  try {
    if (quick) {
      root.style.opacity = '0';
      await tween(75, (t) => { root.style.opacity = String(t); });
      await swap?.();
      await tween(75, (t) => { root.style.opacity = String(1 - t); });
    } else {
      root.style.opacity = '';
      const P = PHASES[dir];
      // in: the orange edge leads, the dark body closes behind it
      await phase(P.cover, COVER_MS, easeIn, [lead, body]);
      await swap?.();
      await new Promise((r) => requestAnimationFrame(r)); // (let the new view lay out)
      if (reveal) {
        reveal.classList.remove('ui-rise', 'ui-rise-down');
        void reveal.offsetWidth;
        reveal.classList.add(dir === 'up' ? 'ui-rise' : 'ui-rise-down');
        setTimeout(() => reveal.classList.remove('ui-rise', 'ui-rise-down'), REVEAL_MS + LAG_MS + 200);
      }
      // out: the dark body leaves first and uncovers the orange, which follows
      await phase(P.reveal, REVEAL_MS, easeOut, [body, lead]);
    }
  } finally {
    root.className = '';
    for (const p of paths) p.removeAttribute('d');
    removeEventListener('keydown', block, true);
    removeEventListener('keyup', block, true);
    busy = false;
  }
  (typeof focus === 'function' ? focus() : focus)?.focus?.({ preventScroll: true });
  return true;
}
