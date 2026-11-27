// The Beast tab's Sculpt and Gear pages (the Build page lives in main.js).
// Sculpt: grouped sliders for the face, eyes, snout, ears, whiskers, head,
// body, tail, fur and species parts (shared/sculpt.js), pupil shapes, eye
// colours, on/off extras, one-click eye looks, a wonky dice and a reset.
// Gear: accessories per slot, unlocked by badges (client/unlocks.js).
// Every change goes through main.js setAppearance (saved, sent, the pedestal
// rebuilt at most every 120 ms while a slider drags).
import {
  SCULPT, SCULPT_ENUMS, SCULPT_FLAGS, SCULPT_COLORS, SCULPT_GROUPS, PUPIL_LABELS, NOSE_LABELS, EYE_LOOKS,
  randomSculpt, wonkiness, fullSculpt,
} from '/shared/sculpt.js';
import { ACCESSORIES, ACC_SLOTS, ACC_SLOT_LABELS } from '/shared/accessories.js';
import { badgeStats, unseenUnlocks, markSeen, unlocked } from './unlocks.js';
import { pupilTexture } from './render/models.js';
import { enhanceRanges } from './ui/controls.js';
import { esc, restart, throttle } from './ui/dom.js';

const $ = (id) => document.getElementById(id);
const hex = (c) => '#' + (Number(c) >>> 0).toString(16).padStart(6, '0');
const LOCK = '<svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path fill="currentColor" d="M7 10V7a5 5 0 0 1 10 0v3h1.5v11h-13V10zm2.4 0h5.2V7a2.6 2.6 0 0 0-5.2 0z"/></svg>';

// what a slider's value reads as
function valText(r, v) {
  if (r.min >= 0) return `${Math.round(v * 100)}%`;
  const p = Math.round(v * 100);
  return p === 0 ? '0' : p > 0 ? `+${p}` : `${p}`;
}

/**
 * get(): the current appearance; set(a, opts): main.js setAppearance;
 * toast(msg); preview: the pedestal ({ focus(kind) })
 */
export function initBeastEditor({ get, set, toast, preview }) {
  const sculptOf = () => get().sculpt || {};
  const put = (patch) => set({ ...get(), sculpt: { ...sculptOf(), ...patch } });
  const putSlow = throttle(put, 120);

  // ---------------------------------------------------------------- sub-tabs
  let page = 'build';
  function showPage(p) {
    if (p === page) return;
    if (page === 'gear') markSeen(unseenUnlocks());
    page = p;
    for (const b of document.querySelectorAll('.btab')) b.classList.toggle('on', b.dataset.btab === p);
    for (const el of document.querySelectorAll('.bpane')) el.classList.toggle('on', el.dataset.bpane === p);
    preview.focus(p === 'sculpt' ? 'face' : p === 'gear' ? 'gear' : 'body');
    if (p === 'gear') syncGear();
    const pane = document.querySelector(`.bpane[data-bpane="${p}"]`);
    if (pane) restart(pane, 'enter');
  }
  for (const b of document.querySelectorAll('.btab')) b.onclick = () => showPage(b.dataset.btab);

  // ---------------------------------------------------------------- sculpt
  const rows = {};
  const groupsHost = $('sculpt-groups');
  for (const [gid, glabel] of SCULPT_GROUPS) {
    const det = document.createElement('details');
    det.className = 'sc-group';
    det.dataset.group = gid;
    if (gid === 'eyes' || gid === 'snout') det.open = true;
    det.innerHTML = `<summary><span>${esc(glabel)}</span><i class="chev">▾</i></summary><div class="shape-sliders"></div>`;
    const grid = det.querySelector('.shape-sliders');
    for (const [k, r] of Object.entries(SCULPT)) {
      if (r.group !== gid) continue;
      const row = document.createElement('label');
      row.className = 'slider';
      row.dataset.only = r.only ? r.only.join(',') : '';
      row.innerHTML = `<span class="k">${esc(r.label)}</span><input type="range" min="${r.min}" max="${r.max}" step="0.01" aria-label="${esc(glabel + ' ' + r.label)}"><span class="v"></span>`;
      const input = row.querySelector('input');
      input.addEventListener('input', () => {
        const v = Number(input.value);
        row.querySelector('.v').textContent = valText(r, v);
        putSlow({ [k]: v });
      });
      input.addEventListener('dblclick', () => { input.value = r.def; input.dispatchEvent(new Event('input')); });
      grid.appendChild(row);
      rows[k] = row;
    }
    groupsHost.appendChild(det);
  }
  enhanceRanges(groupsHost);

  // pupil shapes, drawn by the same code as the beast's (render/models.js)
  const pupilHost = $('pupil-picks');
  const pupilBtns = {};
  for (const id of SCULPT_ENUMS.pupil) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pick';
    b.title = PUPIL_LABELS[id];
    const c = document.createElement('canvas');
    c.width = c.height = 32;
    b.appendChild(c);
    b.insertAdjacentHTML('beforeend', `<span>${esc(PUPIL_LABELS[id])}</span>`);
    b.onclick = () => { put({ pupil: id }); restart(b, 'bump'); };
    pupilHost.appendChild(b);
    pupilBtns[id] = { b, c };
  }
  function drawPupils() {
    const K = fullSculpt(sculptOf());
    for (const [id, { c }] of Object.entries(pupilBtns)) {
      const g = c.getContext('2d');
      g.clearRect(0, 0, 32, 32);
      g.fillStyle = hex(K.sclera >= 0 ? K.sclera : 0xffffff);
      g.beginPath(); g.arc(16, 16, 15, 0, Math.PI * 2); g.fill();
      const tex = pupilTexture(id === 'auto' ? 'round' : id, K.iris, K.glow);
      g.drawImage(tex.image, 5, 5, 22, 22);
    }
  }
  const noseHost = $('nose-picks');
  const noseBtns = {};
  for (const id of SCULPT_ENUMS.nose) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pick text';
    b.innerHTML = `<span>${esc(NOSE_LABELS[id])}</span>`;
    b.onclick = () => { put({ nose: id }); restart(b, 'bump'); };
    noseHost.appendChild(b);
    noseBtns[id] = b;
  }

  // eye colours: a picker each, and "auto" (the eye style's own)
  const colorInputs = {};
  for (const [k, label] of Object.entries(SCULPT_COLORS)) {
    const wrap = document.createElement('div');
    wrap.className = 'sc-color';
    wrap.innerHTML = `<label class="swatch"><input type="color"><span>${esc(label)}</span></label><button type="button" class="btn ghost small">Auto</button>`;
    const input = wrap.querySelector('input');
    const apply = throttle((v) => put({ [k]: parseInt(v.slice(1), 16) }), 120);
    input.addEventListener('input', () => apply(input.value));
    wrap.querySelector('button').onclick = () => put({ [k]: null });
    $('sculpt-colors').appendChild(wrap);
    colorInputs[k] = { input, wrap };
  }
  // on / off extras
  const flagInputs = {};
  for (const [k, label] of Object.entries(SCULPT_FLAGS)) {
    const l = document.createElement('label');
    l.className = 'switch';
    l.innerHTML = `<input type="checkbox"><span class="knob"></span>${esc(label)}`;
    const input = l.querySelector('input');
    input.onchange = () => put({ [k]: input.checked ? 1 : 0 });
    $('sculpt-flags').appendChild(l);
    flagInputs[k] = input;
  }
  // one-click eye looks
  const EYE_KEYS = ['eyeSize', 'pupilSize', 'pupil', 'crazy', 'lazy', 'lids', 'lidTilt', 'eyeAsym', 'brow', 'browTilt', 'iris', 'sclera', 'glow', 'googly'];
  for (const b of document.querySelectorAll('[data-eyelook]')) {
    b.onclick = () => {
      const base = Object.fromEntries(EYE_KEYS.map((k) => [k, null]));
      put({ ...base, ...(EYE_LOOKS[b.dataset.eyelook] || {}) });
      restart(b, 'bump');
    };
  }
  $('sculpt-wonky').onclick = () => { set({ ...get(), sculpt: randomSculpt(true) }); restart($('sculpt-wonky'), 'bump'); };
  $('sculpt-reset').onclick = () => { set({ ...get(), sculpt: null }); restart($('sculpt-reset'), 'bump'); };

  function syncSculpt() {
    const a = get(), s = a.sculpt || {}, K = fullSculpt(s);
    for (const [k, row] of Object.entries(rows)) {
      const r = SCULPT[k], input = row.querySelector('input');
      if (document.activeElement !== input) input.value = K[k];
      row.querySelector('.v').textContent = valText(r, K[k]);
      row.classList.toggle('hidden', !!r.only && !r.only.includes(a.head));
    }
    // a group with nothing for this species goes
    for (const det of groupsHost.children) det.classList.toggle('hidden', ![...det.querySelectorAll('.slider')].some((r) => !r.classList.contains('hidden')));
    for (const [id, { b }] of Object.entries(pupilBtns)) b.classList.toggle('on', K.pupil === id);
    for (const [id, b] of Object.entries(noseBtns)) b.classList.toggle('on', K.nose === id);
    $('nose-row').classList.toggle('hidden', a.head === 'fish');
    for (const [k, { input, wrap }] of Object.entries(colorInputs)) {
      const auto = K[k] < 0;
      input.value = hex(auto ? (k === 'sclera' ? 0xffffff : 0x6a8a3a) : K[k]);
      wrap.classList.toggle('auto', auto);
    }
    for (const [k, input] of Object.entries(flagInputs)) input.checked = !!K[k];
    const w = wonkiness(s);
    $('wonk-val').textContent = w;
    $('wonk-bar').style.width = `${w}%`;
    drawPupils();
  }

  // ---------------------------------------------------------------- gear
  const gearHost = $('gear-slots');
  function syncGear() {
    const a = get(), acc = a.acc || {}, stats = badgeStats(), fresh = new Set(unseenUnlocks());
    $('badge-count').textContent = stats.total;
    const next = Object.entries(ACCESSORIES).filter(([, it]) => it.cost > stats.total).sort((p, q) => p[1].cost - q[1].cost)[0];
    $('gear-next').textContent = next ? `Next: ${next[1].label} in ${next[1].cost - stats.total} badge${next[1].cost - stats.total === 1 ? '' : 's'}` : 'Everything unlocked!';
    gearHost.innerHTML = '';
    for (const slot of ACC_SLOTS) {
      const lbl = document.createElement('div');
      lbl.className = 'lbl';
      lbl.textContent = ACC_SLOT_LABELS[slot];
      const grid = document.createElement('div');
      grid.className = 'gear-grid';
      const none = document.createElement('button');
      none.type = 'button';
      none.className = 'gear-item' + (!acc[slot] ? ' on' : '');
      none.innerHTML = '<b>None</b><small>&nbsp;</small>';
      none.onclick = () => { set({ ...get(), acc: { ...(get().acc || {}), [slot]: undefined } }); syncGear(); };
      grid.appendChild(none);
      for (const [id, it] of Object.entries(ACCESSORIES)) {
        if (it.slot !== slot) continue;
        const open = unlocked(id);
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'gear-item' + (acc[slot] === id ? ' on' : '') + (open ? '' : ' locked');
        const left = it.cost - stats.total;
        b.innerHTML = `<b>${esc(it.label)}</b><small>${open ? (it.cost ? `${it.cost} badges` : 'starter') : `${LOCK} ${left} more badge${left === 1 ? '' : 's'}`}</small>${fresh.has(id) ? '<em class="new">NEW</em>' : ''}`;
        b.onclick = () => {
          if (!unlocked(id)) { toast(`${it.label}: earn ${it.cost - badgeStats().total} more badges in matches to unlock it`); restart(b, 'shake'); return; }
          const cur = get().acc || {};
          set({ ...get(), acc: { ...cur, [slot]: cur[slot] === id ? undefined : id } });
          syncGear();
          restart(b, 'bump');
        };
        grid.appendChild(b);
      }
      gearHost.append(lbl, grid);
    }
    $('gear-new').classList.toggle('hidden', !fresh.size);
  }

  function sync() {
    syncSculpt();
    if (page === 'gear') syncGear();
    else $('gear-new').classList.toggle('hidden', !unseenUnlocks().length);
  }
  sync();
  return { sync, syncGear, showPage };
}
