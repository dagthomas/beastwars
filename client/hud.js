// DOM heads-up display. Numbers use fixed-width digit cells so values never
// jiggle; everything updates only when its value changes.
import { WEAPONS, WEAPON_ORDER, ITEMS, POWERUPS } from '/shared/game.js';
import { WEAPON_ICONS, ICONS, itemIcon, MEDAL_ICONS } from './ui/icons.js';
import { MEDALS, MEDAL_ORDER } from '/shared/medals.js';
import { settings } from './settings.js';
import { wrapHud, applyHudLayout, hudWrapper } from './hudlayout.js';
import { applyCrosshair } from './crosshair.js';
import { esc } from './ui/dom.js';

const $ = (id) => document.getElementById(id);
const hex = (c) => '#' + c.toString(16).padStart(6, '0');

// Render a number into fixed-width digit cells, left-padded with dim zeros.
function digits(el, value, width) {
  const s = String(Math.max(0, Math.round(value)));
  const pad = Math.max(0, width - s.length);
  let html = '';
  for (let i = 0; i < pad; i++) html += '<i class="dim">0</i>';
  for (const ch of s) html += `<i>${ch}</i>`;
  el.innerHTML = html;
}

// Bars show 0..100 as the main fill and 100..200 as an "overcharge" layer.
function setBar(bar, value) {
  const fill = bar.querySelector('.v-fill'), over = bar.querySelector('.v-over');
  const v = Math.max(0, Math.min(200, value));
  fill.style.width = `${Math.min(v, 100) / 2}%`;
  over.style.left = '50%';
  over.style.width = `${Math.max(0, v - 100) / 2}%`;
  // (the same for the HUD editor's upright bars: hudlayout.js d = 2)
  bar.style.setProperty('--f', `${Math.min(v, 100) / 2}%`);
  bar.style.setProperty('--o', `${Math.max(0, v - 100) / 2}%`);
}

// Items worth timing: powerups, the Mega and the armors (not shards), the
// ones with long respawns that players fight over.
export const isTimedItem = (type) => {
  const def = ITEMS[type];
  return !!def && (def.kind === 'powerup' || type === 'health_mega' || (def.kind === 'armor' && !!def.tier));
};
const TIMER_COLORS = { health_mega: 0x4aa8ff, armor_red: 0xff4a3a, armor_yellow: 0xffd23a, armor_green: 0x5ae05a };

const KILL_TEXT = { hurt: 'the void', falling: 'gravity', lava: 'the lava', slime: 'the slime', water: 'a watery grave', crush: 'the machinery' };

// a line onto the top of the kill feed (five at most), fading out after ms
function toKillfeed(d, ms) {
  const feed = $('killfeed');
  feed.prepend(d);
  while (feed.children.length > 5) feed.lastChild.remove();
  setTimeout(() => { d.classList.add('out'); setTimeout(() => d.remove(), 400); }, ms);
}

export class Hud {
  constructor() {
    this.el = $('hud');
    this.last = {};
    // fill static icons
    for (const e of document.querySelectorAll('[data-ico]')) e.innerHTML = ICONS[e.dataset.ico] || '';

    this.hp = { root: $('v-health'), num: $('hp-num'), bar: $('v-health').querySelector('.v-bar') };
    this.ar = { root: $('v-armor'), num: $('ar-num'), bar: $('v-armor').querySelector('.v-bar') };
    this.lowhp = $('lowhp');
    this.wp = { root: $('weapon-panel'), ico: $('wp-ico'), name: $('wp-name'), ammo: $('wp-ammo'), fill: $('wp-fill') };
    this.crosshair = $('crosshair');

    this.slots = {};
    const bar = $('weapons-bar');
    WEAPON_ORDER.forEach((w, i) => {
      const d = document.createElement('div');
      d.className = 'wslot';
      d.innerHTML = `<span class="n">${i + 1}</span>${WEAPON_ICONS[w]}<div class="a"></div>`;
      bar.appendChild(d);
      this.slots[w] = d;
    });

    this.pwEl = document.createElement('div');
    this.pwEl.id = 'powerups';
    this.itEl = Object.assign(document.createElement('div'), { id: 'item-timers' });
    this.el.append(this.pwEl, this.itEl);
    this.tintEl = document.createElement('div');
    this.tintEl.id = 'pw-tint';
    this.el.prepend(this.tintEl);
    // the groups made on first use are made now, so the layout (hudlayout.js)
    // can wrap every group once: they're empty (invisible) until used
    this.vtxEl = Object.assign(document.createElement('div'), { id: 'voice-tx' });
    this.voteEl = Object.assign(document.createElement('div'), { id: 'vote-banner' });
    this.el.append(this.vtxEl, this.voteEl, Object.assign(document.createElement('div'), { id: 'medal-pop' }));
    wrapHud(this.el);
    applyCrosshair(settings.crosshair);
  }

  // (showing it lays it out for this screen: every match start)
  show(on) {
    this.el.classList.toggle('hidden', !on);
    if (on) applyHudLayout();
  }

  // back to empty: the editor's simulation leaves nothing behind for a match
  reset() {
    for (const id of ['killfeed', 'pickup-feed', 'chat-log', 'center-msg', 'hit-dirs', 'medal-pop']) $(id)?.replaceChildren();
    for (const n of this.dmgNums?.values() ?? []) { clearTimeout(n.timer); n.el.remove(); }
    this.dmgNums?.clear();
    clearTimeout(this.centerT);
    this.powerups([]);
    this.itemTimers([]);
    this.tint(null);
    this.vote(null, {});
    this.voiceTx('', []);
    this.crosshairName(null);
    this.lowhp.classList.remove('on');
    this.last = {};
  }

  set(key, value, fn) {
    if (this.last[key] === value) return false;
    const prev = this.last[key];
    this.last[key] = value;
    fn(value, prev);
    return true;
  }

  // the weapon icons changed (Settings: letters or pictures): redraw them
  refreshWeaponIcons() {
    for (const w of WEAPON_ORDER) this.slots[w].querySelector('.wico')?.replaceWith(Object.assign(document.createElement('template'), { innerHTML: WEAPON_ICONS[w] }).content.firstChild);
    this.last.wpcur = null; // (the big panel redraws on its next update)
  }

  // ---------------------------------------------------------- vitals
  stats(hp, ar, ac = 0) {
    // ProMode armor class: green / yellow / red
    this.set('ac', ac, (v) => { this.ar.root.dataset.ac = v || ''; });
    this.set('hp', hp, (v, prev) => {
      digits(this.hp.num, v, 3);
      setBar(this.hp.bar, v);
      const r = this.hp.root;
      r.classList.toggle('low', v > 0 && v <= 25);
      r.classList.toggle('mid', v > 25 && v <= 50);
      this.lowhp.classList.toggle('on', v > 0 && v <= 25);
      if (prev != null && v > prev) this.bump(r);
    });
    this.set('ar', ar, (v, prev) => {
      digits(this.ar.num, v, 3);
      setBar(this.ar.bar, v);
      if (prev != null && v > prev) this.bump(this.ar.root);
    });
  }

  bump(el) {
    el.classList.remove('bump');
    void el.offsetWidth;
    el.classList.add('bump');
  }

  // ---------------------------------------------------------- weapons
  setEnabledWeapons(list) {
    for (const w of WEAPON_ORDER) this.slots[w].classList.toggle('hidden', !list.includes(w));
    this.last.weap = null;
  }

  weapons(current, owned, ammo) {
    const key = current + owned.join() + WEAPON_ORDER.map((w) => ammo[w]).join();
    this.set('weap', key, () => {
      for (const w of WEAPON_ORDER) {
        const s = this.slots[w];
        const have = owned.includes(w);
        s.classList.toggle('have', have);
        s.classList.toggle('cur', w === current);
        s.classList.toggle('empty', have && !WEAPONS[w].infinite && !ammo[w]);
        s.querySelector('.a').textContent = !have ? '' : WEAPONS[w].infinite ? '∞' : ammo[w] ?? 0;
      }
    });
    // big current-weapon panel
    this.set('wpcur', current, (w) => {
      this.wp.ico.innerHTML = WEAPON_ICONS[w] || '';
      this.wp.name.textContent = WEAPONS[w]?.name || '';
      this.wp.ico.classList.remove('swap');
      void this.wp.ico.offsetWidth;
      this.wp.ico.classList.add('swap');
      this.last.wpammo = null;
    });
    const def = WEAPONS[current];
    const a = def?.infinite ? -1 : ammo[current] ?? 0;
    this.set('wpammo', a, (v) => {
      const r = this.wp.root;
      r.classList.toggle('inf', v < 0);
      if (v < 0) { this.wp.ammo.innerHTML = '<i>∞</i>'; this.wp.fill.style.width = '100%'; r.classList.remove('low', 'empty'); return; }
      digits(this.wp.ammo, v, 3);
      // bar relative to a comfortable "full" amount for this weapon
      const full = Math.max((def?.pickupAmmo || 0) * 2, def?.startAmmo || 0, 20);
      this.wp.fill.style.width = `${Math.min(100, (v / full) * 100)}%`;
      const low = Math.max(2, Math.round(full * 0.15));
      r.classList.toggle('empty', v === 0);
      r.classList.toggle('low', v > 0 && v <= low);
    });
  }

  fired() {
    const c = this.crosshair;
    c.classList.add('fire');
    clearTimeout(this.fireT);
    this.fireT = setTimeout(() => c.classList.remove('fire'), 90);
  }

  // ---------------------------------------------------------- top info
  // transport: what carries the snapshots ('UDP', 'TCP', 'P2P', 'relay'; '' in solo)
  fpsText(physFps, target, renderFps, ping, raw, transport = '') {
    const cls = physFps >= 124 ? 'ok' : physFps < target * 0.9 ? 'lo' : '';
    const mouse = raw === false ? '<span class="fs"> · </span><span class="fp lo">mouse: accel</span>' : '';
    // (each part in its own span: the layout can stack them)
    const html = physFps === '' ? '' : `<span class="fp"><span class="${cls}">${physFps}</span> pmove</span><span class="fs"> · </span><span class="fp">${renderFps} fps</span><span class="fs"> · </span><span class="fp">${ping} ms${transport ? ` <span class="tp">${transport}</span>` : ''}</span>${mouse}`;
    this.set('fps', html, (v) => { $('fps').innerHTML = v; });
  }

  speedText(ups) { this.set('spd', ups, (v) => { $('speed').innerHTML = v > 0 ? `${v}<small>UPS</small>` : ''; }); }

  // (sudden: SUDDEN DEATH, a smaller face that fits the clock's box)
  timerText(t, low = false, sudden = false) {
    this.set('timer', t + low + sudden, () => { const e = $('timer'); e.textContent = t; e.classList.toggle('low', low); e.classList.toggle('sudden', sudden); });
  }

  // meName: whose score is "yours" (a spectator following someone: theirs; null: no own score)
  scoreLine({ me, leader, leaderName, fraglimit, label, meName = 'You' }) {
    const html = (meName ? `<span class="sc me">${esc(meName)}<b>${me}</b></span>` : '') + `<span class="sc">${esc(leaderName || 'Leader')}<b>${leader}</b></span>` +
      (fraglimit ? `<span class="sc">${label || 'Limit'}<b>${fraglimit}</b></span>` : '');
    this.set('score', html, (v) => { $('score-line').innerHTML = v; });
  }
  roomText(t) { this.set('room', t, (v) => { $('room-info').textContent = v; }); }

  // ---------------------------------------------------------- messages
  centerMsg(html, ms = 2500) {
    const el = $('center-msg');
    // the first line is the big title
    const body = html ? html.replace(/^<div>/, '<div class="big">') : '';
    el.innerHTML = body ? `<div class="cm">${body}</div>` : '';
    clearTimeout(this.centerT);
    if (ms && body) this.centerT = setTimeout(() => { el.innerHTML = ''; }, ms);
  }

  pickup(itemType, name) {
    const def = ITEMS[itemType];
    let color = '#ffd166';
    if (def?.kind === 'weapon' || def?.kind === 'ammo') color = hex(WEAPONS[def.weapon].color);
    else if (def?.kind === 'health') color = def.amount === 100 ? '#6ab8ff' : '#7dff9a';
    else if (def?.kind === 'armor') color = def.amount === 100 ? '#ff6a5a' : def.tier === 1 ? '#7ee07e' : '#ffd166';
    else if (def?.kind === 'powerup') color = hex(POWERUPS[def.powerup].color);
    const d = document.createElement('div');
    d.className = 'pk';
    d.style.setProperty('--c', color);
    d.innerHTML = `${itemIcon(itemType || 'ammo')}<span>${esc(name)}</span>`;
    const feed = $('pickup-feed');
    feed.appendChild(d);
    while (feed.children.length > 4) feed.firstChild.remove();
    setTimeout(() => d.remove(), 2300);
  }

  kill(killer, victim, mod, meInvolved, suicide = false) {
    const d = document.createElement('div');
    d.className = 'kf' + (meInvolved ? ' me' : '');
    const icon = WEAPON_ICONS[mod] || ICONS.skull;
    // (with letters for icons the letters are the name: RL, not RL ROCKET)
    const wname = mod === 'telefrag' ? 'TELEFRAG' : settings.weaponIcons === 'pictures' ? WEAPONS[mod]?.short : null;
    d.innerHTML = killer && !suicide
      ? `<span>${esc(killer)}</span>${icon}${wname ? `<span class="kf-w">${esc(wname)}</span>` : ''}<span>${esc(victim)}</span>`
      : `${ICONS.skull}<span>${esc(victim)}</span><span style="color:var(--dim)">${KILL_TEXT[mod] ? 'met ' + KILL_TEXT[mod] : 'self-destructed'}</span>`;
    toKillfeed(d, 6000);
  }

  // ---------------------------------------------------------- medals
  // yours: a big badge punches in under the crosshair with rays and its
  // points; several in a row stack up
  medalPop(key, count) {
    const m = MEDALS[key];
    if (!m) return;
    const box = $('medal-pop') || document.body.appendChild(Object.assign(document.createElement('div'), { id: 'medal-pop' }));
    const d = document.createElement('div');
    d.className = 'medal';
    d.style.setProperty('--c', hex(m.color));
    d.innerHTML = `<div class="medal-rays"></div><div class="medal-badge">${MEDAL_ICONS[key]}${count > 1 ? `<b>×${count}</b>` : ''}</div><div class="medal-name">${esc(m.name)}</div><div class="medal-pts">+${m.points} style</div>`;
    box.appendChild(d);
    while (box.children.length > 3) box.firstChild.remove();
    setTimeout(() => { d.classList.add('out'); setTimeout(() => d.remove(), 500); }, 2200);
  }

  // anyone's: a line in the kill feed
  medalFeed(name, key, me) {
    const m = MEDALS[key];
    if (!m) return;
    const d = document.createElement('div');
    d.className = 'kf medal-kf' + (me ? ' me' : '');
    d.style.setProperty('--c', hex(m.color));
    d.innerHTML = `<span>${esc(name)}</span><span class="kf-medal">${MEDAL_ICONS[key]}${esc(m.name)}</span>`;
    toKillfeed(d, 5000);
  }

  // screen confetti for a capture (a canvas over the HUD, gone in ~3 s)
  confetti(colors) {
    const c = document.createElement('canvas');
    c.className = 'confetti';
    const w = c.width = innerWidth, h = c.height = innerHeight;
    this.el.appendChild(c);
    const x = c.getContext('2d');
    const bits = Array.from({ length: 160 }, (_, i) => ({
      x: Math.random() * w, y: -Math.random() * h * 0.5, vx: (Math.random() - 0.5) * 120, vy: 80 + Math.random() * 160,
      r: Math.random() * 6, vr: (Math.random() - 0.5) * 10, s: 5 + Math.random() * 7, col: colors[i % colors.length],
    }));
    const t0 = performance.now();
    let last = t0;
    const frame = (now) => {
      const dt = Math.min(0.05, (now - last) / 1000); last = now;
      const age = (now - t0) / 1000;
      x.clearRect(0, 0, w, h);
      x.globalAlpha = Math.max(0, Math.min(1, (3.2 - age) / 0.8));
      for (const b of bits) {
        b.vy += 140 * dt; b.x += (b.vx + Math.sin(age * 3 + b.r) * 40) * dt; b.y += b.vy * dt; b.r += b.vr * dt;
        x.save(); x.translate(b.x, b.y); x.rotate(b.r); x.scale(1, Math.cos(age * 6 + b.r));
        x.fillStyle = b.col; x.fillRect(-b.s / 2, -b.s / 4, b.s, b.s / 2); x.restore();
      }
      if (age < 3.2) requestAnimationFrame(frame); else c.remove();
    };
    requestAnimationFrame(frame);
  }

  chat(name, text, team = false) {
    const d = document.createElement('div');
    if (name == null) { d.className = 'sys'; d.textContent = text; }
    else d.innerHTML = `${team ? '<span class="tm">TEAM</span> ' : ''}<span class="who">${esc(name)}:</span> ${esc(text)}`;
    if (team) d.classList.add('team');
    const log = $('chat-log');
    log.appendChild(d);
    while (log.children.length > 7) log.firstChild.remove();
    setTimeout(() => d.remove(), 12000);
  }

  // Damage you deal, floating up from the target. Rapid hits on the same
  // target within half a second add up into one growing number.
  damageNumber(key, x, y, dmg) {
    // (Settings: Damage numbers off, or their size)
    const size = Number(settings.dmgNumSize ?? 1);
    if (!(size > 0)) return;
    this.el.style.setProperty('--dz', String(size));
    this.dmgNums = this.dmgNums || new Map();
    const now = performance.now();
    let n = this.dmgNums.get(key);
    if (n && now - n.t < 550 && n.el.isConnected) {
      n.total += dmg;
      n.t = now;
    } else {
      const el = document.createElement('div');
      el.className = 'dmgnum';
      this.el.appendChild(el);
      n = { el, total: dmg, t: now };
      this.dmgNums.set(key, n);
    }
    const el = n.el;
    el.style.left = `${x}%`;
    el.style.top = `${y}%`;
    el.textContent = Math.round(n.total);
    el.className = 'dmgnum ' + (n.total >= 100 ? 'huge' : n.total >= 60 ? 'big' : n.total >= 30 ? 'mid' : '');
    void el.offsetWidth;
    el.classList.add('pop');
    clearTimeout(n.timer);
    n.timer = setTimeout(() => { el.remove(); if (this.dmgNums.get(key) === n) this.dmgNums.delete(key); }, 950);
  }

  // the name of whoever is under the crosshair (null: fade it out)
  crosshairName(name, team = null, friend = false) {
    if (!this.xname) {
      this.xname = document.createElement('div');
      this.xname.id = 'xname';
      // (it moves with the crosshair)
      (hudWrapper('crosshair') || this.el).appendChild(this.xname);
    }
    const el = this.xname;
    if (name == null) {
      if (el.classList.contains('on') && !this.xnameFade) this.xnameFade = setTimeout(() => { el.classList.remove('on'); this.xnameFade = null; }, 700);
      return;
    }
    clearTimeout(this.xnameFade); this.xnameFade = null;
    const key = name + '|' + team + '|' + friend;
    if (this.last.xname !== key) {
      this.last.xname = key;
      el.textContent = name;
      el.className = 'on' + (team ? ' t-' + team : '') + (friend ? ' friend' : '');
    } else el.classList.add('on');
  }

  // CPMA-style hit feedback: the marker grows with the damage (the same
  // 25-damage bands as the hit tones), the crosshair pulses and tints,
  // stronger and white-hot on a kill
  hitMarker(kill = false, dmg = 0) {
    // (Settings: the X and the crosshair flash each have a switch)
    if (settings.hitMarker !== false) this.hitX(kill, dmg);
    if (settings.hitFlash === false) return;
    const c = this.crosshair;
    c.classList.remove('hit', 'frag');
    void c.offsetWidth;
    c.classList.add(kill ? 'frag' : 'hit');
    clearTimeout(this.xhT);
    this.xhT = setTimeout(() => c.classList.remove('hit', 'frag'), kill ? 420 : 200); // (then it eases back)
  }

  hitX(kill, dmg) {
    const h = $('hitmarker');
    h.classList.toggle('kill', kill);
    h.style.setProperty('--hs', kill ? 1.35 : (0.85 + Math.min(3, Math.floor(dmg / 25)) * 0.12).toFixed(2));
    h.classList.remove('fade');
    h.classList.add('on');
    clearTimeout(this.hitT);
    this.hitT = setTimeout(() => { h.classList.remove('on'); h.classList.add('fade'); }, 110);
  }

  // a running vote: what, the tally, time left and the keys
  vote(v, keys) {
    if (!this.voteEl) { this.voteEl = document.createElement('div'); this.voteEl.id = 'vote-banner'; this.el.appendChild(this.voteEl); }
    const html = !v ? '' : `<div class="vb-t">VOTE <span>${esc(v.text)}</span></div>
      <div class="vb-k"><kbd>${esc(keys.yes)}</kbd> Yes <b>${v.yes}</b> · <kbd>${esc(keys.no)}</kbd> No <b>${v.no}</b> · ${v.left}s${v.mine != null ? ` · you voted ${v.mine ? 'yes' : 'no'}` : ''}</div>`;
    this.set('vote', html, (x) => { this.voteEl.innerHTML = x; this.voteEl.classList.toggle('on', !!x); });
  }

  // a timeout: the match is frozen
  pause(p) {
    if (!this.pauseEl) { this.pauseEl = document.createElement('div'); this.pauseEl.id = 'pause-banner'; this.el.appendChild(this.pauseEl); }
    const html = !p ? '' : `<div class="pb-t">TIMEOUT</div><div class="pb-c">${Math.floor(p.left / 60)}:${String(p.left % 60).padStart(2, '0')}</div><div class="pb-s">called by ${esc(p.by)} · type <kbd>/timein</kbd> in chat to resume</div>`;
    this.set('pause', html, (x) => { this.pauseEl.innerHTML = x; this.pauseEl.classList.toggle('on', !!x); });
  }

  // warmup banner: who's ready, how to ready up, or the countdown
  warmup(w) {
    const html = !w ? '' : w.countdown
      ? `<div class="wu-count"><small>Match starts in</small><b>${w.countdown}</b></div>`
      : `<div class="wu-title">Warmup</div>
         ${w.teams ? `<div class="wu-hint">Pick a side: <kbd>${esc(w.teams.red)}</kbd> <b class="t-red">Red</b>${w.teams.mine === 'red' ? ' (you)' : ''} · <kbd>${esc(w.teams.blue)}</kbd> <b class="t-blue">Blue</b>${w.teams.mine === 'blue' ? ' (you)' : ''}</div>` : ''}
         <div class="wu-hint">${w.meReady ? 'You are <em>ready</em> — waiting for the others' : `Press <kbd>${esc(w.key)}</kbd> when you're ready`}</div>
         <div class="wu-list">${w.players.map((p) => `<span class="${p.ready ? 'on' : ''}${p.me ? ' me' : ''}${p.team === 'red' || p.team === 'blue' ? ' team-' + p.team : ''}">${p.ready ? '✓' : '·'} ${esc(p.name)}</span>`).join('')}</div>`;
    this.set('warmup', html, (v) => { const e = $('warmup'); e.innerHTML = v; e.classList.toggle('show', !!v); });
  }

  underwater(kind) {
    this.set('uw', kind, (v) => { const e = $('underwater'); e.className = v; });
  }

  // direction of an attacker, relative to where we look (degrees, + = left)
  hitFrom(relYaw, amount) {
    const box = $('hit-dirs');
    // reuse the marker already pointing roughly that way
    const ang = -relYaw;
    let m = [...box.children].find((c) => Math.abs(((Number(c.dataset.a) - ang) % 360 + 540) % 360 - 180) < 25);
    if (!m) {
      m = document.createElement('div');
      m.className = 'hit-dir';
      box.appendChild(m);
      if (box.children.length > 6) box.firstChild.remove();
    }
    m.dataset.a = ang;
    m.style.setProperty('--a', `${ang}deg`);
    m.style.setProperty('--o', Math.min(1, 0.7 + amount / 60).toFixed(2));
    m.classList.remove('show');
    void m.offsetWidth;
    m.classList.add('show');
    clearTimeout(m.timer);
    m.timer = setTimeout(() => m.remove(), 1300);
  }

  damage(amount) {
    const f = $('damage-flash');
    f.style.transition = 'none';
    f.style.opacity = Math.min(settings.reduceFlash ? 0.12 : 0.35, 0.1 + amount / 150);
    void f.offsetWidth;
    f.style.transition = 'opacity .5s';
    f.style.opacity = 0;
  }

  // ---------------------------------------------------------- powerups
  powerups(list) {
    const html = list.map((p) => `<div class="pw${p.left <= 3 ? ' ending' : ''}" style="--c:${hex(p.color)}">${ICONS[p.k] || ''}${esc(p.name)} <b>${p.left}</b></div>`).join('');
    this.set('pw', html, (v) => { this.pwEl.innerHTML = v; });
  }

  // the long-respawn items you took yourself, counting down to their return
  // (game.js): [{ item, left (s), held (ProMode mega: not started yet) }].
  // Rows are kept and only their text changes, so they slide in once.
  itemTimers(list) {
    const key = list.map((t) => `${t.item}:${t.held ? '-' : t.left}`).join('|');
    if (this.last.it === key) return;
    this.last.it = key;
    const rows = this.itRows || (this.itRows = []);
    while (rows.length > list.length) rows.pop().remove();
    list.forEach((t, i) => {
      let r = rows[i];
      if (!r) { r = rows[i] = document.createElement('div'); r.className = 'it'; this.itEl.appendChild(r); }
      if (r.dataset.item !== t.item) {
        const def = ITEMS[t.item];
        const c = def.kind === 'powerup' ? POWERUPS[def.powerup].color : TIMER_COLORS[t.item] ?? 0xffffff;
        r.dataset.item = t.item;
        r.style.setProperty('--c', hex(c));
        r.innerHTML = `${itemIcon(t.item)}<b></b>`;
      }
      r.classList.toggle('soon', !t.held && t.left <= 5);
      r.lastChild.textContent = t.held ? '–' : t.left >= 60 ? `${Math.floor(t.left / 60)}:${String(t.left % 60).padStart(2, '0')}` : String(t.left);
    });
  }

  tint(color, invis) {
    this.set('tint', `${color}:${invis}`, () => {
      if (!color) { this.tintEl.style.opacity = 0; return; }
      this.tintEl.style.background = `radial-gradient(ellipse at center, transparent 55%, ${hex(color)}55 100%)`;
      this.tintEl.style.opacity = invis ? 0.5 : 1;
    });
  }

  // voice chat: your own "transmitting" light, and who's talking near you
  voiceTx(state, talkers = []) {
    const key = `${state}|${talkers.join('')}`;
    if (this.last.vtx === key) return;
    this.last.vtx = key;
    if (!this.vtxEl) {
      this.vtxEl = document.createElement('div');
      this.vtxEl.id = 'voice-tx';
      this.el.appendChild(this.vtxEl);
    }
    const me = state ? `<div class="vt-me ${state}">${ICONS.mic}<span>${state === 'blocked' ? 'MIC BLOCKED' : 'TALKING'}</span></div>` : '';
    this.vtxEl.innerHTML = me + talkers.slice(0, 5).map((n) => `<div class="vt-other">${ICONS.sound}<span>${esc(n)}</span></div>`).join('');
  }

  // ---------------------------------------------------------- scoreboard
  // team modes: RED 3 : 1 BLUE, with each flag's state in CTF
  teamLine({ red, blue, mine, limit, flags, carrying }) {
    const flagTxt = (t) => {
      const f = flags?.find((x) => x.t === t);
      if (!f) return '';
      return `<i class="flag-state ${f.s}">&#9873; ${f.s === 'base' ? 'home' : f.s === 'taken' ? 'taken' : 'dropped'}</i>`;
    };
    const html = `<span class="sc team t-red${mine === 'red' ? ' me' : ''}">RED<b>${red}</b>${flagTxt('red')}</span>` +
      `<span class="sc team t-blue${mine === 'blue' ? ' me' : ''}">BLUE<b>${blue}</b>${flagTxt('blue')}</span>` +
      (limit ? `<span class="sc">Limit<b>${limit}</b></span>` : '') +
      (carrying ? '<span class="sc carrying">YOU HAVE THE FLAG: BRING IT HOME</span>' : '');
    this.set('score', html, (v) => { $('score-line').innerHTML = v; });
  }

  showScores(on, rows, meId, title, teamScore = null) {
    const sb = $('scoreboard');
    const was = !sb.classList.contains('hidden');
    sb.classList.toggle('hidden', !on);
    if (!on) { this.last.sb = null; return; }
    // medal tokens: one chip per medal kind with its count
    const tokens = (md) => MEDAL_ORDER.filter((k) => md?.[k]).map((k) => `<span class="tok" style="--c:${hex(MEDALS[k].color)}" title="${esc(MEDALS[k].name)}: ${esc(MEDALS[k].text)}">${MEDAL_ICONS[k]}${md[k] > 1 ? `<b>${md[k]}</b>` : ''}</span>`).join('');
    const table = (list, offset = 0) => `<table><tr><th></th><th>Beast</th><th class="num">${teamScore ? 'Score' : 'Frags'}</th><th class="num">Deaths</th><th class="num" title="Damage dealt / taken">Dmg</th><th class="num" title="Accuracy, all weapons">Acc</th><th class="num">Style</th><th>Medals</th><th class="num">Ping</th></tr>` +
      list.map((r, i) => `<tr class="row${r.id === meId ? ' me' : ''}${r.team === 'spectator' ? ' spec' : ''}" style="--i:${was ? 0 : i + offset}"><td class="rank">${r.team === 'spectator' ? (r.queued && !r.watch ? '#' + r.queued : '-') : i + 1}</td><td><span class="dot" style="color:${hex(r.color ?? 0xffffff)};background:${hex(r.color ?? 0xffffff)}"></span>${esc(r.name)}${r.host ? '<span class="host">HOST</span>' : ''}${r.watch ? '<span class="host">WATCHING</span>' : r.team === 'spectator' ? '<span class="host">IN LINE</span>' : ''}${r.voice ? `<span class="vc ${r.voice}" title="${r.voice === 'mute' ? 'Muted' : r.voice === 'talk' ? 'Talking' : 'Voice chat on'}">${r.voice === 'mute' ? ICONS.mute : ICONS.sound}</span>` : ''}</td><td class="num">${r.frags}</td><td class="num">${r.deaths}</td><td class="num dmg">${r.stats ? `${r.stats.dg}<small>/${r.stats.dt}</small>` : ''}</td><td class="num">${accText(r.stats)}</td><td class="num sty">${r.style || 0}</td><td class="toks">${tokens(r.medals)}</td><td class="num">${r.ping}</td></tr>`).join('') + '</table>';
    let html = `<h3>${ICONS.trophy}${esc(title)}</h3>`;
    if (teamScore) {
      for (const t of ['red', 'blue']) {
        const list = rows.filter((r) => r.team === t);
        html += `<div class="sb-team t-${t}"><b>${t.toUpperCase()}</b><span>${teamScore[t] ?? 0}</span></div>` + table(list);
      }
    } else {
      const playing = rows.filter((r) => r.team !== 'spectator');
      const waiting = rows.filter((r) => r.team === 'spectator' && !r.watch).sort((a, b) => a.queued - b.queued);
      html += table(playing) + (waiting.length ? '<div class="sb-team"><b>IN LINE</b></div>' + table(waiting, playing.length) : '');
    }
    // watchers (joined spectate-only): a list of names, not players
    const watching = rows.filter((r) => r.watch);
    if (watching.length) html += `<div class="sb-watchers"><b>WATCHING</b>${watching.map((r) => `<span${r.id === meId ? ' class="me"' : ''}>${esc(r.name)}</span>`).join('')}</div>`;
    const me = rows.find((r) => r.id === meId);
    if (me?.stats) html += weaponStats(me.stats);
    this.set('sb', html, (v) => { sb.innerHTML = v; });
  }
}

// CPMA's accuracy qualifiers: a weapon's accuracy only counts after this many shots
const ACC_MIN = { mg: 50, sg: 100, gl: 10, rl: 15, lg: 150, rg: 10, pg: 50, bfg: 15, gt: 5 };
function accText(st) {
  if (!st) return '';
  let sh = 0, hi = 0;
  for (const w of Object.keys(st.sh)) { sh += st.sh[w]; hi += st.hi[w] || 0; }
  return sh ? `${Math.round((hi / sh) * 100)}%` : '-';
}
// your weapons: accuracy per weapon (dim until it qualifies) and your big pickups
function weaponStats(st) {
  const ws = WEAPON_ORDER.filter((w) => st.sh[w]);
  if (!ws.length && !Object.keys(st.it).length) return '';
  const cells = ws.map((w) => {
    const pct = Math.round(((st.hi[w] || 0) / st.sh[w]) * 100);
    return `<div class="ws${st.sh[w] < ACC_MIN[w] ? ' dim' : ''}" style="--c:${hex(WEAPONS[w].color)}" title="${st.hi[w] || 0} hits / ${st.sh[w]} shots">${WEAPON_ICONS[w]}<b>${pct}%</b><small>${st.hi[w] || 0}/${st.sh[w]}</small></div>`;
  }).join('');
  const IT = [['ra', 'RA', '#ff6a5a'], ['ya', 'YA', '#ffd166'], ['ga', 'GA', '#7ee07e'], ['mh', 'MH', '#6ab8ff'], ['quad', 'Quad', '#3a7bff']];
  const items = IT.filter(([k]) => st.it[k]).map(([k, n, c]) => `<span style="--c:${c}">${n} <b>${st.it[k]}</b></span>`).join('');
  return `<div class="sb-stats"><div class="sb-sh">Your weapons</div><div class="ws-row">${cells}</div>${items ? `<div class="it-row">${items}</div>` : ''}</div>`;
}
