// The Mouse panel: a Logitech mouse's DPI, polling rate, onboard profile and
// lighting over WebHID (device.js), plus what its DPI means in the game
// (eDPI, cm/360 at the game's sensitivity, per weapon with Pro's per-weapon
// sensitivity). Loaded by main.js the first time the Mouse tab opens, behind
// the cover sweep; it uses the Settings panel's layout and controls.
//
// Everything is optional: no WebHID (Firefox, Safari), no mouse, or a mouse
// without some feature each just shows a line saying so. Nothing here runs
// while the panel is closed except the WebHID connect/disconnect listeners.

import { MouseSession, CONNECTION_LABEL } from './device.js';
import { dpiStages } from './onboard.js';
import { eDpi, cmPer360, inPer360, M_YAW } from './sens.js';
import { settings, saveSettings } from '../settings.js';
import { sanitizeWeaponSens, clampSens, SENS_MIN, SENS_MAX } from '../weaponsens.js';
import { WEAPONS, WEAPON_ORDER } from '/shared/game.js';
import { ICONS, WEAPON_ICONS } from '../ui/icons.js';
import { enhanceSelects } from '../ui/select.js';
import { enhanceRanges } from '../ui/controls.js';
import { SettingsPage } from '../ui/settingspage.js';
import { SmoothScroll } from '../ui/smoothscroll.js';

const DPI_KEY = 'beastwars.mouseDpi'; // the DPI typed in when no mouse is connected
const BATTERY_POLL_MS = 60000;

let root = null, session = null, page = null, scroll = null, timer = 0;
let dragging = false;
const zoneColors = new Map(); // zone index -> '#rrggbb' picked (kept across re-renders)

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = (n, d = 1) => (n == null ? '–' : n.toFixed(d));
const isOpen = () => root && !root.classList.contains('hidden');

function manualDpi() {
  let v = NaN;
  try { v = Number(localStorage.getItem(DPI_KEY)); } catch { /* storage off */ }
  return Number.isFinite(v) && v >= 50 && v <= 50000 ? v : 800;
}
const mouseDpi = () => session?.snapshot?.dpi?.current || null;
const gameSens = () => clampSens(settings.sensitivity) ?? 3;

// ------------------------------------------------------------------ open / close

export function openMousePanel(el) {
  root = el;
  if (!session) init();
  root.classList.remove('hidden');
  page.show(page.cat, { instant: true, save: false });
  scroll.enable(true);
  render();
  session.restore(); // devices granted before reconnect without a prompt
  clearInterval(timer);
  timer = setInterval(() => { if (isOpen() && session.snapshot && !session.busy) session.refresh(); }, BATTERY_POLL_MS);
}

export function closeMousePanel() {
  clearInterval(timer);
  root?.classList.add('hidden');
}

function init() {
  session = new MouseSession();
  session.onChange = () => { if (isOpen()) render(); };
  scroll = new SmoothScroll(root.querySelector('.set-body'));
  page = new SettingsPage(root, { key: 'beastwars.mouseCat', onShow: () => { if (page) { render(); scroll.refresh(); } } });
  root.addEventListener('click', onClick);
  root.addEventListener('change', onChange);
  root.addEventListener('input', onInput);
  root.addEventListener('pointerdown', (e) => { if (e.target.matches?.('input[type=range]')) dragging = true; });
  addEventListener('pointerup', () => { dragging = false; }, true);
}

// ------------------------------------------------------------------ events

function onClick(e) {
  const b = e.target.closest('[data-act]');
  if (!b || b.disabled || b.tagName === 'SELECT' || b.tagName === 'INPUT') return;
  const act = b.dataset.act;
  if (act === 'connect') session.connect(); // (the chooser needs this click)
  else if (act === 'disconnect') session.disconnectAll();
  else if (act === 'refresh') session.refresh();
  else if (act === 'stage') session.setDpi(Number(b.dataset.dpi));
  else if (act === 'activate') session.activateProfile(Number(b.dataset.slot));
  else if (act === 'zone-static') { const i = Number(b.dataset.zone); session.setZone(i, zoneColors.get(i) || '#ff7a1a'); }
  else if (act === 'zone-off') session.setZone(Number(b.dataset.zone), null);
  else if (act === 'goto') page.show(b.dataset.cat, { focus: 'heading' });
}

function onChange(e) {
  const t = e.target, act = t.dataset?.act;
  if (!act) return;
  if (act === 'pick') session.select(t.value);
  else if (act === 'dpi' || act === 'dpi-sel') { const v = Number(t.value); if (Number.isFinite(v) && v > 0) session.setDpi(v); }
  else if (act === 'rate') session.setReportRate(Number(t.value));
  else if (act === 'onboard-mode') session.setOnboardMode(t.checked);
  else if (act === 'aim-dpi') {
    const v = Math.round(Number(t.value));
    if (Number.isFinite(v) && v >= 50 && v <= 50000) try { localStorage.setItem(DPI_KEY, String(v)); } catch { /* storage off */ }
    render();
  } else if (act === 'aim-sens') {
    const v = clampSens(t.value);
    if (v != null) { settings.sensitivity = v; saveSettings(); } // (Settings reads it again when it opens)
    render();
  }
}

// the DPI slider shows its value as it moves and applies on release
function onInput(e) {
  const t = e.target;
  if (t.id === 'ms-dpi-range') {
    const num = root.querySelector('#ms-dpi');
    if (num) num.value = t.value;
  } else if (t.dataset?.act === 'zone-color') {
    zoneColors.set(Number(t.dataset.zone), t.value);
  }
}

// ------------------------------------------------------------------ render

// Each section is rebuilt only when its markup changes, and not while one of
// its sliders is being dragged; focus is put back by id.
function render() {
  if (!root) return;
  if (session.snapshot) {
    session.loadOnboard(); // (DPI stages and the profile list; once per mouse)
    if (page.cat === 'light') session.loadLighting();
  }
  head();
  const parts = { device: deviceHtml(), perf: perfHtml(), aim: aimHtml(), profiles: profilesHtml(), light: lightHtml() };
  let changed = false;
  for (const [cat, html] of Object.entries(parts)) {
    const sec = root.querySelector(`.set-sec[data-cat="${cat}"]`);
    if (!sec || sec._html === html) continue;
    if (dragging && sec.contains(document.activeElement)) continue;
    const focusId = sec.contains(document.activeElement) ? document.activeElement.id : null;
    sec._html = html;
    const h = sec.querySelector('.set-h');
    while (h.nextSibling) h.nextSibling.remove();
    h.insertAdjacentHTML('afterend', html);
    enhanceSelects(sec);
    enhanceRanges(sec);
    if (focusId) document.getElementById(focusId)?.focus({ preventScroll: true });
    if (!sec.hidden) changed = true;
  }
  if (changed) scroll.refresh();
}

function head() {
  const el = root.querySelector('#ms-head-status');
  const s = session, snap = s.snapshot;
  let text = '', cls = '';
  if (s.error) { text = s.error; cls = 'bad'; }
  else if (s.busy) text = 'Writing to the mouse…';
  else if (s.notice) { text = s.notice; cls = 'good'; }
  else if (s.status === 'connecting') text = 'Connecting…';
  else if (snap) text = `${snap.identity.name}${snap.battery?.percent != null ? ` · ${snap.battery.percent}%` : ''}`;
  else if (s.status === 'unsupported') text = 'WebHID not available in this browser';
  else text = 'No mouse connected';
  el.textContent = text;
  el.className = `status ms-head-status ${cls}`;
  el.title = text;
}

const stat = (label, value, unit = '', extra = '') => `<div class="ms-stat${extra}"><span class="ms-stat-v">${value}${unit ? `<small>${unit}</small>` : ''}</span><span class="ms-stat-l">${label}</span></div>`;

const connectBtn = (label = 'Connect mouse', cls = 'btn cta') =>
  `<button type="button" class="${cls}" data-act="connect"${session.status === 'connecting' ? ' disabled' : ''}>${session.status === 'connecting' ? 'Connecting…' : label}</button>`;

// shown on the device-dependent pages when no mouse is there
function needMouse(what) {
  if (session.status === 'unsupported') return `<p class="hint">${what} needs WebHID (Chrome, Edge or another Chromium browser).</p>`;
  return `<p class="hint">${what}: connect a Logitech mouse first.</p><div class="ms-actions">${connectBtn()}<button type="button" class="btn ghost small" data-act="goto" data-cat="device">Device</button></div>`;
}

function deviceHtml() {
  const s = session, snap = s.snapshot;
  if (s.status === 'unsupported') {
    return `<div class="card ms-empty"><span class="ms-empty-ico">${ICONS.mouse}</span><div>
      <b>This browser can’t talk to mice</b>
      <p class="hint">Mouse setup uses WebHID, which Chrome, Edge, Opera and other Chromium browsers have. Firefox and Safari don’t. The game plays exactly the same without it.</p></div></div>
      <p class="hint">The cm/360 calculator under <b>Aim &amp; cm/360</b> works anyway: type in your mouse’s DPI.</p>`;
  }
  if (!s.devices.length || !snap) {
    const err = s.error ? `<p class="hint ms-err" role="alert">${esc(s.error)}</p>` : '';
    return `<div class="card ms-empty"><span class="ms-empty-ico">${ICONS.mouse}</span><div>
      <b>${s.status === 'connecting' ? 'Looking for your mouse…' : 'No mouse connected'}</b>
      <p class="hint">Connect a Logitech G mouse (USB cable, Lightspeed / Unifying receiver or Bluetooth) to set its DPI, polling rate, onboard profile and lighting here. The browser asks which device to allow: pick the mouse or its receiver.</p>
      <div class="ms-actions">${connectBtn()}</div></div></div>${err}
      <p class="hint">Mice you allowed before reconnect by themselves when this page opens. If connecting fails, quit Logitech G HUB from the tray: it can hold the mouse.</p>
      <p class="hint">Optional: the game works the same without it.</p>`;
  }
  const id = snap.identity, bat = snap.battery;
  const tags = [CONNECTION_LABEL[id.connection] || id.connection];
  if (bat) tags.push(bat.percent != null ? `Battery ${bat.approximate ? '≈' : ''}${bat.percent}%${bat.charging ? ' · charging' : ''}` : `Battery ${bat.level || '?'}`);
  tags.push(`Firmware ${id.firmware}`, `HID++ ${id.protocol}`);
  const picker = s.devices.length > 1
    ? `<label class="lbl">Mouse <select data-act="pick" id="ms-pick">${s.devices.map((d) => `<option value="${esc(d.id)}"${d.id === s.selectedId ? ' selected' : ''}>${esc(d.identity.name)} (${esc(CONNECTION_LABEL[d.identity.connection])})</option>`).join('')}</select></label>` : '';
  const dpi = snap.dpi?.current, rate = snap.reportRate?.current;
  const warn = snap.warnings.map((w) => `<p class="hint ms-warn">${esc(w)}</p>`).join('');
  return `<div class="ms-hero">
      <div class="hero-kicker">LOGITECH · ${esc(id.typeName === 'Unknown' ? 'HID++' : id.typeName.toUpperCase())}</div>
      <div class="ms-name">${esc(id.name)}</div>
      <div class="hero-tags">${tags.map((t, i) => `<span class="still" style="--i:${i}">${esc(t)}</span>`).join('')}</div>
    </div>
    <div class="ms-stats">
      ${stat('DPI', dpi ?? '–')}
      ${stat('Polling', rate ?? '–', rate ? 'Hz' : '')}
      ${stat('Battery', bat?.percent ?? (bat ? bat.level : '–'), bat?.percent != null ? '%' : '', bat?.percent != null && bat.percent <= 15 && !bat.charging ? ' low' : '')}
      ${stat('cm / 360°', fmt(cmPer360(dpi, gameSens())), '', ' hot')}
    </div>
    ${picker}
    <div class="ms-actions">
      <button type="button" class="btn small" data-act="refresh"${s.busy ? ' disabled' : ''}>Read again</button>
      ${connectBtn('Connect another', 'btn ghost small')}
      <button type="button" class="btn ghost small danger" data-act="disconnect">Disconnect</button>
    </div>
    ${warn}
    <p class="hint">Changes here go to the mouse live. Its stored profiles are only switched, never rewritten.</p>`;
}

function perfHtml() {
  const s = session, snap = s.snapshot;
  if (!snap) return needMouse('DPI and polling rate');
  let out = '';
  const d = snap.dpi;
  if (!d) out += '<p class="hint">This mouse doesn’t let software set its DPI (no HID++ Adjustable DPI feature).</p>';
  else if (d.capability.kind === 'range') {
    const c = d.capability;
    out += `<div class="lbl"><span id="ms-dpi-lbl">DPI</span>
      <div class="range-num">
        <input id="ms-dpi-range" type="range" min="${c.min}" max="${c.max}" step="${c.step}" value="${d.current}" aria-labelledby="ms-dpi-lbl" data-act="dpi" data-bubble="raw" data-unit=" DPI"${s.busy ? ' disabled' : ''}>
        <input id="ms-dpi" type="number" min="${c.min}" max="${c.max}" step="${c.step}" value="${d.current}" aria-label="DPI (exact value)" data-act="dpi"${s.busy ? ' disabled' : ''}>
      </div></div>
      <p class="hint">Sensor range ${c.min}–${c.max} in steps of ${c.step}; default ${d.default}. Applies at once; the mouse forgets it when it powers off or changes profile.</p>`;
  } else {
    out += `<label class="lbl">DPI <select id="ms-dpi-sel" data-act="dpi-sel"${s.busy ? ' disabled' : ''}>${d.capability.values.map((v) => `<option value="${v}"${v === d.current ? ' selected' : ''}>${v}</option>`).join('')}</select></label>
      <p class="hint">Default ${d.default}. Applies at once; the mouse forgets it when it powers off or changes profile.</p>`;
  }
  const prof = activeProfile();
  const stages = prof ? dpiStages(prof) : [];
  if (d && stages.length) {
    out += `<div class="lbl">DPI stages <span class="hint">profile ${prof.slot + 1}${prof.name ? ` · ${esc(prof.name)}` : ''}: the DPI button steps through these</span></div>
      <div class="ms-stages">${stages.map((st) => `<button type="button" class="ms-stage${st.dpi === d.current ? ' on' : ''}" data-act="stage" data-dpi="${st.dpi}"${s.busy ? ' disabled' : ''}><b>${st.dpi}</b><small>${st.i === prof.defaultDpiIndex ? 'default' : `stage ${st.i + 1}`}</small></button>`).join('')}</div>`;
  }
  const r = snap.reportRate;
  if (!r) out += '<p class="hint">This mouse doesn’t let software set its polling rate.</p>';
  else {
    const rates = r.rates.includes(r.current) || !r.current ? r.rates : [...r.rates, r.current].sort((a, b) => a - b);
    out += `<label class="lbl">Polling rate <select id="ms-rate" data-act="rate"${s.busy ? ' disabled' : ''}>${rates.map((hz) => `<option value="${hz}"${hz === r.current ? ' selected' : ''}>${hz} Hz${hz === 1000 ? ' · usual' : hz > 1000 ? ' · more CPU' : ''}</option>`).join('')}</select></label>
      <p class="hint">How often the mouse reports movement (${r.current ? `${(1000 / r.current).toFixed(r.current > 1000 ? 2 : 0)} ms now` : 'unknown now'}).${r.extended ? ' High polling (extended report rate) is experimental.' : ''}</p>`;
  }
  return out;
}

function aimHtml() {
  const dev = mouseDpi();
  const dpi = dev || manualDpi();
  const sens = gameSens();
  const cm = cmPer360(dpi, sens);
  let out = `<div class="form-grid ms-aim-in">
      <label class="lbl">Mouse DPI <input id="ms-aim-dpi" type="number" min="50" max="50000" step="50" value="${dpi}" data-act="aim-dpi"${dev ? ' disabled title="Read from your mouse; change it under DPI &amp; polling"' : ''}></label>
      <label class="lbl">Sensitivity <input id="ms-aim-sens" type="number" min="${SENS_MIN}" max="${SENS_MAX}" step="0.05" value="${sens}" data-act="aim-sens"></label>
    </div>
    <p class="hint">${dev ? 'DPI from your mouse.' : 'No mouse connected: type in its DPI.'} Sensitivity is the game’s (Settings › Controls).</p>
    <div class="ms-stats">
      ${stat('cm / 360°', fmt(cm), '', ' hot')}
      ${stat('in / 360°', fmt(inPer360(dpi, sens)))}
      ${stat('eDPI', Math.round(eDpi(dpi, sens) ?? 0) || '–')}
      ${stat('° / count', (M_YAW * sens).toFixed(3))}
    </div>
    <p class="hint">Quake 3 turning: ${M_YAW}° per mouse count × sensitivity, so cm/360 = 360 ÷ (DPI ÷ 2.54 × ${M_YAW} × sensitivity). Same eDPI, same turn.</p>`;
  if (settings.rawMouse === false) out += '<p class="hint ms-warn">Raw mouse input is off (Settings › Controls), so the system’s pointer speed and acceleration change the real distance.</p>';
  const ws = sanitizeWeaponSens(settings.weaponSens);
  if (!ws.enabled) {
    out += '<p class="hint">With <b>Per-weapon sensitivity</b> on (Settings › Pro) every weapon’s cm/360 shows here.</p>';
  } else {
    out += `<div class="lbl">Per weapon <span class="hint">Settings › Pro</span></div>
      <div class="ms-wtable" role="table" aria-label="cm per 360 by weapon">
        <div class="ms-wrow ms-whead" role="row"><span role="columnheader">Weapon</span><span role="columnheader">Sens</span><span role="columnheader">cm/360</span><span role="columnheader">eDPI</span></div>
        ${WEAPON_ORDER.map((w) => {
          const own = ws[w], ss = own ?? sens;
          return `<div class="ms-wrow${own != null ? ' own' : ''}" role="row"><span role="cell" class="ms-wname"><i class="wsens-ico" aria-hidden="true">${WEAPON_ICONS[w] || ''}</i>${esc(WEAPONS[w].name)}</span><span role="cell">${ss}${own == null ? ' <small>global</small>' : ''}</span><span role="cell" class="ms-wcm">${fmt(cmPer360(dpi, ss))}</span><span role="cell">${Math.round(eDpi(dpi, ss))}</span></div>`;
        }).join('')}
      </div>`;
  }
  return out;
}

function activeProfile() {
  const ob = session.onboard;
  if (!ob) return null;
  return ob.profiles.find((p) => p.slot === ob.currentProfile) ?? null;
}

function profilesHtml() {
  const s = session;
  if (!s.snapshot) return needMouse('Onboard profiles');
  const ob = s.onboard;
  if (ob === undefined) return '<p class="hint">Reading the mouse’s onboard memory…</p>';
  if (ob === null) return '<p class="hint">This mouse has no onboard profiles (or they couldn’t be read).</p>';
  const onboardMode = ob.mode === 1;
  return `<div class="toggles col">
      <label class="switch" title="On: the mouse runs the profile stored in it (its DPI stages, polling rate and buttons). Off (host mode): only live settings, as when G HUB runs"><input type="checkbox" data-act="onboard-mode"${onboardMode ? ' checked' : ''}${s.busy ? ' disabled' : ''}><span class="knob"></span>Onboard memory mode</label>
    </div>
    <p class="hint">${onboardMode ? 'The mouse runs its stored profile; the DPI button steps through that profile’s stages.' : 'Host mode: stored profiles are inactive. Turn onboard mode on to switch between them.'}</p>
    <ul class="ms-profiles">${ob.profiles.map((p) => {
      const active = onboardMode && p.slot === ob.currentProfile;
      const stages = dpiStages(p).map((st) => (st.i === p.defaultDpiIndex ? `<b>${st.dpi}</b>` : st.dpi)).join(' · ');
      const meta = [stages ? `DPI ${stages}` : '', p.reportRateHz ? `${p.reportRateHz} Hz` : '', !p.enabled ? 'disabled' : '', !p.crc.valid ? '<span class="ms-bad">checksum mismatch</span>' : ''].filter(Boolean).join(' <i>·</i> ');
      return `<li class="ms-profile${active ? ' on' : ''}"><div><div class="ms-profile-name"><span class="ms-slotno">${p.slot + 1}</span>${esc(p.name || `Profile ${p.slot + 1}`)}</div><div class="room-meta">${meta}</div></div>
        <button type="button" class="btn small${active ? ' ghost' : ''}" data-act="activate" data-slot="${p.slot}"${active || !p.enabled || !onboardMode || s.busy ? ' disabled' : ''}>${active ? 'Active' : 'Use'}</button></li>`;
    }).join('')}</ul>
    <p class="hint">Beastwars switches profiles but never writes the mouse’s memory. Edit the stored profiles in Logitech G HUB (and quit it before using this page).</p>`;
}

function lightHtml() {
  const s = session;
  if (!s.snapshot) return needMouse('Lighting');
  const zones = s.zones;
  if (zones === undefined) return '<p class="hint">Reading lighting zones…</p>';
  if (!zones?.length) return '<p class="hint">No lighting this page can set on this mouse.</p>';
  return `<div class="ms-zones">${zones.map((z) => {
      const col = zoneColors.get(z.index) || '#ff7a1a';
      const hasFixed = z.effects.some((e) => e.id === 1), hasOff = z.effects.some((e) => e.id === 0);
      return `<div class="ms-zone"><label class="swatch"><input type="color" value="${col}" data-act="zone-color" data-zone="${z.index}" aria-label="${esc(z.locationName)} colour"><span>${esc(z.locationName)}</span></label>
        <button type="button" class="btn small" data-act="zone-static" data-zone="${z.index}"${!hasFixed || s.busy ? ' disabled' : ''}>Set colour</button>
        <button type="button" class="btn ghost small" data-act="zone-off" data-zone="${z.index}"${!hasOff || s.busy ? ' disabled' : ''}>Off</button></div>`;
    }).join('')}</div>
    <p class="hint">A static colour or off, until the mouse powers off; the lighting stored in it isn’t changed.</p>`;
}
