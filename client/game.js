// Client game: runs the local player's Q3 pmove at com_maxfps in its own
// frame loop, predicts weapons, interpolates remote players, and renders.

import * as THREE from 'three';
import { makeComposer, padLights, compileFor, primeEffects, bloomOn, bake } from './warmup.js';
import { updateMaterials, setRelief } from './render/materials.js';
import { CollisionWorld, MASK_SHOT } from '/shared/collision.js';
import { loadClientMap } from './mapload.js';
import { isTimedItem } from './hud.js';
import { matchClock } from './clock.js';
import {
  Pmove, createPlayerState, createUserCmd, AngleVectors,
  PM_NORMAL, PM_DEAD, PM_FREEZE, PM_SPECTATOR, PMF_DUCKED, PMF_JUMP_HELD, PMF_RESPAWNED, PMF_TIME_KNOCKBACK,
  BUTTON_ATTACK, ENTITYNUM_NONE, CONTENTS_LAVA, CONTENTS_SLIME, MASK_WATER,
} from '/shared/pmove.js';
import {
  WEAPONS, WEAPON_ORDER, ITEMS, SPAWN_HEALTH, RESPAWN_DELAY,
  WEAPON_DROP_TIME, WEAPON_RAISE_TIME, muzzlePoint, shotgunPattern, machinegunEnd,
  missileTrajectory, evalTrajectory, radiusDamage, knockbackVelocity, knockbackScale, splashRadiusFor, boxesOverlap,
  spawnLoadout, stepMissile, missileWeapon, railTrace, MISSILE_KIND, BEST_WEAPONS, gauntletTrace,
  POWERUPS, QUAD_FACTOR, HASTE_FACTOR, powerupsFromBits, bfgScale,
} from '/shared/game.js';
import { WorldView } from './render/world.js';
import { BlobShadows } from './render/blobshadows.js';
import { Effects } from './render/effects.js';
import { AnimalModel, makeWeapon, flatMat, animatePunch, animateWeapon, furFromSettings } from './render/models.js';
import { fireWeapon, sharedGeometry } from './render/weapons.js';
import { VictoryStage } from './render/victory.js';
import { settings } from './settings.js';
import { lookSensitivity } from './weaponsens.js';
import { forcedLook, lookKey, forcedAppearance } from './enemycolor.js';
import { PERF, furShells, renderDue, budget, resRatio, menuRatio, ratioForHeight, nativeRatio, RES_MIN } from './perf.js';
import { MODES } from '/shared/modes.js';
import { TeamFx } from './render/teamfx.js';
import { Badges } from './render/badges.js';
import { accuracyAwards } from './accuracy.js';
import { GridLight } from './render/gridlight.js';
import { SurfaceLookup } from './render/surfaces.js';
import { MEDALS } from '/shared/medals.js';
import { MapAmbience } from './ambience-audio.js';
import { Movers, moverDefs } from '/shared/movers.js';
import { traceShot, hitTop, hitBox, HIT_HALF, HIT_MINS, HIT_DEAD_TOP } from '/shared/hitbox.js';
import { HitboxView } from './render/hitboxes.js';
import { sampleAt, renderDelay } from '/shared/lagcomp.js';

const HUD_HZ = 120; // HUD updates a second, whatever the frame rate

// render remote players this far in the past: ~1.5 snapshot intervals
// (snapshots arrive every ~32 ms); brief gaps are covered by extrapolation
// Remote players are drawn this far in the past so there are always two
// samples to blend between. It adapts to the actual lag of their updates
// (see onSnap), within these bounds.
const INTERP_MIN = 30;
const INTERP_MAX = 250;
const INTERP_START = 60;
const FIRE_SOUND = { rocket: 'rocket_fire', grenade: 'grenade_fire', plasma: 'plasma', bfg: 'bfg' };
const MUZZLE_COLOR = { rocket: 0xff8040, grenade: 0xa0ff80, plasma: 0x6aaaff, bfg: 0x80ff80 };
const STATE_SEND_MS = 15;
const VICTORY_FADE_OUT = 650, VICTORY_FADE_IN = 750; // ms: the match to black, the trophy stage in
const r1 = (v) => Math.round(v * 10) / 10;
const cssHex = (c) => '#' + c.toString(16).padStart(6, '0'); // 0xff8040 -> '#ff8040'

const _pm = new THREE.Matrix4(), _frustum = new THREE.Frustum(), _sphere = new THREE.Sphere(), _gun = new THREE.Vector3();
// eyes: beasts this close to the camera look at things this close to them
const GAZE_RANGE_CAM = 1500, GAZE_RANGE = 800;
const GUN_LOD_DIST = 450; // farther: the gun in their hands is one flat-coloured mesh (models.js setGunLod)
const BODY_LOD_DIST = 800; // and the body one mesh too (setBodyLod; fur shells end at 900, perf.js furShells)
const _camFwd = new THREE.Vector3();
// how deep a body stands in liquid, from its feet / waist / head contents:
// 0 dry, 1 wading, 2 swimming at the surface, 3 under
const waterLevel = (feet, waist, head) => (!(feet & MASK_WATER) ? 0 : !(waist & MASK_WATER) ? 1 : !(head & MASK_WATER) ? 2 : 3);
// splash colours: lava orange, slime green, water blue-white
const LAVA_FX = [0xff8a30, 0xffc060], SLIME_FX = [0x8aff40, 0xc8ff90], WATER_FX = [0xcfe8ff, 0xffffff];
const liquidColors = (liquid) => (liquid & CONTENTS_LAVA ? LAVA_FX : liquid & CONTENTS_SLIME ? SLIME_FX : WATER_FX);

// the scoreboard rows (snapshot 'sc', intermission 'scores') onto the players;
// returns who has the best accuracy with each weapon (an icon over their head)
function applyScores(players, rows) {
  for (const [id, f, d, ping, style, medals, stats] of rows) {
    const p = players.get(id);
    if (p) { p.frags = f; p.deaths = d; p.ping = ping; p.style = style; p.medals = medals; p.stats = stats; }
  }
  return accuracyAwards([...players.values()]);
}

export class ClientGame {
  constructor({ net, input, audio, renderer, hud, joined, map, onLeave, onPauseChange, onStat }) {
    this.onStat = onStat || null; // (kind, data): the local player's frags, deaths and badges (analytics)
    this.statLog = { kills: 0, deaths: 0, byWeapon: {}, badges: {} };
    this.net = net;
    this.input = input;
    this.audio = audio;
    this.renderer = renderer;
    this.hud = hud;
    this.onLeave = onLeave;
    this.onPauseChange = onPauseChange;

    this.myId = joined.you;
    this.code = joined.code;
    this.settingsRoom = joined.settings;
    this.ownerId = joined.owner;
    this.matchStart = joined.matchStart;
    this.phase = joined.phase || 'match';
    this.readyIds = new Set(joined.ready || []);
    this.countdownEnd = joined.end || 0;
    this.queue = joined.queue || [];
    this.flagState = joined.flags || null;
    this.teamScore = joined.ts || null;
    this.round = joined.round || null;
    this.vote = joined.vote || null;
    this.timeout = joined.pause ? { until: joined.pause.until, by: joined.pause.by } : null;
    this.frozen = 0; // Freeze Tag: our own thaw progress + 1 while frozen
    net.setServerTime(joined.time);

    this.scene = new THREE.Scene();
    // near plane 4: better depth precision (no z-fighting); the gun has its own pass
    this.camera = new THREE.PerspectiveCamera(75, 1, 4, 14000);
    this.camera.up.set(0, 0, 1);

    // first-person weapon is drawn in its own scene on top of the world
    this.viewScene = new THREE.Scene();
    this.viewCam = new THREE.PerspectiveCamera(60, 1, 0.5, 200);
    this.viewCam.up.set(0, 1, 0);
    this.viewScene.add(new THREE.HemisphereLight(0xfff0e0, 0x404050, 2.2));
    const vl = new THREE.DirectionalLight(0xffffff, 1.6);
    vl.position.set(1, 2, 1);
    this.viewScene.add(vl);
    this.viewHolder = new THREE.Group();
    this.viewScene.add(this.viewHolder);

    // the graphics preset and light count are fixed for the match (a light
    // pool that changed size would recompile every lit material)
    PERF.fast = settings.quality === 'fast';
    PERF.lights = settings.lights;
    this.effects = new Effects(this.scene, this.camera);
    this.teamFx = new TeamFx(this.scene);
    this.hitboxView = new HitboxView(this.scene); // "Show hitboxes" (debug)

    // bloom: only over-bright things (lamps, portals, pads, explosions, beams) glow
    // (built in warmup.js, which compiles the same chain in the menu)
    this.composer = makeComposer(renderer, this.scene, this.camera);
    this.bloom = this.composer.bloom;
    this.composerSize = [0, 0];

    // players
    this.players = new Map(); // id -> remote/local info
    this.interpDelay = INTERP_START;
    this.corpses = new Map(); // server corpse id -> {o, t, doll, colors}
    for (const p of joined.players) this.addPlayer(p);

    this.ps = createPlayerState();
    this.ps.pm_type = PM_DEAD;
    this.ps.health = 0;
    this.cmd = createUserCmd();
    this.viewAngles = [0, 0, 0];
    this.spawnCount = 0;
    const lo = spawnLoadout(this.settingsRoom);
    this.me = {
      hp: 0, ar: 0, ammo: lo.ammo, weapons: lo.weapons, dead: true, deathTime: 0,
    };
    this.weapon = lo.weapon;
    this.pendingWeapon = lo.weapon;
    this.lastWeapon = lo.weapon;
    this.hud.setEnabledWeapons(this.settingsRoom.weapons);
    this.weaponState = 'ready';
    this.weaponTime = 0;
    this.shotLog = []; // [{t, w}] to reconcile ammo with the server
    this.powerupEnds = {}; // powerup -> performance.now() when it runs out
    this.firingLG = false;
    this.kick = 0; // view weapon recoil
    this.padTouch = new Set();
    this.localMissiles = new Map(); // cid -> predicted own rocket/grenade
    this.nextCid = 1;
    this.gazeMissiles = new Map(); // 'l'/'s' + id -> { x, y, z, vx, vy, vz, frame, dead } (what eyes follow)
    this.camGaze = { x: 0, y: 0, z: 0 }; // the camera, for eye contact
    this.serverMissiles = new Map(); // id -> {kind, segs: [tr...], owner, explodeAt, explodePos}
    this.pendingExplosions = [];
    this.lastStateSend = 0;
    this.landTime = -1e9; this.landChange = 0;
    this.stepTime = -1e9; this.stepChange = 0;
    this.bobCycle = 0;
    this.intermission = null;
    this.itemsStr = joined.items;
    this.itemTimers = joined.itemTimers || [];
    this.myItems = new Map(); // item index -> { item, rt }: the ones you took, for the HUD's item timers
    this.scores = new Map();

    this.teleportCount = 0;
    this.moverRows = new Map((joined.movers || []).map((r) => [r[0], r])); // doors / plats / buttons: [i, st, t0]
    this.setMap(map);
    for (const d of joined.drops || []) this.worldView.addDrop(d);

    this.physFrames = 0; this.renderFrames = 0; this.physFps = 0; this.renderFps = 0; this.fpsT = performance.now();
    this.running = true;
    this.paused = false;

    this.followId = null; // spectating: the player whose view we're riding (null: free fly)
    if (this.spectating) this.placeSpectator();
    this.bindNet();
    this.startLoops();
    this.hud.show(true);
    this.updateViewWeapon();
  }

  // ------------------------------------------------------------ setup

  setMap(map) {
    if (this.worldView) this.worldView.dispose();
    this.mapAmbience?.stop();
    this.mapAmbience = new MapAmbience(this.audio, map.speakers); // the map's target_speakers
    this.map = map;
    const base = map.world || new CollisionWorld(map.brushes);
    // doors, plats and buttons (shared/movers.js), in the states the server
    // sent: this.world is a view of the static world that also collides
    // with them where they are at our estimate of the server's time
    this.movers = moverDefs(map).length ? new Movers(map, base) : null;
    this.moverSound = new Map();
    if (this.movers) {
      this.movers.load([...this.moverRows.values()]);
      this.moverT = this.net.serverTime();
      this.movers.advance(this.moverT);
      this.movers.advance(this.moverT);
    }
    this.world = this.movers ? this.movers.world : base;
    this.worldView = new WorldView(this.scene, this.map);
    // blobs under beasts and pickups (Shadows: Blobs); a Quake 3 map's
    // lightmaps hold the world's own shadows
    this.blobs?.dispose();
    this.blobs = settings.shadows !== 'off' ? new BlobShadows(this.scene, this.world) : null;
    this.locSpots = null; // (chat locations are per map)
    this.worldView.effects = this.effects;
    this.worldView.renderer = this.renderer;
    this.effects.bigRockets = () => this.settingsRoom?.mode === 'ra';
    this.effects.onBlast = (pos, kind) => this.worldView.fogBlast(pos, kind === 'bfg' ? 340 : kind === 'plasma' ? 40 : 130);
    this.worldView.setItems(this.itemsStr);
    this.worldView.setTimers(this.itemTimers);
    this.effects.world = this.world;
    this.onPauseChange?.(this.paused);
    this.effects.clear();
    this.serverMissiles.clear();
    this.localMissiles.clear();
    padLights(this.scene); // the light count in steps, as the menu warm-up compiled it (warmup.js)
  }

  // a player's animal voice line; false if its clips aren't loaded yet
  voice(id, kind, pos) {
    const head = this.players.get(id)?.appearance?.head || 'fox';
    return this.audio.animal(head, kind, pos, { id });
  }

  addPlayer(info) {
    if (info.appearance?.head) this.audio.loadAnimal(info.appearance.head);
    if (this.players.has(info.id)) return;
    const p = {
      id: info.id, name: info.name, appearance: info.appearance, team: info.team || 'free', watch: !!info.wa,
      frags: info.frags || 0, deaths: info.deaths || 0, ping: 0,
      snaps: [], model: null, dead: !!info.dead, deadTime: 0, gibbed: false,
      render: { o: [0, 0, 0], v: [0, 0, 0], a: [0, 0], fl: 0, gr: 1, w: 'sg', lg: 0, d: 1 },
    };
    this.players.set(info.id, p);
    // (built a frame later, one a frame: a room filling up with bots at
    // once was one long freeze; buildPendingModel)
    if (info.id !== this.myId) (this.pendingModels ||= []).push(p);
  }

  // A joined player's beast, built (one a frame) with its textures sent to
  // the GPU then, rather than on its first draw. Until then the player is
  // simply not drawn.
  buildPendingModel() {
    const q = this.pendingModels;
    while (q?.length) {
      const p = q.shift();
      if (p.model || this.players.get(p.id) !== p) continue;
      const look = forcedLook(settings.enemyColors, this.players.get(this.myId), p, this.teamMode);
      p.lookKey = lookKey(look);
      p.model = this.beastModel(p.appearance, look);
      p.model.setWeapon(p.render.w || 'sg');
      p.model.root.visible = false;
      this.scene.add(p.model.root);
      const seen = new Set();
      p.model.root.traverse((o) => {
        for (const mt of o.material ? [o.material].flat() : []) {
          for (const t of [mt.map, mt.normalMap, mt.alphaMap, mt.emissiveMap]) if (t && !seen.has(t)) { seen.add(t); this.renderer.initTexture(t); }
        }
      });
      return;
    }
  }

  // a remote player's model: as they chose, or in a forced colour (Pro:
  // enemy colours, enemycolor.js), glowing when "bright"
  beastModel(appearance, look) {
    const m = new AnimalModel(look ? forcedAppearance(appearance, look.color) : appearance);
    if (look?.bright) m.setBright(look.color);
    m.prebuildLod();
    return m;
  }

  // Pro: forced enemy / teammate colours, checked every frame so they follow
  // the setting, joins, team switches and spectating at once. A model whose
  // look changed is rebuilt (only while alive: a corpse or gibs keep the
  // body they died in; the swap happens on respawn).
  forcedLooks() {
    const me = this.players.get(this.myId);
    for (const p of this.players.values()) {
      if (p.id === this.myId || !p.model || p.dead || p.render.d) continue;
      const look = forcedLook(settings.enemyColors, me, p, this.teamMode);
      const key = lookKey(look);
      if ((p.lookKey || '') === key) continue;
      p.lookKey = key;
      const old = p.model, m = this.beastModel(p.appearance, look);
      m.adoptMotion(old);
      m.setWeapon(old.weaponId || 'sg');
      m.root.position.copy(old.root.position);
      m.root.rotation.copy(old.root.rotation);
      m.root.visible = old.root.visible;
      this.scene.remove(old.root);
      old.dispose();
      this.scene.add(m.root);
      p.model = m;
    }
  }

  removePlayer(id) {
    const p = this.players.get(id);
    if (!p) return;
    if (p.model) { this.scene.remove(p.model.root); p.model.dispose(); }
    if (p.ice) { this.scene.remove(p.ice); p.ice.geometry.dispose(); p.ice.material.dispose(); }
    p.badges?.dispose();
    this.effects.hideBeam(id);
    this.audio.lightning(id, false);
    this.players.delete(id);
    // their splash and footstep state (waterFx, footsteps) goes with them
    this.wet?.delete(id);
    this.steps?.delete(id);
  }

  name(id) { return this.players.get(id)?.name ?? '???'; }

  // Resolution: a fixed scale from the settings, or 'auto': watch how far
  // apart frames arrive against the fastest the display has managed, drop
  // the resolution a step when they keep running late and creep back up
  // once there's headroom again.
  dynamicResolution(tNow) {
    const d = this.dyn || (this.dyn = { last: tNow, ema: 0, best: 1000, scale: 1, slow: 0, fast: 0, applied: 0 });
    const dt = tNow - d.last;
    d.last = tNow;
    const timed = dt > 0 && dt < 250;
    if (timed) this.frameTiming(d, dt);
    // Render resolution (perf.js): fixed settings follow the window; 'auto'
    // starts at 1080p and steps down 10% at a time while frames run late
    // (slower than 60 fps, or clearly slower than this display manages),
    // down to 540p, and back up (to native) once there's headroom
    // 'auto125' does the same, aiming for 125 fps (the physics rate) and going
    // down to 360p for it; on a display that can't show 125 frames (a 60 Hz
    // screen: the best frame time seen stays over ~9 ms) it aims for 60 instead
    const res = settings.renderRes ?? 'auto';
    let ratio;
    if (res !== 'auto' && res !== 'auto125') ratio = resRatio(res);
    else {
      if (d.ratio == null) d.ratio = resRatio('auto');
      if (timed) this.autoResolution(d, dt, res === 'auto125' && d.best < 9.5);
      ratio = d.ratio;
    }
    if (Math.abs(ratio - d.applied) > 0.01) {
      d.applied = ratio;
      this.renderer.setPixelRatio(ratio);
    }
  }

  // the smoothed frame time against the best this display has managed
  frameTiming(d, dt) {
    d.ema = d.ema ? d.ema + (dt - d.ema) * 0.05 : dt;
    d.best = Math.max(4, Math.min(d.best * 1.0005, d.ema)); // slowly forget a best that no longer holds
    // the frame budget effects, fur and shadows scale themselves by (perf.js)
    const over = Math.min(1, Math.max(0, (d.ema / d.best - 1.1) / 0.5));
    PERF.load += (over - PERF.load) * 0.1;
  }

  // 'auto' / 'auto125': a step down after 1.5 s of late frames, up after 6 s
  // of headroom (fast: aiming for 125 fps)
  autoResolution(d, dt, fast) {
    const target = fast ? 125 : 60;
    // (a render cap under the target is the player's choice, not lateness)
    const budgetMs = Math.max(1000 / (target - 2), settings.renderCap ? 1050 / settings.renderCap : 0);
    const late = d.ema > budgetMs || d.ema > d.best * 1.3;
    const room = d.ema < Math.min(1000 / (target * 1.25), d.best * 1.08);
    if (late) { d.slow += dt; d.fast = 0; } else if (room) { d.fast += dt; d.slow = 0; } else { d.slow = d.fast = 0; }
    if (d.slow > 1500) { d.ratio = Math.max(ratioForHeight(fast ? 360 : RES_MIN), d.ratio * 0.9); d.slow = 0; d.best *= 1.05; }
    if (d.fast > 6000) { d.ratio = Math.min(nativeRatio(), d.ratio * 1.1); d.fast = 0; }
  }

  // ------------------------------------------------------------ loops

  // Compile every shader the fight will need before it starts: each gun
  // (with its flash, smoke and heat), missiles, explosions, gibs, tracers,
  // rails, beams, confetti. Otherwise the first shot of each weapon or
  // effect compiles mid-fight and the game hitches.
  warmShaders() {
    const r = this.renderer;
    const temp = [];
    try {
      for (const id of Object.keys(WEAPONS)) {
        for (const sc of [this.scene, this.viewScene]) {
          const w = makeWeapon(id);
          w.position.set(this.camera.position.x, this.camera.position.y, this.camera.position.z);
          if (w.userData.flash) w.userData.flash.visible = true;
          for (const p of w.userData.puffs || []) p.visible = true;
          sc.add(w);
          temp.push([sc, w]);
        }
      }
      const unprime = primeEffects(this.effects, this.camera.position);
      // three.js skips objects outside the view: compile ignoring frustums,
      // for the target the world is drawn into (the bloom chain's or the
      // screen: they need different programs). The menu's warm-up
      // (warmup.js) has normally compiled all of these already.
      compileFor(r, this.scene, this.camera, bloomOn() ? this.composer.readBuffer : null);
      compileFor(r, this.viewScene, this.viewCam, null);
      unprime();
    } catch (err) {
      console.warn('shader warm-up', err);
    }
    for (const [sc, w] of temp) sc.remove(w);
  }

  startLoops() {
    this.warmShaders();
    // physics: a Q3-style Com_Frame loop at com_maxfps with integer msec
    this.lastFrame = Math.floor(performance.now());
    this.ticker = new Worker(new URL('./ticker.worker.js', import.meta.url));
    this.ticker.onmessage = () => this.physLoop();
    this.physLoop();
    const raf = (t) => {
      if (!this.running) return;
      this.watchHitch(t);
      if (renderDue(t, settings.renderCap)) this.renderFrame(t);
      requestAnimationFrame(raf);
    };
    this.lastRender = performance.now();
    requestAnimationFrame(raf);
  }

  // A frame that came over a second late in a match you're looking at (a
  // freeze: a shader built mid-fight, the GPU process stalled): reported
  // with what the GPU had to compile meanwhile and what had just happened,
  // a few times a match, so one on someone else's PC can be traced
  watchHitch(t) {
    if (!this.loafs) {
      // Chrome's long-animation-frame entries: which script ran how long in
      // the frames that froze (none: the GPU process or the driver stalled)
      this.loafs = [];
      this.blurred = !document.hasFocus();
      this.onBlur = () => { this.blurred = true; };
      window.addEventListener('blur', this.onBlur);
      try {
        this.loafObs = new PerformanceObserver((list) => { this.loafs.push(...list.getEntries()); if (this.loafs.length > 20) this.loafs.splice(0, this.loafs.length - 20); });
        this.loafObs.observe({ type: 'long-animation-frame' });
      } catch { /* not this browser */ }
      this.hitchT0 = t;
    }
    const progs = this.renderer.info.programs?.length || 0;
    const gap = this.lastRaf ? t - this.lastRaf : 0;
    // (alt-tabbed away, or another window over it: the browser stops drawing, nothing froze)
    const away = this.blurred || !document.hasFocus();
    if (gap > 1000 && document.visibilityState === 'visible' && !away && !this.mapLoading && (this.hitches || 0) < 3) {
      this.hitches = (this.hitches || 0) + 1;
      const from = t - gap - 50;
      const frames = this.loafs.filter((e) => e.startTime + e.duration >= from);
      const scripts = frames.flatMap((e) => e.scripts || []).sort((a, b) => b.duration - a.duration);
      const file = (u) => (u || '').split('/').pop().split('?')[0];
      const info = {
        ms: Math.round(gap), programs: progs, newPrograms: progs - (this.hitchProgs ?? progs), events: (this.recentEvents || []).join(' '),
        script: Math.round(scripts.reduce((s, x) => s + x.duration, 0)),
        layout: Math.round(frames.reduce((s, e) => s + (e.styleAndLayoutStart ? e.startTime + e.duration - e.styleAndLayoutStart : 0), 0)),
        top: scripts.slice(0, 3).map((x) => `${x.sourceFunctionName || x.invoker || '?'}@${file(x.sourceURL)}:${Math.round(x.duration)}`).join(' '),
        players: this.players.size, secs: Math.round((t - this.hitchT0) / 1000),
      };
      console.warn('[hitch]', JSON.stringify(info));
      this.onStat?.('hitch', info);
    }
    this.blurred = false;
    this.lastRaf = t;
    this.hitchProgs = progs;
  }

  // Com_Frame: run a frame once at least 1000/com_maxfps whole ms have
  // passed, with msec = the real elapsed integer milliseconds.
  physLoop() {
    if (!this.running) return;
    const minMsec = Math.floor(1000 / settings.maxfps);
    const now = Math.floor(performance.now());
    const msec = now - this.lastFrame;
    if (msec >= minMsec) {
      this.lastFrame = now;
      // an error in one frame mustn't stop the loop for good (you'd stand
      // frozen, no keys or mouse): report it once, keep ticking
      try { this.frame(Math.min(msec, 200)); } catch (err) {
        console.error('physics frame', err);
        if (!this.frameErr) { this.frameErr = true; this.hud.chat(null, `Game error (please report): ${err?.message || err}`); }
      }
      this.physFrames++;
    }
    // wake just after the next whole-millisecond boundary
    this.ticker.postMessage(performance.timeOrigin + this.lastFrame + minMsec + 0.02);
  }

  stop() {
    this.running = false;
    this.loafObs?.disconnect();
    if (this.onBlur) window.removeEventListener('blur', this.onBlur);
    document.getElementById('hud')?.classList.remove('spectating');
    document.getElementById('watch-bar')?.classList.add('hidden');
    this.endVictory();
    clearTimeout(this.fadeT);
    this.fadeEl?.remove(); // (the veil goes with the match)
    this.ticker.terminate();
    this.voiceChat?.stop();
    this.audio.lightning('me', false);
    for (const id of this.players.keys()) this.audio.lightning(id, false);
    this.audio.stopLoops(); // (a rocket in flight, a saw, a BFG charge: their sweeps ran from our frames)
    // the network's messages are the next screen's again (late snapshots
    // and chat no longer reach this match; the lobby gets its 'close' back)
    for (const [type, fn, prev] of (this.netHooks || []).reverse()) this.net.off(type, fn, prev);
    this.netHooks = [];
    this.worldView.dispose();
    this.blobs?.dispose();
    // the GPU memory the rest of the scene holds: the beasts, the effects,
    // the first-person guns' paws and the bloom chain's render targets
    for (const p of this.players.values()) p.model?.dispose();
    for (const w of this.viewGuns?.values() || []) w.traverse((o) => { if (o.isMesh && !sharedGeometry(o.geometry)) o.geometry.dispose(); });
    this.effects.dispose();
    this.composer.dispose();
    this.mapAmbience?.stop();
    if (this.audio.world === this.world) this.audio.world = null;
    if (this.audio.audible === this.hearsAt) this.audio.audible = null;
    this.hud.centerMsg(''); // (a message held for good, 'Spectating', an intermission's, isn't the next match's)
    this.hud.show(false);
    this.renderer.setPixelRatio(menuRatio(settings.renderRes)); // back to the menu backdrop's resolution
  }

  // ------------------------------------------------------------ physics frame

  frame(msec) {
    const ps = this.ps;
    const input = this.input;
    const active = input.locked && !this.chatOpen && !this.paused && !this.mapLoading;

    // actions
    for (const a of input.consumeActions()) this.onAction(a, active);
    this.mouseLook(active);
    const jump = this.buildCmd(msec, active);
    this.moveRules(jump);

    const wasGround = ps.groundEntityNum !== ENTITYNUM_NONE;
    this.advanceMovers();
    // the other living players block us (Q3's CONTENTS_BODY: no walking
    // through each other), each a Q3 movement box where we draw them
    const events = Pmove({ ps, cmd: this.cmd, world: this.world, bodies: ps.pm_type === PM_NORMAL ? this.moveBodies() : null });
    for (const ev of events) this.onPmoveEvent(ev, wasGround);

    if (ps.pm_type === PM_NORMAL) this.touchTriggers();

    // spectators fly around freely (Q3's PM_SPECTATOR)
    if (this.spectating) ps.pm_type = PM_SPECTATOR;
    this.holdFollowView();
    this.requestRespawn(jump);

    this.weaponFrame(msec, this.cmd);
    this.runLocalMissiles();
    this.sendState();
  }

  // mouse look (the mouse is read every frame, used only while playing)
  mouseLook(active) {
    const [mx, my] = this.input.consumeMouse();
    if (!active) return;
    // pro mode: the weapon being switched to (or held) has its own sensitivity
    const k = lookSensitivity(settings, this.pendingWeapon || this.weapon, { spectating: this.spectating }) * 0.022;
    this.viewAngles[1] -= mx * k;
    this.viewAngles[0] += my * k * (settings.invert ? -1 : 1);
    if (this.viewAngles[0] > 89) this.viewAngles[0] = 89;
    if (this.viewAngles[0] < -89) this.viewAngles[0] = -89;
    this.viewAngles[1] = ((this.viewAngles[1] % 360) + 360) % 360;
  }

  // build usercmd; returns whether jump is held
  buildCmd(msec, active) {
    const input = this.input, cmd = this.cmd;
    cmd.forwardmove = active ? (input.down('forward') ? 127 : 0) - (input.down('back') ? 127 : 0) : 0;
    cmd.rightmove = active ? (input.down('right') ? 127 : 0) - (input.down('left') ? 127 : 0) : 0;
    const jump = active && input.down('jump');
    const crouch = active && input.down('crouch');
    cmd.upmove = jump ? 127 : crouch ? -127 : 0;
    cmd.buttons = active && input.down('attack') ? BUTTON_ATTACK : 0;
    cmd.angles[0] = this.viewAngles[0];
    cmd.angles[1] = this.viewAngles[1];
    cmd.angles[2] = 0;
    cmd.serverTime = this.ps.commandTime + msec;
    return jump;
  }

  // intermission and timeouts: nobody moves; nor do we while the next map
  // loads (the spawn point is on the new map: moving in the old one would
  // walk us out of it)
  moveRules(jump) {
    const ps = this.ps;
    if (this.intermission || this.timeout || this.mapLoading) ps.pm_type = PM_FREEZE;
    else if (ps.pm_type === PM_FREEZE && !this.me.dead) ps.pm_type = PM_NORMAL; // (a timeout ended)
    ps.promode = !!this.settingsRoom.promode;
    // powerups affect movement (ClientThink sets ps.speed every frame)
    ps.speed = this.has('haste') && !this.me.dead ? 320 * HASTE_FACTOR : 320;
    ps.flight = this.has('flight') && !this.me.dead;
    if (settings.autohop && jump && ps.groundEntityNum !== ENTITYNUM_NONE) ps.pm_flags &= ~PMF_JUMP_HELD;
  }

  // the movers where they are now (the server's clock): riding a plat and
  // being shoved by a door happen before the move (CG_AdjustPositionForMover)
  advanceMovers() {
    if (!this.movers) return;
    const ps = this.ps;
    this.moverT = this.net.serverTime();
    this.movers.advance(this.moverT);
    if (ps.pm_type === PM_NORMAL) {
      const b = this.movers.pushPlayer(ps);
      // can't get out of its way: the server hurts us and turns it back
      if (b >= 0 && performance.now() - (this.blockSent || 0) > 50) { this.blockSent = performance.now(); this.net.send({ type: 'mblock', i: b }); }
    }
  }

  // following someone: we stand still at their eye
  holdFollowView() {
    const fv = this.followView();
    if (!fv) return;
    const ps = this.ps;
    ps.origin[0] = fv.eye[0]; ps.origin[1] = fv.eye[1]; ps.origin[2] = fv.eye[2] - ps.viewheight;
    ps.velocity[0] = ps.velocity[1] = ps.velocity[2] = 0;
  }

  // death: respawn on attack after the delay
  requestRespawn(jump) {
    if (!this.me.dead || this.intermission || this.spectating || this.frozen || (this.arenaRounds && this.phase === 'match')) return;
    const waited = performance.now() - this.me.deathTime;
    if (waited > RESPAWN_DELAY && (this.cmd.buttons & BUTTON_ATTACK || (jump && waited > 3000))) {
      if (!this.respawnSent || performance.now() - this.respawnSent > 500) {
        this.net.send({ type: 'respawn' });
        this.respawnSent = performance.now();
      }
    }
  }

  // report state
  sendState() {
    const t = performance.now();
    if (t - this.lastStateSend < STATE_SEND_MS) return;
    const ps = this.ps;
    this.lastStateSend = t;
    this.net.send({
      type: 'st', n: this.spawnCount,
      o: [r1(ps.origin[0]), r1(ps.origin[1]), r1(ps.origin[2])],
      v: [ps.velocity[0], ps.velocity[1], ps.velocity[2]],
      a: [r1(this.viewAngles[0]), r1(this.viewAngles[1])],
      fl: ps.pm_flags & PMF_DUCKED ? 1 : 0,
      gr: ps.groundEntityNum !== ENTITYNUM_NONE ? 1 : 0,
      w: this.weapon, lg: this.firingLG || this.sawRev ? 1 : 0, tp: this.teleportCount,
      ct: Math.round(this.net.serverTime()), // when this state was sampled
    });
  }

  onAction(a, active) {
    if (a === 'escape' || !active) return;
    if (this.spectating && !this.intermission && this.spectatorAction(a)) return;
    if (a.startsWith('weapon_') && WEAPONS[a.slice(7)]) { this.wantWeapon(a.slice(7)); return; }
    switch (a) {
      case 'weapon_last': this.wantWeapon(this.lastWeapon); break;
      case 'weapon_next': this.cycleWeapon(1); break;
      case 'weapon_prev': this.cycleWeapon(-1); break;
      case 'chat': this.openChat(); break;
      case 'chat_team': this.openChat(true); break;
      case 'vote_yes': this.castVote(true); break;
      case 'vote_no': this.castVote(false); break;
      case 'ready': if (this.phase !== 'match') this.net.send({ type: 'ready' }); break;
      case 'team_red': this.pickTeam('red'); break;
      case 'team_blue': this.pickTeam('blue'); break;
    }
  }

  // spectating: fire follows the next player, the wheel cycles, jump flies free (Q3's follow)
  spectatorAction(a) {
    if (a === 'attack' || a === 'weapon_next') { this.cycleFollow(1); return true; }
    if (a === 'weapon_prev') { this.cycleFollow(-1); return true; }
    if (a === 'jump' && this.followId != null) { this.stopFollow(); return true; }
    return false;
  }

  wantWeapon(w) {
    if (!this.me.weapons.includes(w) || w === this.pendingWeapon) return;
    this.lastWeapon = this.pendingWeapon;
    this.pendingWeapon = w;
    this.audio.play('switch');
  }

  // the next / previous gun we own, in weapon order
  cycleWeapon(dir) {
    const n = WEAPON_ORDER.length;
    let i = WEAPON_ORDER.indexOf(this.pendingWeapon);
    for (let k = 0; k < n; k++) {
      i = (i + dir + n) % n;
      if (this.me.weapons.includes(WEAPON_ORDER[i])) { this.wantWeapon(WEAPON_ORDER[i]); break; }
    }
  }

  castVote(yes) {
    if (!this.vote) return;
    this.net.send({ type: 'vote', yes });
    this.myVote = yes;
  }

  onPmoveEvent(ev, wasGround) {
    if (ev.type === 'jump') this.audio.play('jump', null); // just the thud, no grunt
    else if (ev.type === 'land') {
      const d = ev.delta;
      if (ev.fall) this.net.send({ type: 'fall', kind: ev.fall });
      if (d > 7) {
        this.landChange = d > 60 ? -24 : d > 40 ? -16 : -8;
        this.landTime = performance.now();
        this.audio.play('land', null, { hard: d > 40 });
      }
    } else if (ev.type === 'step') {
      // smooth stair steps over 100 ms like cg.stepChange
      const old = this.stepOffset();
      this.stepChange = old - ev.delta;
      this.stepTime = performance.now();
    }
    void wasGround;
  }

  stepOffset() {
    const dt = performance.now() - this.stepTime;
    return dt < 100 ? this.stepChange * (100 - dt) / 100 : 0;
  }

  // jump pads (BG_TouchJumpPad: fires once while touching)
  touchTriggers() {
    const ps = this.ps;
    const pmin = [ps.origin[0] + ps.mins[0], ps.origin[1] + ps.mins[1], ps.origin[2] + ps.mins[2]];
    const pmax = [ps.origin[0] + ps.maxs[0], ps.origin[1] + ps.maxs[1], ps.origin[2] + ps.maxs[2]];
    this.map.jumppads.forEach((pad, i) => {
      const touching = boxesOverlap(pmin, pmax, pad.min, pad.max);
      if (touching && !this.padTouch.has(i) && pad.aimed) {
        // Quake 3 map pads are aimed at a target (AimAtTarget): keep them exact
        ps.velocity[0] = pad.velocity[0];
        ps.velocity[1] = pad.velocity[1];
        ps.velocity[2] = pad.velocity[2];
        ps.groundEntityNum = ENTITYNUM_NONE;
        this.audio.play('jumppad', null);
      } else if (touching && !this.padTouch.has(i)) {
        // Launch in the direction the player is moving (not towards a fixed
        // target): keep their heading, give at least the pad's horizontal
        // speed, and the pad's full upward kick. Standing still goes straight up.
        const hx = ps.velocity[0], hy = ps.velocity[1];
        const speed = Math.hypot(hx, hy);
        if (speed > 10) {
          // capped so pads aimed across the map do not fling you into a wall
          const padSpeed = Math.min(450, Math.hypot(pad.velocity[0], pad.velocity[1]));
          const s = Math.max(speed, padSpeed) / speed;
          ps.velocity[0] = hx * s;
          ps.velocity[1] = hy * s;
        } else {
          ps.velocity[0] = 0;
          ps.velocity[1] = 0;
        }
        ps.velocity[2] = pad.velocity[2];
        ps.groundEntityNum = ENTITYNUM_NONE;
        this.audio.play('jumppad', null);
      }
      if (touching) this.padTouch.add(i); else this.padTouch.delete(i);
    });
    // teleporters (TeleportPlayer): appear at the destination facing its
    // angle, moving forward at 400 u/s, briefly without ground control
    for (const tp of this.map.teleports || []) {
      if (!boxesOverlap(pmin, pmax, tp.min, tp.max)) continue;
      this.effects.impact([ps.origin[0], ps.origin[1], ps.origin[2]], [0, 0, 1], 0xffffff, 12);
      ps.origin[0] = tp.dest[0]; ps.origin[1] = tp.dest[1]; ps.origin[2] = tp.dest[2];
      const yaw = tp.yaw * Math.PI / 180;
      ps.velocity[0] = Math.cos(yaw) * 400; ps.velocity[1] = Math.sin(yaw) * 400; ps.velocity[2] = 0;
      ps.pm_time = 160;
      ps.pm_flags |= PMF_TIME_KNOCKBACK;
      this.viewAngles = [0, tp.yaw, 0];
      this.teleportCount++;
      this.padTouch.clear();
      this.audio.play('teleport', null);
      this.effects.impact([ps.origin[0], ps.origin[1], ps.origin[2]], [0, 0, 1], 0xffffff, 12);
      break;
    }
  }

  // ------------------------------------------------------------ weapons (PM_Weapon)

  weaponFrame(msec, cmd) {
    const ps = this.ps;
    if (ps.pm_type !== PM_NORMAL || this.me.dead) { this.setLG(false); this.bfgCharge(0); return; }

    if (this.weaponTime > 0) this.weaponTime -= msec;
    this.beginWeaponChange();
    if (this.weaponTime > 0) return;
    if (this.weaponSwitchStep()) return;
    if (this.bfgFrame(msec, cmd)) return;

    if (!(cmd.buttons & BUTTON_ATTACK) || (ps.pm_flags & PMF_RESPAWNED)) {
      this.weaponTime = 0;
      this.weaponState = 'ready';
      this.setLG(false);
      return;
    }

    const w = this.weapon;
    if (w === 'gt' ? !this.gauntletReach() : !this.hasAmmo(w)) return;
    this.shoot(w);
  }

  // begin weapon change (a shot in progress finishes first)
  beginWeaponChange() {
    if (this.weaponTime > 0 && this.weaponState === 'firing') return;
    if (this.pendingWeapon === this.weapon || this.weaponState === 'dropping') return;
    this.weaponState = 'dropping';
    this.weaponTime += WEAPON_DROP_TIME;
    this.setLG(false);
    this.bfgCharge(0); // switching away lets a charge go
  }

  // the old gun is down: raise the new one; raised: ready. True while switching
  weaponSwitchStep() {
    if (this.weaponState === 'dropping') {
      this.weapon = this.pendingWeapon;
      this.weaponState = 'raising';
      this.weaponTime += WEAPON_RAISE_TIME;
      this.updateViewWeapon();
      return true;
    }
    if (this.weaponState === 'raising') { this.weaponState = 'ready'; return true; }
    return false;
  }

  // BFG: hold to charge, let go to fire (a short tap fizzles). True: handled
  bfgFrame(msec, cmd) {
    if (this.weapon !== 'bfg' || !(this.me.ammo.bfg > 0 || this.bfgMs)) return false;
    const B = WEAPONS.bfg;
    if (cmd.buttons & BUTTON_ATTACK && !(this.ps.pm_flags & PMF_RESPAWNED)) {
      this.bfgCharge(Math.min(B.charge, (this.bfgMs || 0) + msec));
      this.weaponState = 'charging';
      return true;
    }
    if (!this.bfgMs) return false;
    const c = this.bfgMs / B.charge;
    this.bfgCharge(0);
    this.weaponState = 'ready';
    if (c < B.minCharge) { this.audio.play('noammo'); return true; }
    this.shoot('bfg', c);
    return true;
  }

  // the gauntlet only "fires" when something is in reach (PM_Weapon)
  gauntletReach() {
    this.gauntletBuzz();
    const ps = this.ps;
    const { muzzle, forward } = muzzlePoint(ps.origin, ps.viewheight, this.viewAngles);
    if (gauntletTrace(this.world, muzzle, forward, this.remoteBodies(), this.myId) >= 0) return true;
    this.weaponTime = 0;
    this.weaponState = 'ready';
    return false;
  }

  // ammo left for w? Out: click, and switch to the best gun with some
  hasAmmo(w) {
    if (this.me.ammo[w]) return true;
    this.audio.play('noammo');
    this.weaponTime += 500;
    this.setLG(false);
    // CG_OutOfAmmoChange: switch to the best weapon with ammo
    for (const cand of BEST_WEAPONS) {
      if (this.me.weapons.includes(cand) && (WEAPONS[cand].infinite || this.me.ammo[cand] > 0)) { this.pendingWeapon = cand; break; }
    }
    return false;
  }

  // one shot: spend the ammo, fire, and wait out the weapon's refire time
  shoot(w, charge) {
    if (!WEAPONS[w].infinite) {
      this.me.ammo[w]--;
      this.shotLog.push({ t: performance.now(), w });
    }
    this.fire(w, charge);
    this.weaponTime += WEAPONS[w].fireTime / (this.has('haste') ? HASTE_FACTOR : 1);
    if (this.has('quad')) this.audio.play('quad_fire', null);
    this.weaponState = 'firing';
  }

  // the BFG's charge in ms (0: none): the hum rises, the gun sparks
  bfgCharge(ms) {
    if (!ms && !this.bfgMs) return;
    this.bfgMs = ms;
    const p = ms / WEAPONS.bfg.charge;
    this.audio.bfgCharge(ms ? p : null);
    this.kick = Math.max(this.kick, p * 0.25 * (0.6 + Math.random() * 0.4));
    if (ms && this.viewWeapon && Math.random() < 0.2 + p * 0.6) {
      const at = this.viewMuzzleWorld();
      this.effects.glow.spawn({ pos: at, vel: [(Math.random() - 0.5) * 60, (Math.random() - 0.5) * 60, (Math.random() - 0.5) * 60], life: 0.2, size: 1 + p * 3, endSize: 0, color: 0x80ff80 });
    }
  }

  has(pw) { return (this.powerupEnds[pw] || 0) > performance.now(); }
  activePowerups() { return Object.keys(POWERUPS).filter((k) => this.has(k)); }

  explodeSound(pos, kind) {
    this.audio.play(kind === 'plasma' ? 'plasma_hit' : 'explode', pos, { big: kind === 'bfg' });
  }

  // (the chainsaw's engine is a loop driven from renderFrame: audio.saw)
  gauntletBuzz() {}

  setLG(on) {
    if (this.firingLG === on) return;
    this.firingLG = on;
    this.audio.lightning('me', on, null);
  }

  fire(w, charge = 1) {
    const ps = this.ps;
    const angles = [this.viewAngles[0], this.viewAngles[1], 0];
    const { muzzle, forward, right, up } = muzzlePoint(ps.origin, ps.viewheight, angles);
    // the moment the other players were drawn at on screen (the last frame),
    // not 'now': the server rewinds them to exactly that (shared/lagcomp.js)
    const live = this.net.serverTime() - this.interpDelay;
    const vt = Math.round(this.renderTime != null && live - this.renderTime < 100 ? this.renderTime : live);
    const msg = {
      type: 'fire', w, a: [r1(angles[0]), r1(angles[1])],
      o: [ps.origin[0], ps.origin[1], ps.origin[2]], vt,
    };
    this.kick = 1;
    this.hud.fired();
    fireWeapon(this.viewWeapon);
    const flashPos = this.viewMuzzleWorld();
    switch (w) {
      case 'sg': this.fireShotgun(msg, flashPos, muzzle, forward, right, up); break;
      case 'mg': this.fireMachinegun(msg, flashPos, muzzle, forward, right, up); break;
      case 'gt': this.fireGauntlet(); break;
      case 'lg': this.setLG(true); break;
      case 'rg': this.fireRail(flashPos, muzzle, forward); break;
      default: if (MISSILE_KIND[w]) this.fireMissile(msg, MISSILE_KIND[w], flashPos, muzzle, forward, charge);
    }
    this.net.send(msg);
  }

  // the shotgun's pellets: the server spreads them from the same seed
  fireShotgun(msg, flashPos, muzzle, forward, right, up) {
    msg.seed = (Math.random() * 0xffffffff) >>> 0;
    this.audio.play('shotgun', null);
    this.effects.muzzleFlash(flashPos, 0xffc060);
    const bodies = this.remoteBodies();
    for (const end of shotgunPattern(muzzle, forward, right, up, msg.seed)) {
      const tr = traceShot(this.world, muzzle, end, bodies, this.myId);
      this.effects.tracer(flashPos, tr.endpos);
      this.shotHit(tr);
    }
  }

  fireMachinegun(msg, flashPos, muzzle, forward, right, up) {
    msg.seed = (Math.random() * 0xffffffff) >>> 0;
    this.audio.play('mg', null);
    this.effects.muzzleFlash(flashPos, 0xffe070);
    const end = machinegunEnd(muzzle, forward, right, up, msg.seed);
    const tr = traceShot(this.world, muzzle, end, this.remoteBodies(), this.myId);
    if (Math.random() < 0.5) this.effects.tracer(flashPos, tr.endpos);
    this.shotHit(tr, 0xcfc4b0, 2);
  }

  // a bullet's end: a puff on the wall, or blood from a corpse it struck
  // (no colour: impact's own defaults, as for the shotgun)
  shotHit(tr, color, size) {
    if (tr.fraction < 1 && tr.entityNum < 0) {
      if (color === undefined) this.effects.impact(tr.endpos, tr.normal);
      else this.effects.impact(tr.endpos, tr.normal, color, size);
    } else if (this.corpses.has(tr.entityNum)) this.hitCorpse(tr.endpos);
  }

  fireGauntlet() {
    this.audio.play('gauntlet_hit', null);
    this.kick = 1.4;
  }

  // rockets, grenades, plasma and the BFG: flown here at once (predicted),
  // swapped for the server's when it arrives
  fireMissile(msg, kind, flashPos, muzzle, forward, charge) {
    msg.cid = this.nextCid++;
    const t = this.localTime();
    const tr = missileTrajectory(kind, muzzle, forward, t);
    const m = { cid: msg.cid, kind, tr, pos: [...muzzle], lastT: t, born: t, alive: true, quad: this.has('quad') ? QUAD_FACTOR : 1 };
    this.localMissiles.set(msg.cid, m);
    this.effects.addMissile('l' + msg.cid, kind);
    if (kind === 'bfg') { msg.charge = Math.round(charge * 100) / 100; m.charge = msg.charge; this.sizeBall('l' + msg.cid, charge); this.kick = 2; }
    this.audio.play(FIRE_SOUND[kind], null);
    this.effects.muzzleFlash(flashPos, MUZZLE_COLOR[kind]);
  }

  fireRail(flashPos, muzzle, forward) {
    const rail = railTrace(this.world, muzzle, forward, this.remoteBodies(), this.myId);
    this.effects.rail(flashPos, rail.end, this.myColor());
    if (rail.hitWorld) this.effects.impact(rail.end, rail.normal, 0xffffff, 6);
    for (const id of rail.hits) {
      const c = this.corpses.get(id);
      if (c) this.hitCorpse([c.o[0], c.o[1], c.o[2] - 16]);
    }
    this.audio.play('rail', null);
    this.kick = 1.6;
  }

  myColor() { return railColor(this.players.get(this.myId)); }

  localTime() { return performance.now(); }

  // interpolated remote player boxes, for local visuals / prediction
  // bullets into a body on the floor: blood
  hitCorpse(pos) {
    this.effects.blood(pos, [0x8a1010], 3);
  }

  // a corpse shot to pieces: its actual limbs fly apart (while it still
  // lies there: the body is the player's own model until they respawn)
  onCorpseGib(ev) {
    const c = this.corpses.get(ev.c);
    this.corpses.delete(ev.c);
    let pos = ev.o;
    const p = c && this.players.get(c.id);
    if (p?.model && p.dead && !p.gibbed && p.model.root.visible) {
      const o = p.model.root.position;
      pos = [o.x, o.y, o.z];
      this.effects.limbGibs(p.model.detachParts(), [0, 0, 120], [pos[0], pos[1], pos[2] - 12]);
      p.gibbed = true;
    }
    this.effects.gib(pos, c?.colors || [0xffffff]);
    this.audio.play('gib', pos);
  }

  // blob shadows under the pickups that are there (render/blobshadows.js);
  // the floor under each is found once
  itemBlobs() {
    for (const v of this.worldView.itemViews || []) {
      if (!v.holder.visible || !v.group.visible) continue;
      if (v.blobFloor === undefined) v.blobFloor = this.blobs.floorAt(v.origin);
      if (v.blobFloor) this.blobs.add([v.origin[0], v.origin[1], v.group.position.z - 12], 26, 0.6, v.blobFloor);
    }
  }

  // Floor height under a point for the models' foot IK: null when there's
  // no floor within reach, NaN when the probe starts inside something.
  groundZ = (x, y, top, bottom) => {
    const tr = this.world.trace([x, y, top], [x, y, bottom]);
    if (tr.startsolid) return NaN;
    return tr.fraction < 1 ? tr.endpos[2] : null;
  };

  // EV_FOOTSTEP: a step every stride while running on the ground (walking
  // and crouching are silent, like Q3). Distance-driven, so players out of
  // sight are heard too. pos null = our own.
  // Splashes: falling into a liquid throws up a crown of droplets, jumping
  // out sprays them, swimming at the surface leaves a wake and under it
  // bubbles rise. Water is blue-white, slime green, lava orange with sparks.
  waterFx(id, o, vel, dt) {
    const w = this.world;
    if (!w?.pointContents) return;
    const feet = w.pointContents([o[0], o[1], o[2] - 20]);
    const waist = w.pointContents([o[0], o[1], o[2] + 4]);
    const head = w.pointContents([o[0], o[1], o[2] + 26]);
    const level = waterLevel(feet, waist, head);
    const st = this.wet || (this.wet = new Map());
    const prev = st.get(id) ?? level;
    st.set(id, level);
    const liquid = feet | waist;
    const col = liquidColors(liquid);
    // the surface is about where the waist (or the feet) crosses it
    const sz = level >= 2 ? o[2] + 4 : o[2] - 20;
    if (level > prev && prev === 0 && vel[2] < -150) this.splashIn(o, vel, sz, col, liquid);
    else if (level < prev && level <= 1 && vel[2] > 150) this.spray(o, sz, col, budget(14, o), 160 + vel[2] * 0.3, 60); // out
    else if (level >= 1 && level <= 2 && Math.hypot(vel[0], vel[1]) > 80 && Math.random() < dt * 22) this.wake(o, vel, sz, col);
    if (level === 3 && Math.random() < dt * 6) this.bubble(o, col);
  }

  // falling in: a crown of droplets (lava also flares up)
  splashIn(o, vel, sz, col, liquid) {
    this.spray(o, sz, col, budget(22, o), 180 + Math.min(300, -vel[2] * 0.4), 140);
    if (liquid & CONTENTS_LAVA) this.effects.flash([o[0], o[1], sz + 10], 0xff7020, 12000, 220, 0.25);
  }

  // n droplets thrown up from a ring around o at the surface, and a puff of mist
  spray(o, sz, col, n, up, spread) {
    const fx = this.effects;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, r = Math.random() * spread;
      fx.bits.spawn({ pos: [o[0] + Math.cos(a) * 12, o[1] + Math.sin(a) * 12, sz], vel: [Math.cos(a) * r, Math.sin(a) * r, up * (0.6 + Math.random() * 0.6)], life: 0.8, size: 1.1 + Math.random(), endSize: 0.4, color: col[i % 2], grav: 700 });
    }
    fx.mist.spawn({ pos: [o[0], o[1], sz + 4], vel: [0, 0, 20], life: 0.6, size: 6, endSize: 14, color: col[1], drag: 3 }); // mist
  }

  // swimming at the surface: droplets flicked off the back and a little foam
  wake(o, vel, sz, col) {
    const fx = this.effects;
    fx.bits.spawn({ pos: [o[0] - vel[0] * 0.04, o[1] - vel[1] * 0.04, sz], vel: [-vel[0] * 0.15 + (Math.random() - 0.5) * 40, -vel[1] * 0.15 + (Math.random() - 0.5) * 40, 50 + Math.random() * 60], life: 0.6, size: 1, endSize: 0.3, color: col[Math.random() < 0.5 ? 0 : 1], grav: 700 });
    if (Math.random() < 0.4) fx.mist.spawn({ pos: [o[0], o[1], sz + 1], vel: [0, 0, 0], life: 0.9, size: 3, endSize: 8, color: col[1], drag: 2 });
  }

  // under water: a bubble rises
  bubble(o, col) {
    this.effects.glow.spawn({ pos: [o[0] + (Math.random() - 0.5) * 10, o[1] + (Math.random() - 0.5) * 10, o[2] + 20], vel: [0, 0, 60 + Math.random() * 40], life: 1.1, size: 1.2, endSize: 0.6, color: col[1], drag: 0.5 });
  }

  footsteps(id, pos, vel, grounded, dt, appearance) {
    const st = this.steps || (this.steps = new Map());
    let s = st.get(id);
    if (!s) st.set(id, (s = { d: 0 }));
    const speed = Math.hypot(vel[0], vel[1]);
    if (!grounded || speed < 160) { s.d = Math.min(s.d, 30); return; }
    s.d += speed * dt;
    const stride = 58 + speed * 0.05;
    if (s.d < stride) return;
    s.d -= stride;
    const body = appearance?.body;
    const weight = body === 'bulky' ? 1.35 : body === 'round' ? 1.2 : body === 'slim' ? 0.8 : 1;
    // what's underfoot sets the sound (shallow liquid splashes)
    const o = pos || this.ps.origin;
    if (!this.surfaces || this.surfaces.map !== this.map) this.surfaces = new SurfaceLookup(this.map);
    const wet = this.world.pointContents?.([o[0], o[1], o[2] - 20]) & MASK_WATER;
    this.audio.play('step', pos, { weight, surf: wet ? 'splash' : this.surfaces.stepAt(o), slimy: appearance?.head === 'fish' });
  }

  // Another player stepping on a jump pad: its sound where they are (Q3's
  // EV_JUMP_PAD comes from their entity); once per touch, like ours
  remotePads(p, o) {
    const pads = this.map?.jumppads;
    if (!pads?.length) return;
    const touch = p.padTouch || (p.padTouch = new Set());
    for (let i = 0; i < pads.length; i++) {
      const pad = pads[i];
      const on = o[0] + 15 > pad.min[0] && o[0] - 15 < pad.max[0] && o[1] + 15 > pad.min[1] && o[1] - 15 < pad.max[1] &&
        o[2] + 32 > pad.min[2] && o[2] - 24 < pad.max[2];
      if (on && !touch.has(i)) { touch.add(i); this.audio.play('jumppad', [o[0], o[1], o[2]]); }
      else if (!on) touch.delete(i);
    }
  }

  // cg_drawCrosshairNames: who's under the crosshair, checked ~10x a second
  crosshairName(tNow) {
    if (tNow - (this.xnameT || 0) < 100) return;
    this.xnameT = tNow;
    if (this.me.dead || this.intermission || !this.world) { this.hud.crosshairName(null); return; }
    const { muzzle, forward } = muzzlePoint(this.ps.origin, this.ps.viewheight, this.viewAngles);
    const end = [muzzle[0] + forward[0] * 4000, muzzle[1] + forward[1] * 4000, muzzle[2] + forward[2] * 4000];
    const tr = traceShot(this.world, muzzle, end, this.remoteBodies(), this.myId);
    const p = tr.fraction < 1 && tr.entityNum >= 0 ? this.players.get(tr.entityNum) : null;
    if (!p) { this.hud.crosshairName(null); return; }
    const mine = this.players.get(this.myId)?.team;
    const team = this.teamMode && (p.team === 'red' || p.team === 'blue') ? p.team : null;
    this.hud.crosshairName(p.name, team, team && team === mine);
  }

  // a missile's position this frame, for the eyes (render/models.js setGaze
  // keeps the object, so a watched rocket is followed every frame)
  gazeMissile(key, pos, delta) {
    let t = this.gazeMissiles.get(key);
    if (!t) { t = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, frame: 0, dead: false }; this.gazeMissiles.set(key, t); }
    t.x = pos[0]; t.y = pos[1]; t.z = pos[2];
    if (delta) { t.vx = delta[0]; t.vy = delta[1]; t.vz = delta[2]; }
    t.frame = this.gazeFrame;
  }

  // What a remote beast looks at (a few times a second, near the camera
  // only): an incoming missile first (more so one heading its way), then
  // the camera up close (eye contact) or the nearest other beast within
  // GAZE_RANGE, else nothing (idle glances). No traces: cheap distances.
  pickGaze(p, camPos) {
    const h = p.headPt;
    let best = this.nearestThreat(h), kind = best ? 'threat' : null;
    if (!best) {
      const camS = this.cameraGaze(h, camPos);
      if (camS < Infinity) { best = this.camGaze; kind = 'camera'; }
      const q = this.nearestHead(p, h, camS);
      if (q) { best = q; kind = 'player'; }
    }
    if (best !== p.model.gazeAt) p.model.setGaze(best, kind);
  }

  // the missile in GAZE_RANGE that matters most: near, and more so heading this way
  nearestThreat(h) {
    const R2 = GAZE_RANGE * GAZE_RANGE;
    let best = null, bestS = Infinity;
    for (const t of this.gazeMissiles.values()) {
      const dx = h.x - t.x, dy = h.y - t.y, dz = h.z - t.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > R2) continue;
      const d = Math.sqrt(d2) || 1, sp = Math.hypot(t.vx, t.vy, t.vz) || 1;
      const at = (dx * t.vx + dy * t.vy + dz * t.vz) / (d * sp); // 1: straight at them
      const sc = d * (at > 0.8 ? 0.3 : at > 0 ? 0.6 : 1);
      if (sc < bestS) { bestS = sc; best = t; }
    }
    return best;
  }

  // the camera: eye contact when it's close and looking their way. Its
  // score against the other beasts' distances (Infinity: not a candidate);
  // camGaze follows the camera either way
  cameraGaze(h, camPos) {
    const c = this.camGaze;
    c.x = camPos.x; c.y = camPos.y; c.z = camPos.z;
    const dx = c.x - h.x, dy = c.y - h.y, dz = c.z - h.z;
    const dc = Math.hypot(dx, dy, dz);
    if (!(dc < GAZE_RANGE) || this.spectating) return Infinity;
    this.camera.getWorldDirection(_camFwd);
    const facing = -(dx * _camFwd.x + dy * _camFwd.y + dz * _camFwd.z) / (dc || 1);
    return dc * (facing > 0.95 ? 0.35 : facing > 0.7 ? 0.7 : 1.2);
  }

  // the nearest other live beast's head closer than bestS, else null
  nearestHead(p, h, bestS) {
    const R2 = GAZE_RANGE * GAZE_RANGE;
    let best = null;
    for (const q of this.players.values()) {
      if (q === p || q.id === this.myId || !q.headPt || q.headPt.dead) continue;
      const qx = q.headPt.x - h.x, qy = q.headPt.y - h.y, qz = q.headPt.z - h.z;
      const d2 = qx * qx + qy * qy + qz * qz;
      if (d2 > R2) continue;
      const d = Math.sqrt(d2);
      if (d < bestS) { bestS = d; best = q.headPt; }
    }
    return best;
  }

  // Interpolated remote bodies, for local visuals / prediction: their Q3
  // boxes (all that shots hit, shared/hitbox.js), as the server rewinds them
  // to what we saw.
  remoteBodies() {
    const out = [];
    const now = performance.now();
    for (const [id, c] of this.corpses) {
      if (now - c.t > 12000) { this.corpses.delete(id); continue; }
      out.push({ id, corpse: true, ...hitBox(c.o, HIT_DEAD_TOP) });
    }
    for (const p of this.players.values()) {
      if (p.id === this.myId || p.render.d || !p.model?.root.visible) continue;
      const r = p.render, o = r.o;
      // Q3's box, its top at this beast's height (shared/hitbox.js hitTop)
      const top = hitTop(p.appearance, r.fl & 1);
      out.push({
        id: p.id, ...hitBox(o, top),
      });
    }
    return out;
  }

  // the other players as movement blockers: Q3's 30 x 30 box, 56 tall (40
  // crouched), at their drawn positions (as CG_ClipMoveToEntities)
  moveBodies() {
    const out = this._moveBodies || (this._moveBodies = []);
    out.length = 0;
    for (const p of this.players.values()) {
      if (p.id === this.myId || !p.render || p.render.d || p.spectator || !p.model?.root.visible) continue;
      const o = p.render.o, top = (p.render.fl & 1) ? 16 : 32;
      const b = p._mb || (p._mb = { id: p.id, min: [0, 0, 0], max: [0, 0, 0] });
      b.min[0] = o[0] - 15; b.min[1] = o[1] - 15; b.min[2] = o[2] - 24;
      b.max[0] = o[0] + 15; b.max[1] = o[1] + 15; b.max[2] = o[2] + top;
      out.push(b);
    }
    return out.length ? out : null;
  }

  // blood goes on the body (the room's default) or on the box
  get bloodOnBody() { return this.settingsRoom?.hitboxes !== 'classic'; }

  // our own hitbox's top over the origin (standing or crouched)
  myTop() { return hitTop(this.players.get(this.myId)?.appearance, this.ps.pm_flags & PMF_DUCKED); }

  // our own body as the others' shots see it (remote lightning beams)
  myBody() {
    const ps = this.ps, o = ps.origin, top = this.myTop();
    return {
      id: this.myId, ...hitBox(o, top),
    };
  }

  // "Show hitboxes": wireframes of what shots hit (the boxes, with the
  // headshot zone when the room has the bonus) and, in another colour, the
  // body that only places the blood (shared/hitbox.js bodySpot)
  drawHitboxes() {
    if (!settings.showHitboxes) { if (this.hitboxView.items.size || this.hitboxView.legend) this.hitboxView.hide(); return; }
    const list = this.remoteBodies();
    const body = this.bloodOnBody;
    for (const b of list) {
      b.key = b.corpse ? 'c' + b.id : 'p' + b.id;
      const r = !b.corpse && body ? this.players.get(b.id)?.render : null;
      if (r) b.pose = { o: r.o, a: r.a, duck: !!(r.fl & 1), gr: !!r.gr, v: r.v, top: b.max[2] - r.o[2] };
    }
    this.hitboxView.update(list, { headshots: !!this.settingsRoom?.headshots, body });
  }

  // Predicted own rockets & grenades: movement, bounces, and self knockback
  runLocalMissiles() {
    if (!this.localMissiles.size) return;
    const t = this.localTime();
    const bodies = this.remoteBodies();
    for (const m of this.localMissiles.values()) {
      if (!m.alive) continue;
      const res = stepMissile(m, t, this.world, bodies, this.myId);
      if (!res) continue;
      if (res.explode) {
        m.alive = false;
        this.localExplosion(m, res.pos);
      } else if (res.bounce) {
        this.audio.play('bounce', m.pos);
      }
    }
    for (const [cid, m] of this.localMissiles) {
      if (!m.alive && t - m.born > 20000) this.localMissiles.delete(cid);
    }
  }

  localExplosion(m, pos) {
    this.effects.removeRocket('l' + m.cid); this.audio.missileStop('l' + m.cid);
    this.effects.explosion(pos, m.kind);
    this.explodeSound(pos, m.kind);
    const ps = this.ps;
    if (this.me.dead) return;
    const w = missileWeapon(m.kind);
    // splash measures to our hitbox (its top follows our beast), like the server
    const top = this.myTop();
    const rd = radiusDamage(pos, ps.origin, HIT_MINS, [HIT_HALF, HIT_HALF, top], w.splashDamage * (m.quad || 1) * (m.kind === 'bfg' ? bfgScale(m.charge) : 1), splashRadiusFor(w, this.settingsRoom.mode));
    if (!rd) return;
    // CanDamage: line of sight to the body centre or a corner
    const c = [ps.origin[0], ps.origin[1], ps.origin[2] + (HIT_MINS[2] + top) / 2];
    if (this.world.trace(pos, c, undefined, undefined, null, -1, MASK_SHOT).fraction < 1) {
      const ok = [[15, 15], [15, -15], [-15, 15], [-15, -15]].some(([x, y]) =>
        this.world.trace(pos, [c[0] + x, c[1] + y, c[2]], undefined, undefined, null, -1, MASK_SHOT).fraction === 1);
      if (!ok) return;
    }
    const mod = { rocket: 'rl', grenade: 'gl', plasma: 'pg', bfg: 'bfg' }[m.kind];
    const kb = knockbackVelocity(rd.dir, rd.points, knockbackScale(mod, this.settingsRoom.mode));
    if (kb) this.applyKick(kb.kvel, kb.time);
  }

  applyKick(v, time) {
    const ps = this.ps;
    ps.velocity[0] += v[0];
    ps.velocity[1] += v[1];
    ps.velocity[2] += v[2];
    if (!ps.pm_time) {
      ps.pm_time = time;
      ps.pm_flags |= PMF_TIME_KNOCKBACK;
    }
  }

  // ------------------------------------------------------------ network

  // (the handlers are the match's: stop() unhooks them and gives the lobby
  // back what it had, its 'close' above all)
  bindNet() {
    const net = { on: (type, fn) => { this.netHooks.push([type, fn, this.net.handlers.get(type)]); this.net.on(type, fn); } };
    this.netHooks = [];
    net.on('snap', (m) => this.onSnap(m));
    net.on('ev', (m) => this.onEvents(m.ev, m.t));
    net.on('spawn', (m) => this.onSpawn(m));
    net.on('kick', (m) => { if (!this.me.dead) this.applyKick(m.v, m.t); });
    net.on('hitconfirm', (m) => { if (settings.hitBeep !== false) this.audio.play('hit', null, { dmg: m.dmg }); this.hud.hitMarker(false, m.dmg); if (this.players.has(m.target)) this.lastTarget = m.target; });
    net.on('vote', (m) => { this.vote = m.vote; if (!m.vote) this.myVote = null; });
    net.on('pause', (m) => this.onPause(m));
    net.on('player_join', (m) => this.addPlayer(m.player));
    net.on('player_leave', (m) => { if (this.followId === m.id) this.stopFollow(); this.removePlayer(m.id); });
    net.on('owner', (m) => { this.ownerId = m.id; this.onPauseChange?.(this.paused); });
    net.on('chat', (m) => this.hud.chat(m.from == null ? null : m.name, m.text, !!m.team));
    net.on('settings', (m) => { this.settingsRoom = m.settings; this.hud.setEnabledWeapons(m.settings.weapons); });
    net.on('restart', (m) => this.onRestart(m));
    net.on('phase', (m) => this.onPhase(m));
    net.on('teams', (m) => this.onTeams(m));
    net.on('close', () => { this.hud.centerMsg('Disconnected from server', 0); });
    // sent back to the lobby while playing: the room stopped (an error in it,
    // on the server or in the solo / hosting worker; the reason came as an
    // 'error' toast). A leave of our own unhooks this first (stop()).
    net.on('left', () => this.onRoomGone());
  }

  // the room is gone under the match: it stops here, the pause screen (and its Leave) comes up
  onRoomGone() {
    if (this.roomGone) return;
    this.roomGone = true;
    this.hud.centerMsg('<div>The match stopped</div><div class="sub">the arena closed · Leave to go back</div>', 0);
    this.input.unlock();
  }

  onSnap(m) {
    // protocol v2 (m.vis): m.p is everyone this client is sent; the others
    // are culled (out of sight and earshot, shared/interest.js) until they're back
    const sent = m.vis ? new Set() : null;
    for (const e of m.p) this.snapPlayer(e, m.t, sent);
    if (sent) {
      // culled: no samples (hidden, silent) rather than a frozen stale pose
      for (const p of this.players.values()) if (p.id !== this.myId && !sent.has(p.id) && !p.netCulled) { p.netCulled = true; p.snaps = []; }
    }
    if (m.me) {
      this.reconcileMe(m.me);
      if (m.me.fz != null) this.frozen = m.me.fz; // (v2: our own Freeze Tag state rides in 'me')
    }
    this.snapWorld(m);
  }

  // one player's entry in a snapshot (ours only carries our Freeze Tag state)
  snapPlayer(e, t, sent) {
    const p = this.players.get(e.i);
    if (e.i === this.myId) { this.frozen = e.fz || 0; return; }
    if (!p) return;
    if (sent) { sent.add(e.i); p.netCulled = false; }
    // stamped with when the player sampled it (the server sends its age),
    // so uneven arrival doesn't turn into uneven motion
    e.t = t - (e.ag | 0);
    const last = p.snaps[p.snaps.length - 1];
    if (last) {
      // a teleport (same life, new teleport count): Q3's teleout where they
      // stood, telein where they come out
      if (last.n === e.n && last.tp !== e.tp && !e.d) {
        this.audio.play('teleport', [...last.o]);
        this.audio.play('teleport', [...e.o]);
      }
      // a new spawn count or teleport: drop old samples
      if (last.n !== e.n || last.tp !== e.tp) p.snaps = [];
      else if (e.t <= last.t) {
        // no new movement since the last snapshot; keep flags fresh only
        last.d = e.d; last.w = e.w; last.lg = e.lg; last.pw = e.pw; last.bo = e.bo; last.fz = e.fz;
        return;
      }
    }
    p.snaps.push(e);
    this.noteLag(p, this.net.serverTime() - e.t);
    if (p.snaps.length > 30) p.snaps.shift();
  }

  // how old samples are when they reach us: rises fast, decays slowly
  noteLag(p, lag) {
    if (p.lagEst == null) p.lagEst = lag;
    else p.lagEst += (lag - p.lagEst) * (lag > p.lagEst ? 0.4 : 0.03); // (a spike fades in ~1 s)
  }

  // flags, team scores, items, the scoreboard and events
  snapWorld(m) {
    if (m.fl) this.flagState = m.fl;
    if (m.ts) this.teamScore = m.ts;
    if (m.it) { this.itemsStr = m.it; this.worldView.setItems(m.it); }
    if (m.sc) this.awards = applyScores(this.players, m.sc);
    if (m.ev && m.ev.length) this.onEvents(m.ev, m.t);
  }

  reconcileMe(me) {
    const now = performance.now();
    const pu = me.pu || {};
    for (const k of Object.keys(POWERUPS)) {
      if (pu[k]) this.powerupEnds[k] = now + pu[k] - this.net.rtt / 2;
      else if ((this.powerupEnds[k] || 0) > now + 500 || me.d) delete this.powerupEnds[k];
    }
    this.me.hp = me.hp;
    this.me.ar = me.ar;
    this.me.ac = me.ac || 0;
    this.me.weapons = me.ws;
    // ammo: server value minus shots it has probably not seen yet
    const horizon = performance.now() - this.net.rtt - 60;
    this.shotLog = this.shotLog.filter((s) => s.t > horizon);
    for (const w of WEAPON_ORDER) {
      const unacked = this.shotLog.filter((s) => s.w === w).length;
      this.me.ammo[w] = Math.max(0, me.am[w] - unacked);
    }
    if (me.ws.length && !me.ws.includes(this.pendingWeapon)) this.pendingWeapon = me.ws[0]; // (a spectator has none)
  }

  onSpawn(m) {
    const p = this.players.get(m.id);
    if (p) { p.dead = false; p.gibbed = false; p.snaps = []; p.frozenAt = null; }
    this.effects.bleed.clear(m.id); // respawned: no wounds
    if (m.id === this.myId) {
      this.frozen = 0;
      const ps = this.ps;
      ps.origin[0] = m.o[0]; ps.origin[1] = m.o[1]; ps.origin[2] = m.o[2];
      ps.velocity[0] = ps.velocity[1] = ps.velocity[2] = 0;
      ps.pm_type = this.intermission ? PM_FREEZE : PM_NORMAL;
      ps.pm_flags = PMF_RESPAWNED;
      ps.pm_time = 0;
      ps.health = SPAWN_HEALTH;
      ps.groundEntityNum = ENTITYNUM_NONE;
      this.viewAngles = [0, m.yaw, 0];
      this.spawnCount = m.n;
      this.me.dead = false;
      this.me.hp = SPAWN_HEALTH;
      this.me.ar = 0;
      const lo = spawnLoadout(this.settingsRoom);
      this.me.ammo = lo.ammo;
      this.me.weapons = lo.weapons;
      this.shotLog = [];
      this.powerupEnds = {};
      this.weapon = this.pendingWeapon = this.lastWeapon = lo.weapon;
      this.weaponState = 'raising';
      this.weaponTime = WEAPON_RAISE_TIME;
      this.updateViewWeapon();
      this.hud.centerMsg('');
      this.padTouch.clear();
      this.audio.play('respawn', null);
    } else if (p) {
      this.audio.play('respawn', m.o);
      this.effects.impact([m.o[0], m.o[1], m.o[2]], [0, 0, 1], 0xffffff, 10);
    }
  }

  // warmup / countdown / match (ready-up)
  onPhase(m) {
    const was = this.phase;
    const wasReady = this.readyIds?.has(this.myId);
    this.phase = m.phase;
    this.readyIds = new Set(m.ready || []);
    this.countdownEnd = m.end || 0;
    const a = this.audio;
    if (m.phase === 'countdown' && was !== 'countdown') a.announce('prepare');
    else if (m.phase === 'match' && was !== 'match') { a.announce('fight'); this.hud.centerMsg('<div>FIGHT!</div>', 1500); }
    else if (m.phase === 'warmup' && was !== 'warmup' && was !== 'countdown') a.announce('warmup');
    else if (m.phase === 'warmup' && !wasReady && this.readyIds.has(this.myId)) a.announce('ready');
    this.onPhaseUI?.(); // the pause menu's ready button
  }

  // ---- game modes
  get mode() { return this.settingsRoom?.mode || 'ffa'; }
  get teamMode() { return MODES[this.mode]?.teams; }
  get roundMode() { return !!MODES[this.mode]?.rounds; }
  get arenaRounds() { return !!MODES[this.mode]?.arena; } // RA / CA: out until the next round
  get spectating() { return this.players.get(this.myId)?.team === 'spectator'; }
  // joined to watch (spectate only): stays a spectator until it asks to play
  get watching() { return !!this.players.get(this.myId)?.watch; }

  // ---- spectating: free fly, or ride a player's view
  placeSpectator() {
    const sp = this.map.spawns?.[0];
    if (!sp) return;
    const ps = this.ps;
    ps.origin[0] = sp.origin[0]; ps.origin[1] = sp.origin[1]; ps.origin[2] = sp.origin[2] + 48;
    ps.pm_type = PM_SPECTATOR;
    this.viewAngles = [10, sp.yaw || 0, 0];
  }

  followable() {
    return [...this.players.values()].filter((p) => p.id !== this.myId && p.team !== 'spectator').sort((a, b) => a.id - b.id);
  }

  cycleFollow(dir) {
    const list = this.followable();
    if (!list.length) { this.followId = null; return; }
    const i = list.findIndex((p) => p.id === this.followId);
    const next = i < 0 ? (dir > 0 ? 0 : list.length - 1) : (i + dir + list.length) % list.length;
    this.followId = list[next].id;
  }

  // back to free fly, from where the followed player's eyes were
  stopFollow() {
    const fv = this.followView();
    this.followId = null;
    if (!fv) return;
    const ps = this.ps;
    ps.origin[0] = fv.eye[0]; ps.origin[1] = fv.eye[1]; ps.origin[2] = fv.eye[2] - ps.viewheight;
    this.viewAngles = [fv.angles[0], fv.angles[1], 0];
  }

  // the followed player's eye and view angles, as last rendered (null: free fly)
  followView() {
    if (this.followId == null || !this.spectating) return null;
    const p = this.players.get(this.followId);
    if (!p || p.team === 'spectator' || !p.render) return null;
    const r = p.render;
    return { eye: [r.o[0], r.o[1], r.o[2] + (r.d ? 0 : (r.fl & 1) ? 12 : 26)], angles: [r.a[0], r.a[1], 0], p };
  }

  // the bottom banner while spectating, and the HUD without vitals / gun
  updateWatchUI() {
    const spec = this.spectating && !this.intermission;
    const fv = spec ? this.followView() : null;
    const key = !spec ? '' : `${this.watching ? 'W' : 'S'}|${fv ? fv.p.name : ''}`;
    if (key === this.watchKey) return;
    this.watchKey = key;
    const hudEl = document.getElementById('hud'), bar = document.getElementById('watch-bar');
    hudEl?.classList.toggle('spectating', this.spectating);
    if (!bar) return;
    bar.classList.toggle('hidden', !spec);
    if (!spec) return;
    const title = this.watching ? 'WATCHING' : 'SPECTATING';
    const who = fv ? ` · <b>${escapeHtml(fv.p.name)}</b>` : ' · free fly';
    const keys = fv ? '<kbd>Fire</kbd> next player · <kbd>Jump</kbd> free fly' : '<kbd>Fire</kbd> follow a player · <kbd>WASD</kbd> fly';
    bar.innerHTML = `<div class="wb-title">${title}${who}</div><div class="wb-keys">${keys} · <kbd>Esc</kbd> ${this.watching ? 'join / leave' : 'menu'}</div>`;
  }

  pickTeam(team) {
    if (!this.teamMode || this.players.get(this.myId)?.team === team) return;
    this.net.send({ type: 'team', team });
  }

  onTeams(m) {
    const wasSpec = this.spectating;
    for (const [id, team] of m.teams) { const p = this.players.get(id); if (p) p.team = team; }
    if (m.watchers) { const w = new Set(m.watchers); for (const p of this.players.values()) p.watch = w.has(p.id); }
    this.queue = m.queue || [];
    if (!this.spectating) this.followId = null;
    else if (this.followId != null && this.players.get(this.followId)?.team === 'spectator') this.stopFollow();
    if (this.spectating && !wasSpec) {
      // into the queue: fly around and watch
      this.me.dead = true;
      this.ps.pm_type = PM_SPECTATOR;
      this.setLG(false);
    }
    if (this.spectating) this.showSpectate();
    else if (wasSpec) this.hud.centerMsg('');
  }

  showSpectate() {
    if (this.watching) { this.hud.centerMsg(''); return; } // (the watch bar says it)
    const pos = this.queue.indexOf(this.myId) + 1;
    this.hud.centerMsg(`<div>Spectating</div><div class="sub">${pos ? `You're #${pos} in line: you play when the next ${this.roundMode ? 'round' : 'match'} starts` : 'Waiting for your turn'}</div>`, 0);
  }

  // CTF: takes, drops, returns and captures (Q3's Team_* messages)
  onCtf(ev) {
    const who = this.players.get(ev.id)?.name || '';
    const mine = this.players.get(this.myId)?.team;
    const ours = ev.flag === mine;
    const taker = this.players.get(ev.id);
    this.ctfMessage(ev, who, ours);
    if (ev.e === 'take' && !ours && mine && taker?.team === mine) this.audio.announce('enemy_flag');
    if (ev.e === 'return' && ours) this.audio.announce('flag_returned');
    if (ev.e === 'capture') this.ctfCapture(ev, taker);
    else if (ev.e !== 'take' || !ours) {
      this.audio.play(ev.e === 'take' ? 'powerup_warn' : 'pickup', null, { kind: 'item' });
    }
    if (ev.score) this.teamScore = ev.score;
  }

  // the centre message (and alarm, when it's our flag that was taken)
  ctfMessage(ev, who, ours) {
    if (ev.e === 'take' && ours) {
      // our flag is gone: alarm, voice, a red warning
      this.hud.centerMsg(`<div class="ctf-msg ctf-alarm">YOUR FLAG HAS BEEN TAKEN!</div><div class="sub">${escapeHtml(who)} has it: stop them</div>`, 2600);
      this.audio.play('flag_alarm', null);
      this.audio.announce('flag_taken');
      return;
    }
    const flag = ev.flag === 'red' ? '<span class="t-red">RED</span>' : '<span class="t-blue">BLUE</span>';
    const name = escapeHtml(who);
    let msg;
    switch (ev.e) {
      case 'take': msg = `${name} has the ${flag} flag!`; break;
      case 'drop': msg = `${name} dropped the ${flag} flag`; break;
      case 'return': msg = ev.id != null ? `${name} returned the ${flag} flag` : `The ${flag} flag returned`; break;
      case 'capture': msg = `${name} captured the ${flag} flag!`; break;
    }
    if (msg) this.hud.centerMsg(`<div class="ctf-msg">${msg}</div>`, ev.e === 'capture' ? 3000 : 2000);
  }

  // a capture: the team's voice, and confetti where it was brought home and
  // over everyone's screen
  ctfCapture(ev, taker) {
    this.audio.announce(ev.team === 'red' ? 'red_scores' : 'blue_scores');
    this.audio.play('capture', null);
    const teamCol = ev.team === 'red' ? 0xff3b30 : 0x2f7bff;
    const colors = [teamCol, 0xffd23a, 0xffffff, 0x4aff9a, 0xff4ad8, teamCol];
    const base = this.flagState?.find((f) => f.t === ev.team)?.b;
    const at = ev.id === this.myId ? this.ps.origin : taker?.render?.o || base;
    if (at) this.effects.confetti([at[0], at[1], at[2] + 20], colors);
    if (base && at !== base) this.effects.confetti([base[0], base[1], base[2]], colors);
    this.hud.confetti(colors.map(cssHex));
  }

  // Rocket Arena rounds
  onRound(ev) {
    this.round = { n: ev.n, state: ev.e };
    switch (ev.e) {
      case 'start':
        this.audio.announce('prepare');
        if (!this.spectating) this.hud.centerMsg(`<div>Round ${ev.n}</div><div class="sub">Get ready…</div>`, 2600);
        break;
      case 'fight':
        this.audio.announce('fight');
        if (!this.spectating) this.hud.centerMsg('<div>FIGHT!</div>', 1200);
        break;
      case 'end': this.roundEnd(ev); break;
    }
  }

  // who won the round, the score, and confetti for the winners
  roundEnd(ev) {
    const w = this.players.get(ev.winner);
    if (ev.ts) this.teamScore = ev.ts;
    const title = ev.team ? `<span class="t-${ev.team}">${ev.team.toUpperCase()}</span> wins round ${ev.n}`
      : w ? `${escapeHtml(w.name)} wins round ${ev.n}` : `Round ${ev.n}: a draw`;
    this.hud.centerMsg(`<div>${title}</div>${ev.ts ? `<div class="sub">${ev.ts.red} : ${ev.ts.blue}</div>` : ''}`, 2600);
    this.audio.announce('round_over');
    if (ev.team) {
      const col = ev.team === 'red' ? 0xff3b30 : 0x2f7bff;
      if (this.players.get(this.myId)?.team === ev.team) this.hud.confetti([col, 0xffd23a, 0xffffff].map(cssHex));
    }
    if (w) this.roundWinnerConfetti(ev, w);
  }

  roundWinnerConfetti(ev, w) {
    const col = w.appearance?.fur ?? 0xffc83a;
    const colors = [col, 0xffd23a, 0xffffff, 0x4aff9a, 0xff4ad8];
    const at = ev.winner === this.myId ? this.ps.origin : w.render?.o;
    if (at) this.effects.confetti([at[0], at[1], at[2] + 20], colors);
    if (ev.winner === this.myId) this.hud.confetti(colors.map(cssHex));
  }

  // a timeout starts or ends (the server shifts its clocks on resume)
  onPause(m) {
    if (m.on) {
      this.timeout = { until: m.until, by: m.by, at: this.net.serverTime() };
      this.setLG(false);
      this.audio.announce('prepare');
      return;
    }
    this.timeout = null;
    if (m.matchStart) this.matchStart = m.matchStart;
    if (m.itemTimers) {
      this.itemTimers = m.itemTimers; this.worldView.setTimers(m.itemTimers);
      for (const [i, t] of this.myItems) if (Array.isArray(m.itemTimers[i])) t.rt = m.itemTimers[i][0]; // (shifted by the timeout)
    }
    // missiles in flight were dropped by the server
    for (const id of this.serverMissiles.keys()) { this.effects.removeRocket('s' + id); this.audio.missileStop('s' + id); }
    this.serverMissiles.clear();
    for (const r of this.localMissiles.values()) { this.effects.removeRocket('l' + r.cid); this.audio.missileStop('l' + r.cid); }
    this.localMissiles.clear();
    this.audio.announce('fight');
    this.hud.centerMsg('<div>FIGHT!</div>', 1200);
  }

  // Q3's lead announcer: "You have taken the lead" (free for all, 1on1) or
  // "Red leads" / "Teams are tied" (team modes), during the match only
  checkLead() {
    if (this.phase !== 'match' || this.intermission || this.spectating) { this.leadState = null; return; }
    let state;
    if (this.teamMode) state = this.teamLead();
    else if (this.mode === 'ffa' || this.mode === 'tourney') state = this.fragLead();
    if (!state) return;
    const prev = this.leadState;
    this.leadState = state;
    if (prev == null || prev === state) return;
    const now = performance.now();
    if (now - (this.leadSaid || 0) < 2500) return;
    const line = this.leadLine(state, prev);
    if (line) { this.audio.announce(line); this.leadSaid = now; }
  }

  // red_leads / blue_leads / teams_tied (undefined: nobody has scored)
  teamLead() {
    const ts = this.teamScore;
    if (!ts || (!ts.red && !ts.blue)) return undefined;
    return ts.red > ts.blue ? 'red_leads' : ts.blue > ts.red ? 'blue_leads' : 'teams_tied';
  }

  // lead / tied / behind on frags (undefined: nobody to compare with)
  fragLead() {
    const me = this.players.get(this.myId);
    if (!me) return undefined;
    const others = [...this.players.values()].filter((p) => p !== me && p.team !== 'spectator');
    if (!others.length) return undefined;
    const best = Math.max(...others.map((p) => p.frags));
    return me.frags > best ? 'lead' : me.frags === best && me.frags > 0 ? 'tied' : 'behind';
  }

  // what the announcer says on a change of lead state
  leadLine(state, prev) {
    if (this.teamMode) return state;
    if (state === 'lead') return 'took_lead';
    if (state === 'tied') return 'tied_lead';
    return prev !== 'behind' ? 'lost_lead' : null;
  }

  // A tie at the time limit plays on until the next score: the clock says
  // SUDDEN DEATH (hudClock), a center message, and the announcer says the
  // tie ("Teams are tied"; "You are tied for the lead" to a tied player)
  onSuddenDeath() {
    if (this.suddenDeath) return;
    this.suddenDeath = true;
    this.hud.centerMsg('<div>SUDDEN DEATH</div><div class="sub">next score wins</div>', 2500);
    const line = this.teamMode ? 'teams_tied' : this.fragLead() === 'tied' ? 'tied_lead' : null;
    if (line) { this.audio.announce(line); this.leadSaid = performance.now(); }
  }

  startVictory(ev) {
    this.endVictory();
    const playing = [...this.players.values()].filter((p) => p.team !== 'spectator' && p.appearance);
    let winners, losers;
    if (ev.winnerTeam) {
      winners = playing.filter((p) => p.team === ev.winnerTeam);
      losers = playing.filter((p) => p.team !== ev.winnerTeam);
    } else {
      winners = playing.filter((p) => p.id === ev.winner);
      losers = playing.filter((p) => p.id !== ev.winner);
    }
    if (!winners.length) return;
    // the top scorer holds the trophy
    winners.sort((a, b) => b.frags - a.frags);
    const color = ev.winnerTeam === 'red' ? 0xff3b30 : ev.winnerTeam === 'blue' ? 0x2f7bff : winners[0].appearance.fur ?? 0xffc83a;
    const colors = [color, 0xffd23a, 0xffffff, 0x4aff9a, 0xff4ad8];
    try {
      // (everyone in a row at the end, the best accuracy with each weapon over them)
      const lineup = this.awards?.size ? playing.map((p) => ({ appearance: p.appearance, name: p.name, awards: this.awards.get(p.id) || [] })) : null;
      this.victory = new VictoryStage({ winners, losers, color, colors, team: !!ev.winnerTeam, audio: this.audio, lineup });
    } catch (e) {
      console.warn('victory stage', e);
      this.victory = null;
    }
    const mine = this.players.get(this.myId);
    const iWon = winners.includes(mine);
    if (ev.winnerTeam) this.audio.announce(ev.winnerTeam === 'red' ? 'red_wins' : 'blue_wins');
    else this.audio.announce(iWon ? 'victory' : 'defeat');
    this.audio.play('capture', null);
    this.hud.confetti(colors.map(cssHex));
  }

  // A black veil over the game's picture (under the HUD), faded to `to`
  // (0 clear, 1 black) over ms with an ease in and out, then done()
  sceneFade(to, ms, done) {
    let el = this.fadeEl;
    if (!el) {
      el = this.fadeEl = document.createElement('div');
      el.className = 'scene-fade';
      this.renderer.domElement.after(el);
    }
    clearTimeout(this.fadeT);
    el.style.transition = `opacity ${ms}ms cubic-bezier(.45, 0, .55, 1)`;
    void el.offsetWidth;
    el.style.opacity = String(to);
    this.fadeT = setTimeout(() => { this.fadeT = 0; done?.(); }, ms);
  }

  endVictory() {
    if (this.fadeEl && !this.intermission) { clearTimeout(this.fadeT); this.fadeEl.style.transition = 'none'; this.fadeEl.style.opacity = '0'; }
    if (!this.victory) return;
    this.victory.dispose();
    this.victory = null;
  }

  onRestart(m) {
    this.intermission = null;
    this.suddenDeath = false;
    this.endVictory();
    this.corpses.clear();
    this.settingsRoom = m.settings;
    if (m.teams) this.onTeams(m);
    this.flagState = m.flags || null;
    this.teamScore = m.ts || null;
    this.matchStart = m.matchStart;
    this.itemsStr = m.items;
    this.itemTimers = m.itemTimers || [];
    this.myItems = new Map();
    this.moverRows = new Map((m.movers || []).map((r) => [r[0], r]));
    if (m.settings.map === this.map.id) this.movers?.load(m.movers);
    if (m.settings.map !== this.map.id) {
      this.hud.centerMsg('<div>Loading map…</div>', 0);
      // the map, then its shaders compiled in parallel (warmup.js, as before a
      // match): drawn cold, the first frame compiled them one by one, a
      // freeze of many seconds on some drivers
      const load = this.mapLoading = loadClientMap(m.settings.map).then(async (map) => {
        if (this.mapLoading !== load) return map;
        const full = m.mapItems ? { ...map, items: m.mapItems } : map;
        await bake.ready(full, (f, what) => {
          if (this.mapLoading === load) this.hud.centerMsg(`<div>Loading map…</div><div class="sub">Preparing ${what} ${Math.round(f * 100)}%</div>`, 0);
        }).catch(() => {});
        return map;
      });
      load.then((map) => {
        if (this.mapLoading !== load) return; // (another map change overtook this one)
        this.setMap(m.mapItems ? { ...map, items: m.mapItems } : map);
        this.mapLoading = null;
        this.hud.centerMsg('<div>FIGHT!</div>', 1500);
      }).catch((e) => {
        if (this.mapLoading !== load) return;
        this.mapLoading = null;
        this.hud.centerMsg(`<div>Map failed to load</div><div class="sub">${e.message}</div>`, 0);
      });
    } else { this.mapLoading = null; this.worldView.setItems(m.items); this.worldView.setTimers(this.itemTimers); this.worldView.clearDrops(); this.effects.clear(); this.serverMissiles.clear(); this.localMissiles.clear(); }
    this.hud.setEnabledWeapons(m.settings.weapons);
    for (const p of this.players.values()) { p.frags = 0; p.deaths = 0; }
    this.hud.showScores(false);
    this.hud.centerMsg('<div>FIGHT!</div>', 1500);
  }

  // the server's events, each to its handler
  onEvents(evs, t) {
    this.noteEvents(evs);
    for (const ev of evs) {
      switch (ev.type) {
        case 'missile': this.onMissile(ev); break;
        case 'bounce': this.onBounce(ev); break;
        case 'explode': this.onExplode(ev, t); break;
        case 'powerup': this.onPowerup(ev); break;
        case 'powerup_end': this.onPowerupEnd(ev); break;
        case 'regen': this.onRegen(ev); break;
        case 'suitblock': this.onSuitBlock(ev); break;
        case 'gauntlet': this.onGauntlet(ev); break;
        case 'mg': this.onMg(ev); break;
        case 'rail': this.onRail(ev); break;
        case 'shot': this.onShot(ev); break;
        case 'pain': this.onPain(ev); break;
        case 'kill': this.onKill(ev); break;
        case 'bfgzap': this.onBfgZap(ev); break;
        case 'medal': this.onMedal(ev); break;
        case 'pickup': this.onPickup(ev); break;
        case 'drop': this.worldView.addDrop(ev); break;
        case 'mover': this.onMover(ev); break;
        case 'gib': this.onCorpseGib(ev); break;
        case 'undrop': this.worldView.removeDrop(ev.d); break;
        case 'item_respawn': this.onItemRespawn(ev); break;
        case 'item_timer': this.onItemTimer(ev); break;
        case 'thaw': this.onThaw(ev); break;
        case 'intermission': this.onIntermission(ev); break;
        case 'ctf': this.onCtf(ev); break;
        case 'round': this.onRound(ev); break;
        case 'suddendeath': this.onSuddenDeath(); break;
      }
    }
  }

  // (the last few, for a hitch report: watchHitch)
  noteEvents(evs) {
    const r = this.recentEvents ||= [];
    for (const ev of evs) if (ev.type !== 'item_respawn' && ev.type !== 'pickup') r.push(ev.type + (ev.weapon ? ':' + ev.weapon : ''));
    if (r.length > 8) r.splice(0, r.length - 8);
  }

  // someone else's rocket, grenade, plasma or BFG ball (ours are predicted locally)
  onMissile(ev) {
    if (ev.owner === this.myId) return;
    this.serverMissiles.set(ev.id, { kind: ev.kind, segs: [unpackTr(ev.tr)], owner: ev.owner, explodeAt: null });
    this.effects.addMissile('s' + ev.id, ev.kind);
    if (ev.kind === 'bfg') this.sizeBall('s' + ev.id, ev.ch ?? 1);
    const p = this.players.get(ev.owner);
    this.audio.play(FIRE_SOUND[ev.kind], p && !p.netCulled ? p.render.o : ev.tr.b);
    fireWeapon(p?.model?.weapon);
  }

  onBounce(ev) {
    if (ev.owner === this.myId) return;
    const m = this.serverMissiles.get(ev.id);
    if (m) { m.segs.push(unpackTr(ev.tr)); m.bounces = (m.bounces || []).concat(ev.tr.t); }
  }

  onExplode(ev, t) {
    if (ev.owner === this.myId) {
      // our own missile: if the prediction is still alive (e.g. the
      // server hit a player we missed), explode it where the server did
      const r = this.localMissiles.get(ev.cid);
      if (r && r.alive) {
        r.alive = false;
        this.effects.removeRocket('l' + r.cid); this.audio.missileStop('l' + r.cid);
        this.effects.explosion(ev.o, ev.kind);
        this.explodeSound(ev.o, ev.kind);
      }
      return;
    }
    const r = this.serverMissiles.get(ev.id);
    if (r) { r.explodeAt = t; r.explodePos = ev.o; }
    else this.pendingExplosions.push({ at: t, o: ev.o, kind: ev.kind });
  }

  onPowerup(ev) {
    const p = this.players.get(ev.id);
    const def = POWERUPS[ev.pw];
    if (ev.id === this.myId) {
      this.powerupEnds[ev.pw] = Math.max(performance.now(), this.powerupEnds[ev.pw] || 0) + (ev.left ?? def.duration ?? 30000); // (a dropped one: the time it had left)
      this.hud.centerMsg(`<div><span style="color:#${def.color.toString(16).padStart(6, '0')}">${def.name.toUpperCase()}!</span></div>`, 2000);
      this.audio.play('powerup', null, { kind: ev.pw });
    } else {
      this.hud.chat(null, `${p ? p.name : '?'} got the ${def.name}!`);
      this.audio.play('powerup', p ? p.render.o : null, { kind: ev.pw, far: true });
    }
  }

  onPowerupEnd(ev) {
    if (ev.id !== this.myId) return;
    delete this.powerupEnds[ev.pw];
    this.audio.play('powerup_end', null);
  }

  onRegen(ev) {
    const p = this.players.get(ev.id);
    this.effects.bleed.heal(ev.id, 15); // (wounds close sooner)
    if (ev.id === this.myId) this.audio.play('regen', null);
    else if (p && !p.netCulled) this.effects.impact([p.render.o[0], p.render.o[1], p.render.o[2] + 10], [0, 0, 1], 0xff3040, 4);
  }

  onSuitBlock(ev) {
    const p = this.players.get(ev.id);
    const o = ev.id === this.myId ? [...this.ps.origin] : p?.render.o;
    if (o) this.effects.glow.spawn({ pos: [o[0], o[1], o[2] + 8], life: 0.25, size: 22, endSize: 4, color: 0xffc830 });
  }

  onGauntlet(ev) {
    if (ev.id === this.myId) return;
    const p = this.players.get(ev.id);
    if (p && ev.hit != null) this.audio.play('gauntlet_hit', p.render.o); // (their engine: audio.saw)
  }

  onMg(ev) {
    if (ev.id === this.myId) return;
    const { f, rt, up, start } = this.remoteShot(ev, 0xffe070);
    const tr = this.world.trace(ev.o, machinegunEnd(ev.o, f, rt, up, ev.seed), undefined, undefined, null, -1, MASK_SHOT);
    if (Math.random() < 0.5) this.effects.tracer(start, tr.endpos);
    if (tr.fraction < 1) this.effects.impact(tr.endpos, tr.normal, 0xcfc4b0, 2);
    this.audio.play('mg', start);
  }

  onRail(ev) {
    if (ev.id === this.myId) return;
    const p = this.players.get(ev.id);
    // the beam starts at the model's gun
    let start = ev.o;
    if (p?.model?.weapon) {
      const v = new THREE.Vector3();
      p.model.weapon.userData.muzzle.getWorldPosition(v);
      start = [v.x, v.y, v.z];
    }
    this.effects.rail(start, ev.e, railColor(p));
    fireWeapon(p?.model?.weapon);
    if (ev.hw) this.effects.impact(ev.e, ev.n, 0xffffff, 6);
    this.audio.play('rail', start);
  }

  onShot(ev) {
    if (ev.id === this.myId) return;
    const { f, rt, up, start } = this.remoteShot(ev, 0xffc060);
    for (const end of shotgunPattern(ev.o, f, rt, up, ev.seed)) {
      const tr = this.world.trace(ev.o, end, undefined, undefined, null, -1, MASK_SHOT);
      this.effects.tracer(start, tr.endpos);
      if (tr.fraction < 1) this.effects.impact(tr.endpos, tr.normal);
    }
    this.audio.play('shotgun', start);
  }

  onPain(ev) {
    const p = this.players.get(ev.id);
    // where the shot came from, for the blood spray's direction (render/blood.js)
    const src = ev.from == null || ev.from === ev.id ? null : ev.from === this.myId ? this.ps.origin : this.players.get(ev.from)?.render?.o;
    if (ev.id === this.myId) this.painMe(ev, src);
    else if (p) this.painOther(p, ev, src);
  }

  // we were hurt
  painMe(ev, src) {
    if (!this.me.dead) this.effects.bleed.hit({ id: ev.id, self: true, dmg: ev.dmg, from: src, origin: () => this.ps.origin });
    // no view kick: a red marker shows which way the hit came from
    const from = ev.from != null && ev.from !== this.myId ? this.players.get(ev.from) : null;
    if (from) this.lastAttacker = ev.from;
    if (from?.render) {
      const o = this.ps.origin, a = from.render.o;
      const yawTo = Math.atan2(a[1] - o[1], a[0] - o[0]) * 180 / Math.PI;
      this.hud.hitFrom(yawTo - this.viewAngles[1], ev.dmg);
    } else {
      this.hud.damage(ev.dmg); // falling, lava, own rockets: a faint flash
    }
    if (!this.voice(this.myId, ev.dmg >= 30 ? 'pain2' : 'pain', null)) this.audio.play('pain', null, { pitch: 1 });
    this.me.hp = ev.hp;
  }

  // someone else was hurt
  painOther(p, ev, src) {
    const o = p.render.o;
    p.model?.hurt(ev.dmg);
    // our hit: a damage number floating off them
    if (ev.from === this.myId) {
      const v = new THREE.Vector3(o[0], o[1], o[2] + 42).project(this.camera);
      if (v.z < 1 && Math.abs(v.x) < 1.1 && Math.abs(v.y) < 1.1) this.hud.damageNumber(p.id, (v.x * 0.5 + 0.5) * 100, (-v.y * 0.5 + 0.5) * 100, ev.dmg);
    }
    // where the shot met them (server's hit point, relative to their origin)
    const at = Array.isArray(ev.at) ? [o[0] + ev.at[0], o[1] + ev.at[1], o[2] + ev.at[2]] : [o[0], o[1], o[2] + 10];
    this.effects.blood(at, p.model ? p.model.colors : [0xffffff], Math.min(12, 3 + ev.dmg / 8));
    if (!p.dead) this.effects.bleed.hit({ id: p.id, dmg: ev.dmg, pos: Array.isArray(ev.at) ? at : null, from: src, origin: () => p.render.o, model: p.model, colors: p.model?.colors });
    if (!p.lastPain || performance.now() - p.lastPain > 250) {
      if (!this.voice(p.id, ev.dmg >= 30 ? 'pain2' : 'pain', o)) this.audio.play('pain', o, { pitch: 0.8 + (p.id % 5) * 0.1 });
      p.lastPain = performance.now();
    }
  }

  onMedal(ev) {
    const p = this.players.get(ev.id);
    if (!p) return;
    // counted here too, so the scoreboard is right before the next score update
    p.medals = { ...(p.medals || {}), [ev.medal]: ((p.medals || {})[ev.medal] || 0) + 1 };
    p.style = (p.style || 0) + (MEDALS[ev.medal]?.points || 0);
    const mine = ev.id === this.myId;
    this.hud.medalFeed(mine ? 'You' : p.name, ev.medal, mine);
    if (mine) { this.hud.medalPop(ev.medal, p.medals[ev.medal]); this.audio.play('frag', null); this.statLog.badges[ev.medal] = (this.statLog.badges[ev.medal] || 0) + 1; this.onStat?.('badge', { badge: ev.medal }); }
  }

  // a door / plat / button team changed state at server time t0
  onMover(ev) {
    this.moverRows.set(ev.i, [ev.i, ev.st, ev.t0]);
    this.movers?.apply(ev.i, ev.st, ev.t0);
  }

  onItemRespawn(ev) {
    this.myItems.delete(ev.i);
    const s = this.itemsStr.split('');
    s[ev.i] = '1';
    this.itemsStr = s.join('');
    this.worldView.setTimer(ev.i, 0);
    this.worldView.setItems(this.itemsStr);
    // a powerup is back: everyone hears it (Q3's global poweruprespawn)
    if (ITEMS[this.map.items[ev.i]?.type]?.kind === 'powerup') this.audio.play('powerup_spawn', null);
  }

  // ProMode mega: its holder's bonus ran out, the 20 s start now
  onItemTimer(ev) {
    this.worldView.setTimer(ev.i, ev.rt, ev.dur);
    const mine = this.myItems.get(ev.i);
    if (mine) mine.rt = ev.rt;
  }

  onThaw(ev) {
    const p = this.players.get(ev.id);
    const o = ev.id === this.myId ? [...this.ps.origin] : p?.render?.o;
    if (o) this.effects.confetti([o[0], o[1], o[2] + 10], [0xbfe8ff, 0xffffff, 0x7fd0ff]);
    this.audio.play('respawn', ev.id === this.myId ? null : o);
    if (ev.by === this.myId) this.hud.centerMsg(`<div>You thawed <b>${escapeHtml(p?.name ?? '?')}</b></div>`, 1600);
  }

  // a BFG ball's size follows its charge
  sizeBall(key, charge) {
    const r = this.effects.rockets.get(key);
    if (r) r.mesh.scale.setScalar(1.2 + charge * 1.1);
  }

  // the ball's lightning to everyone it zaps: short-lived bolts, drawn from
  // the ball to each target every frame while they last (renderZaps)
  onBfgZap(ev) {
    const key = ev.owner === this.myId ? 'l' + ev.cid : 's' + ev.id;
    this.zaps = this.zaps || [];
    this.zapSlot = this.zapSlot || 0;
    for (const id of ev.to) {
      const slot = 'bfgz' + (this.zapSlot++ % 12);
      for (const z of this.zaps) if (z.slot === slot) z.until = 0;
      this.zaps.push({ slot, key, id, until: performance.now() + 140 });
      const p = id === this.myId ? this.ps.origin : this.players.get(id)?.render?.o;
      if (p) this.audio.play('bfg_zap', id === this.myId ? null : [p[0], p[1], p[2]]);
    }
  }

  renderZaps(camPos) {
    if (!this.zaps?.length) return;
    const now = performance.now();
    for (const z of this.zaps) {
      const ball = this.effects.rockets.get(z.key)?.mesh.position;
      const p = z.id === this.myId ? this.ps.origin : this.players.get(z.id)?.render?.o;
      if (now > z.until || !ball || !p) { this.effects.hideBeam(z.slot); z.until = 0; continue; }
      this.effects.beam(z.slot, [ball.x, ball.y, ball.z], [p[0], p[1], p[2] + 8], camPos);
    }
    this.zaps = this.zaps.filter((z) => z.until);
  }

  // the local player's own frags and deaths, for analytics (not while watching)
  logStat(ev) {
    if (this.spectating) return;
    const L = this.statLog, weapon = String(ev.mod ?? 'unknown');
    if (ev.killer === this.myId && ev.victim !== this.myId) {
      L.kills++;
      L.byWeapon[weapon] = (L.byWeapon[weapon] || 0) + 1;
      this.onStat?.('kill', { weapon });
    } else if (ev.victim === this.myId) {
      L.deaths++;
      this.onStat?.('death', { by: ev.killer === this.myId || ev.killer == null ? 'self' : weapon });
    }
  }

  onKill(ev) {
    const victim = this.players.get(ev.victim);
    const killer = ev.killer != null ? this.players.get(ev.killer) : null;
    if (victim) {
      victim.dead = true;
      victim.deadTime = 0;
      victim.deaths++;
    }
    if (killer && killer !== victim) killer.frags++;
    else if (victim) victim.frags--;
    this.logStat(ev);
    const meInvolved = ev.victim === this.myId || ev.killer === this.myId;
    this.hud.kill(killer?.name, victim?.name ?? '?', ev.mod, meInvolved, !killer || ev.killer === ev.victim);

    this.deathFx(ev, victim);
    this.effects.bleed.died(ev.victim, null);

    if (ev.victim === this.myId) this.diedMyself(ev, killer, victim);
    else if (ev.killer === this.myId) this.fraggedOne(ev, victim);
  }

  // the body: gibbed, frozen solid, or dying where it stands
  deathFx(ev, victim) {
    const pos = ev.victim === this.myId ? [...this.ps.origin] : victim && !victim.netCulled ? victim.render.o : ev.o;
    const colors = victim?.model ? victim.model.colors : [victim?.appearance?.fur ?? 0xffffff];
    const heard = ev.victim === this.myId ? null : pos; // (our own death: in our head)
    if (ev.gib) this.gibBody(victim, pos, colors);
    else if (ev.fz) this.freezeBody(ev, victim, pos, heard);
    else this.dyingBody(ev, colors, heard);
  }

  gibBody(victim, pos, colors) {
    this.effects.gib(pos, colors);
    if (victim?.model && victim.model.root.visible) {
      this.effects.limbGibs(victim.model.detachParts(), victim.render.v, pos);
    }
    this.audio.play('gib', pos);
    if (victim) victim.gibbed = true;
  }

  // Freeze Tag: they turn to ice where they stand (no ragdoll, no body)
  freezeBody(ev, victim, pos, heard) {
    if (!this.voice(ev.victim, 'death', heard)) this.audio.play('death', heard);
    this.effects.impact([pos[0], pos[1], pos[2] + 10], [0, 0, 1], 0xbfe8ff, 14);
    if (victim) victim.frozenAt = performance.now();
  }

  // the body plays its death (render/models.js updateDeath) and lies there
  // until they respawn: no ragdoll to copy the rig into or simulate. The
  // corpse stays shootable until it's gone (and can be gibbed)
  dyingBody(ev, colors, heard) {
    if (!this.voice(ev.victim, 'death', heard)) this.audio.play('death', heard, { pitch: 0.8 + (ev.victim % 5) * 0.1 });
    for (const [id, c] of this.corpses) if (performance.now() - c.t > 12000) this.corpses.delete(id);
    if (ev.c) this.corpses.set(ev.c, { o: ev.co || ev.o, t: performance.now(), id: ev.victim, colors });
  }

  // we died: down, and what next
  diedMyself(ev, killer, victim) {
    this.deathPos = [...this.ps.origin];
    this.me.dead = true;
    this.me.deathTime = performance.now();
    this.ps.pm_type = PM_DEAD;
    this.ps.health = 0;
    this.setLG(false);
    const by = killer && killer !== victim ? `${ev.mod === 'telefrag' ? 'Telefragged' : 'Fragged'} by <b>${escapeHtml(killer.name)}</b>${withWeapon(ev.mod)}` : 'You died';
    const next = ev.fz ? 'Frozen! A teammate thaws you by standing next to you for 3 seconds'
      : this.arenaRounds && this.phase === 'match' ? 'Out for this round: wait for the next one' : 'Click to respawn';
    this.frozen = ev.fz ? 1 : 0;
    this.hud.centerMsg(`<div>${by}</div><div class="sub">${next}</div>`, 0);
  }

  // we fragged someone
  fraggedOne(ev, victim) {
    this.audio.play('frag');
    this.hud.hitMarker(true); // the kill marker
    const place = this.placeString();
    this.hud.centerMsg(`<div>You ${ev.mod === 'telefrag' ? 'telefragged' : 'fragged'} <b>${escapeHtml(victim?.name ?? '?')}</b>${withWeapon(ev.mod)}</div><div class="sub">${place}</div>`, 2200);
  }

  placeString() {
    const list = [...this.players.values()].sort((a, b) => b.frags - a.frags);
    const me = this.players.get(this.myId);
    const idx = list.indexOf(me);
    const tied = list.filter((p) => p.frags === me.frags).length > 1;
    const ord = (n) => n + (['th', 'st', 'nd', 'rd'][(n % 100 - 20) % 10] || ['th', 'st', 'nd', 'rd'][n % 100] || 'th');
    return `${tied ? 'Tied for ' : ''}${ord(idx + 1)} place with ${me.frags}`;
  }

  onPickup(ev) {
    if (ITEMS[ev.item]?.kind === 'health') this.effects.bleed.heal(ev.id, ITEMS[ev.item].amount); // (wounds close sooner)
    if (ev.d != null) {
      // a dropped weapon: comes with the ammo it was dropped with
      this.worldView.removeDrop(ev.d);
      if (ev.id !== this.myId) { this.otherPickupSound(ev, this.players.get(ev.id)?.render?.o); return; }
      this.pickupFeedback(ev);
      return;
    }
    const s = this.itemsStr.split('');
    s[ev.i] = '0';
    this.itemsStr = s.join('');
    if (ev.rt) this.worldView.setTimer(ev.i, ev.rt, ev.dur);
    this.worldView.setItems(this.itemsStr);
    // (rt -2: a ProMode mega waits on its holder; any other never comes back)
    if (ev.id === this.myId && isTimedItem(ev.item) && (ev.rt > 0 || ev.item === 'health_mega')) this.myItems.set(ev.i, { item: ev.item, rt: ev.rt });
    if (ev.id !== this.myId) { this.otherPickupSound(ev, this.map.items?.[ev.i]?.origin); return; }
    this.pickupFeedback(ev);
  }

  // Someone else's pickup is heard where it happened, if you're close
  // enough (like Q3's item sounds): you can tell they just took the red
  // armor round the corner. Powerups announce themselves separately.
  otherPickupSound(ev, pos) {
    const def = ITEMS[ev.item];
    if (!def || def.kind === 'powerup' || !pos) return;
    const me = this.ps.origin;
    if (Math.hypot(pos[0] - me[0], pos[1] - me[1], pos[2] - me[2]) > PICKUP_HEAR_RANGE) return;
    this.audio.play('pickup', [pos[0], pos[1], pos[2]], pickupSound(def));
  }

  pickupFeedback(ev) {
    const def = ITEMS[ev.item];
    this.hud.pickup(ev.item, def.name);
    this.audio.play('pickup', null, pickupSound(def));
    if (def.kind === 'weapon') {
      if (!this.me.weapons.includes(def.weapon)) {
        // (never switches to it by itself: Q3's cg_autoswitch is deliberately left out)
        this.me.weapons = [...this.me.weapons, def.weapon];
      }
    }
  }

  onIntermission(ev) {
    this.intermission = ev;
    this.intermissionAt = performance.now();
    this.setLG(false);
    const w = this.players.get(ev.winner);
    if (ev.ts) this.teamScore = ev.ts;
    this.awards = applyScores(this.players, ev.scores || []);
    // the match fades out, the stage is built behind the black, then it fades in
    this.victoryAt = performance.now() + VICTORY_FADE_OUT;
    this.sceneFade(1, VICTORY_FADE_OUT, () => {
      if (this.intermission !== ev) return; // (left or restarted meanwhile)
      this.startVictory(ev);
      this.sceneFade(0, VICTORY_FADE_IN);
    });
    const title = ev.winnerTeam
      ? `<span class="t-${ev.winnerTeam}">${ev.winnerTeam.toUpperCase()}</span> team wins! ${ev.ts ? `${ev.ts.red} : ${ev.ts.blue}` : ''}`
      : w ? escapeHtml(w.name) + ' wins the match!' : 'Match over';
    this.hud.centerMsg(`<div>${title}</div><div class="sub">Next match starting soon…</div>`, 11000);
  }

  // ------------------------------------------------------------ chat

  // team: say_team (only your side hears it, with your location in front)
  openChat(team = false) {
    const inp = document.getElementById('chat-input');
    this.chatOpen = true;
    inp.classList.remove('hidden');
    inp.classList.toggle('team', team);
    inp.placeholder = team ? 'Team chat (#L location, #H health, #A armor, #W weapon, #D attacker…)' : 'Chat, or /help for commands';
    inp.value = '';
    setTimeout(() => inp.focus(), 0);
    const done = (send) => {
      const text = inp.value.trim();
      if (send && text) {
        if (text.startsWith('/')) this.chatCommand(text.slice(1));
        else {
          const out = this.expandTokens(text);
          this.net.send({ type: 'chat', text: team && this.teamMode ? `(${this.locationName(this.ps.origin)}) ${out}` : out, team });
        }
      }
      inp.classList.add('hidden');
      inp.onkeydown = null;
      inp.blur();
      this.chatOpen = false;
    };
    inp.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') done(true);
      else if (e.key === 'Escape') done(false);
    };
    inp.onblur = () => { if (this.chatOpen) done(false); };
  }

  // console-style commands typed in chat (CPMA's callvote, timeout, ...)
  chatCommand(line) {
    const [cmd, ...args] = line.trim().split(/\s+/);
    const c = (cmd || '').toLowerCase();
    const say = (t) => this.hud.chat(null, t);
    switch (c) {
      case 'callvote': case 'cv':
        if (!args.length) { say('/callvote map <name> · mode <ffa|tdm|ctf|1v1|ra|ca|ft> · fraglimit|timelimit|capturelimit <n> · promode [on|off] · bots <n> · restart'); break; }
        this.net.send({ type: 'callvote', what: args[0], value: args.slice(1).join(' ') });
        break;
      case 'vote': case 'yes': case 'no': {
        const yes = c === 'yes' || /^(y|yes|1)$/i.test(args[0] || '');
        this.net.send({ type: 'vote', yes }); this.myVote = yes;
        break;
      }
      case 'timeout': case 'pause': this.net.send({ type: 'timeout' }); break;
      case 'timein': case 'unpause': this.net.send({ type: 'timein' }); break;
      case 'forfeit': case 'ff': this.net.send({ type: 'forfeit' }); break;
      case 'ready': if (this.phase !== 'match') this.net.send({ type: 'ready' }); break;
      case 'team': if (args[0]) this.pickTeam(args[0].toLowerCase().startsWith('r') ? 'red' : 'blue'); break;
      case 'loc': case 'where': say(`You are at ${this.locationName(this.ps.origin)}`); break;
      default:
        say('Commands: /callvote (/cv), /vote yes|no, /timeout, /timein, /forfeit, /ready, /team red|blue, /loc. Chat tokens: #L #H #A #W #D #T #C #U #I');
    }
  }

  // where something is, CPMA style: named after the nearest big item in
  // sight (RA, MH, RL, Quad...) or a flag base
  locationName(o) {
    if (!this.locSpots) {
      const NAMES = {
        armor_red: 'RA', armor_yellow: 'YA', armor_green: 'GA', health_mega: 'MH', weapon_rl: 'RL', weapon_rg: 'RG', weapon_lg: 'LG',
        weapon_pg: 'PG', weapon_gl: 'GL', weapon_sg: 'SG', weapon_bfg: 'BFG', powerup_quad: 'Quad', powerup_battlesuit: 'Suit',
        powerup_haste: 'Haste', powerup_invis: 'Invis', powerup_regen: 'Regen', powerup_flight: 'Flight',
      };
      this.locSpots = (this.map.items || []).filter((it) => NAMES[it.type]).map((it) => ({ o: it.origin, name: NAMES[it.type] }));
      for (const f of this.flagState || []) this.locSpots.push({ o: f.b, name: `${f.t} base` });
    }
    const eye = [o[0], o[1], o[2] + 20];
    let best = null, bd = Infinity, any = null, ad = Infinity;
    for (const s of this.locSpots) {
      const d = Math.hypot(s.o[0] - o[0], s.o[1] - o[1], (s.o[2] - o[2]) * 1.5);
      if (d < ad) { ad = d; any = s; }
      if (d < bd && this.world.trace(eye, s.o, undefined, undefined, null, -1, MASK_SHOT).fraction > 0.97) { bd = d; best = s; }
    }
    const s = best || any;
    return s ? (bd < 400 || !best ? s.name : `near ${s.name}`) : 'somewhere';
  }

  // #L location, #H health, #A armor, #W weapon, #D who last hit you,
  // #T who you last hit, #C where you died, #U your powerups, #I the item you're looking at
  expandTokens(text) {
    const name = (id) => this.players.get(id)?.name ?? 'nobody';
    return text.replace(/#([LHAWDTCUI])/g, (m, k) => {
      switch (k) {
        case 'L': return this.locationName(this.ps.origin);
        case 'H': return String(Math.max(0, this.me.hp));
        case 'A': return String(this.me.ar);
        case 'W': return `${WEAPONS[this.weapon]?.short ?? '?'}${WEAPONS[this.weapon]?.infinite ? '' : ':' + (this.me.ammo[this.weapon] ?? 0)}`;
        case 'D': return name(this.lastAttacker);
        case 'T': return name(this.lastTarget);
        case 'C': return this.deathPos ? this.locationName(this.deathPos) : 'nowhere';
        case 'U': return this.activePowerups().map((p) => POWERUPS[p].name).join(', ') || 'no powerups';
        case 'I': {
          const fwd = [0, 0, 0];
          AngleVectors(this.viewAngles, fwd, null, null);
          const eye = [this.ps.origin[0], this.ps.origin[1], this.ps.origin[2] + this.ps.viewheight];
          let best = null, bs = 0.9;
          (this.map.items || []).forEach((it, i) => {
            if (this.itemsStr?.[i] === '0') return;
            const d = [it.origin[0] - eye[0], it.origin[1] - eye[1], it.origin[2] - eye[2]];
            const l = Math.hypot(...d);
            const dot = (d[0] * fwd[0] + d[1] * fwd[1] + d[2] * fwd[2]) / l;
            if (dot > bs && l < 1500 && this.world.trace(eye, it.origin, undefined, undefined, null, -1, MASK_SHOT).fraction > 0.97) { bs = dot; best = it; }
          });
          return best ? ITEMS[best.type].name : 'nothing';
        }
      }
      return m;
    });
  }

  // ------------------------------------------------------------ rendering

  // A remote player's hitscan shot (machinegun, shotgun): the muzzle flashes
  // (flash: its colour) and their gun kicks; returns the aim as forward,
  // right and up vectors and where the shot leaves the gun
  remoteShot(ev, flash) {
    const f = [0, 0, 0], rt = [0, 0, 0], up = [0, 0, 0];
    AngleVectors([ev.a[0], ev.a[1], 0], f, rt, up);
    const p = this.players.get(ev.id);
    const start = p ? this.remoteMuzzle(p) : ev.o;
    this.effects.muzzleFlash(start, flash);
    fireWeapon(p?.model?.weapon);
    return { f, rt, up, start };
  }

  remoteMuzzle(p) {
    const o = p.render.o;
    const vh = p.render.fl & 1 ? 12 : 26;
    return muzzlePoint(o, vh, [p.render.a[0], p.render.a[1], 0]).muzzle;
  }

  // render delay: past the typical remote player's sample age by one
  // snapshot interval; one laggy player no longer drags everyone back
  // (shared/lagcomp.js renderDelay)
  interpTarget() {
    const lags = this._lags || (this._lags = []);
    lags.length = 0;
    for (const p of this.players.values()) if (p.id !== this.myId && p.lagEst != null && !p.netCulled) lags.push(p.lagEst);
    return renderDelay(lags, INTERP_MIN, INTERP_MAX);
  }

  // doors, plats and buttons: drawn where the last physics frame had them
  // (so a plat and the view riding it agree), with start / stop sounds
  drawMovers() {
    const mv = this.movers, wm = this.worldView.movers, t = this.moverT;
    for (const s of mv.slots) wm?.setOffset(s.d.i, s.off[0], s.off[1], s.off[2]);
    for (const g of mv.groups) {
      const moving = mv.moving(g.i, t);
      const was = this.moverSound.get(g.i) || false;
      if (moving === was) continue;
      this.moverSound.set(g.i, moving);
      const st = mv.state.get(g.i).st;
      // buttons only click going in (Q3's sound1to2); doors and plats sound both ways
      if (g.kind === 'button' && (!moving || st !== 2)) continue;
      const o = mv.offset(g.i);
      const pos = [(g.min[0] + g.max[0]) / 2 + o[0], (g.min[1] + g.max[1]) / 2 + o[1], (g.min[2] + g.max[2]) / 2 + o[2]];
      this.audio.play('mover', pos, { kind: g.kind, stop: !moving, dur: g.dur / 1000 });
    }
  }

  // shared/lagcomp.js sampleAt: the same maths the server rewinds with
  interpolate(p, rt) {
    const r = p.render;
    const b = sampleAt(p.snaps, rt, r);
    if (!b) return false;
    r.fl = b.fl; r.gr = b.gr; r.w = b.w; r.lg = b.lg; r.d = b.d;
    r.pw = b.pw; r.bo = b.bo | 0; // powerups, and health / armor over 100
    return true;
  }

  viewMuzzleWorld() {
    // no gun drawn (Settings: Show weapon off): beams, tracers and the flash
    // start a little below and right of the eye, where the muzzle would be
    if (settings.showGun === false) {
      this.camera.updateMatrixWorld();
      const v = new THREE.Vector3(6, -7, -22).applyMatrix4(this.camera.matrixWorld);
      return [v.x, v.y, v.z];
    }
    const m = this.viewWeapon?.userData.muzzle;
    if (!m) {
      const ps = this.ps;
      return [ps.origin[0], ps.origin[1], ps.origin[2] + ps.viewheight];
    }
    this.viewScene.updateMatrixWorld();
    const v = new THREE.Vector3();
    m.getWorldPosition(v); // (the gun's camera sits at the origin: this is its view space)
    // the gun is drawn with its own camera (viewCam, another field of view):
    // where the muzzle shows on screen, then that spot on the world camera's
    // ray at the same depth, so beams and tracers leave the drawn muzzle
    const depth = v.z;
    this.viewCam.updateMatrixWorld();
    v.project(this.viewCam);
    v.z = 0.5;
    v.applyMatrix4(this.camera.projectionMatrixInverse);
    v.multiplyScalar(depth / v.z);
    this.camera.updateMatrixWorld();
    v.applyMatrix4(this.camera.matrixWorld);
    return [v.x, v.y, v.z];
  }

  updateViewWeapon() {
    this.viewHolder.clear();
    // each view gun is built once per match and kept (a rebuild on every
    // switch cost a frame: geometry, material copies, uploads)
    this.viewGuns = this.viewGuns || new Map();
    const kept = this.viewGuns.get(this.weapon);
    if (kept) {
      this.viewWeapon = kept;
      this.viewHolder.add(kept);
      return;
    }
    const w = makeWeapon(this.weapon);
    this.viewGuns.set(this.weapon, w);
    // own materials, so view-only effects (invisibility) don't touch other guns
    const clones = new Map();
    w.traverse((o) => {
      if (!o.isMesh) return;
      if (!clones.has(o.material)) clones.set(o.material, o.material.clone());
      o.material = clones.get(o.material);
    });
    const u = w.userData;
    if (u.heatMats) u.heatMats = u.heatMats.map((m) => clones.get(m) || m);
    if (u.flashMat) u.flashMat = clones.get(u.flashMat) || u.flashMat;
    // paws holding the gun (lit with it: the warm-up compiled that)
    const me = this.players.get(this.myId);
    const fur = me?.appearance?.fur ?? 0xe8742a;
    const pawMat = flatMat(fur);
    const paw1 = new THREE.Mesh(new THREE.IcosahedronGeometry(2.6, 0), pawMat);
    paw1.position.set(0, -2.8, 0.5);
    const arm1 = new THREE.Mesh(new THREE.BoxGeometry(10, 3.6, 3.6), pawMat);
    arm1.position.set(-6, -4.5, 1.5);
    arm1.rotation.z = 0.35;
    const paw2 = new THREE.Mesh(new THREE.IcosahedronGeometry(2.4, 0), pawMat);
    paw2.position.set(9, -1.4, -2.6);
    if (this.weapon === 'gt') {
      // on the chainsaw's own handles: the rear grip and the wrap-around bar
      paw1.position.set(-8.6, -0.6, 0.6);
      arm1.position.set(-15, -3.5, 1.5);
      arm1.rotation.z = 0.25;
      paw2.position.set(2.2, 4.6, 0.4);
    }
    w.add(paw1, arm1, paw2);
    // lit by the map's light grid like the beasts (renderFrame updates it)
    (this.viewLight ||= new GridLight()).apply(w, new Map());
    w.rotation.y = Math.PI / 2; // weapon +x -> camera -z
    w.scale.setScalar(0.62); // (a little bigger than it was: 0.55)
    if (this.weapon === 'gt') {
      // the chainsaw: held low, the bar slanting up and in towards the
      // middle of the view
      w.position.set(-2, 0.5, 3);
      w.rotation.set(0.15, Math.PI / 2 + 0.25, 0.4);
    }
    this.viewWeapon = w;
    this.viewHolder.add(w);
  }

  renderFrame(tNow) {
    const dt = Math.min(0.1, (tNow - this.lastRender) / 1000);
    this.lastRender = tNow;
    this.renderFrames++;
    this.countFps(tNow);
    const renderTime = this.advanceRenderTime(dt);

    // ---- camera
    const ps = this.ps;
    const hspeed = Math.hypot(ps.velocity[0], ps.velocity[1]);
    const onGround = ps.groundEntityNum !== ENTITYNUM_NONE;
    if (onGround && !this.me.dead) this.bobCycle += dt * Math.min(hspeed, 320) * 0.035;
    const bob = onGround ? Math.min(1, hspeed / 320) : 0;
    const eye = this.eyePoint(bob);
    const fwd = this.aimCamera(eye);
    this.setProjection();
    this.listenAndLight(eye, fwd, dt);

    // ---- flags and team markers
    this.teamFx.update(dt, tNow / 1000, { flags: this.flagState, players: this.players, myId: this.myId, teamMode: this.teamMode });

    // ---- remote players
    this.forcedLooks();
    const camPos = this.camera.position;
    PERF.cam.copy(camPos);
    PERF.frame++;
    _pm.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_pm);
    this.blobs?.begin();
    if (this.blobs) this.itemBlobs();
    this.buildPendingModel();
    for (const p of this.players.values()) {
      if (p.id !== this.myId && p.model) this.drawRemote(p, dt, tNow, renderTime, camPos);
    }
    this.blobs?.end();

    this.localSteps(dt);
    this.localBeam(camPos);
    this.renderZaps(camPos);
    this.drawHitboxes();

    // ---- rockets
    this.drawMissiles(renderTime);

    // ---- view weapon
    const showGun = settings.showGun !== false; // (Q3's cg_drawGun)
    this.placeViewWeapon(dt, bob, onGround, showGun);

    this.fogWakes();
    if (this.movers) this.drawMovers();
    this.worldView.update(dt, camPos, this.net.serverTime());
    updateMaterials(tNow / 1000);
    setRelief(settings.relief !== false);
    furFromSettings(settings, PERF.fast);
    this.animateViewWeapon(dt, tNow, showGun);
    this.effects.update(dt);
    this.voiceChat?.update(dt); // voice chat (voice.js): push-to-talk, connections, 3D placement

    this.checkLead();
    this.crosshairName(tNow);

    // ---- draw
    this.dynamicResolution(tNow);
    if (this.victory) {
      this.drawVictory(dt);
      this.updateHud(hspeed);
      return;
    }
    this.drawScene(dt, showGun);
    this.updateHud(hspeed);
    this.updatePowerupView(tNow);
  }

  // fps counters
  countFps(tNow) {
    if (tNow - this.fpsT < 1000) return;
    const k = 1000 / (tNow - this.fpsT);
    this.physFps = Math.round(this.physFrames * k);
    this.renderFps = Math.round(this.renderFrames * k);
    this.physFrames = 0; this.renderFrames = 0; this.fpsT = tNow;
  }

  // ease the interpolation delay toward what the network needs; changing it
  // at most 10% of real time keeps playback speed changes invisible.
  // Returns the server time this frame shows the other players at.
  advanceRenderTime(dt) {
    const dMs = dt * 1000;
    this.interpDelay += Math.max(-0.1 * dMs, Math.min(0.1 * dMs, this.interpTarget() - this.interpDelay));
    const renderTime = this.net.serverTime() - this.interpDelay;
    this.renderTime = renderTime; // what this frame shows: a shot fired before the next one rewinds to it
    return renderTime;
  }

  // where our eyes are: the landing dip (CG_OffsetFirstPersonView), smoothed
  // stair steps and the walking bob
  eyePoint(bob) {
    const ps = this.ps;
    const eye = [ps.origin[0], ps.origin[1], ps.origin[2] + ps.viewheight];
    const ld = performance.now() - this.landTime;
    if (ld < 150) eye[2] += this.landChange * ld / 150;
    else if (ld < 450) eye[2] += this.landChange * (1 - (ld - 150) / 300);
    eye[2] += this.stepOffset();
    eye[2] += Math.abs(Math.sin(this.bobCycle)) * 1.2 * bob;
    return eye;
  }

  // the camera at the eye (or the followed player's), looking along the view;
  // returns the forward vector
  aimCamera(eye) {
    const fwd = [0, 0, 0];
    const fv = this.followView();
    if (fv) { eye[0] = fv.eye[0]; eye[1] = fv.eye[1]; eye[2] = fv.eye[2]; }
    AngleVectors(fv ? fv.angles : this.viewAngles, fwd, null, null);
    this.camera.position.set(eye[0], eye[1], eye[2]);
    this.camera.lookAt(eye[0] + fwd[0], eye[1] + fwd[1], eye[2] + fwd[2]);
    // head under a liquid: tint the view like Q3's content blends
    const under = this.world.pointContents ? this.world.pointContents(eye) : 0;
    this.hud.underwater(under & 8 ? 'lava' : under & 16 ? 'slime' : under & 32 ? 'water' : '');
    this.frostView(!!this.frozen && this.me.dead);
    if (this.me.dead && !this.spectating && !this.frozen) {
      // dead: the view tips over onto its side
      const k = Math.min(1, (performance.now() - this.me.deathTime) / 600);
      this.camera.rotateZ(THREE.MathUtils.degToRad(40 * k));
    }
    return fwd;
  }

  // the world camera's and the gun camera's projections, for the canvas's shape
  setProjection() {
    const aspect = this.renderer.domElement.clientWidth / Math.max(1, this.renderer.domElement.clientHeight);
    const vfov = 2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(settings.fov) / 2) * 0.75);
    this.camera.fov = THREE.MathUtils.radToDeg(vfov);
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    this.viewCam.aspect = aspect;
    this.viewCam.fov = 62;
    this.viewCam.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
  }

  // the listener at the eye, and the light on the gun in your hands
  listenAndLight(eye, fwd, dt) {
    this.audio.world = this.world; // (environmental audio traces this map)
    this.audio.audible = this.hearsAt ||= (q) => this.worldView.canSee(q); // (Q3: only events in your PVS)
    this.audio.setListener(eye, fwd);
    // the gun in your hands takes the map's light where your eyes are; its
    // scene has a fixed camera, so the light's direction goes into view space
    if (this.viewLight) {
      const grid = this.worldView.lightGrid;
      this.viewLight.update(grid, eye, dt);
      if (grid) this.viewLight.uniforms.uGridDir.value.transformDirection(this.camera.matrixWorldInverse);
    }
    this.mapAmbience?.update(eye);
  }

  // one remote player: placed at renderTime, heard, badged, animated
  drawRemote(p, dt, tNow, renderTime, camPos) {
    if (!this.interpolate(p, renderTime)) { p.model.root.visible = false; return; }
    const r = p.render;
    // standing on a plat back at renderTime: keep them on it as it is now
    if (this.movers && r.gr && !r.d) this.movers.adjustRider(r.o, renderTime);
    const m = p.model;
    // hidden when gibbed, or out of the camera's PVS
    m.root.visible = !((r.d || p.dead) && p.gibbed) && this.worldView.canSee(r.o) && !(p.id === this.followId && !r.d);
    if (r.d) p.deadTime += dt; else p.deadTime = 0;
    this.remoteSteps(p, r, dt);
    m.root.position.set(r.o[0], r.o[1], r.o[2]);
    if (this.blobs && m.root.visible) this.blobs.add([r.o[0], r.o[1], r.o[2] - 23], 40, 0.85); // (feet: the box's bottom)
    m.root.rotation.set(0, 0, THREE.MathUtils.degToRad(r.a[1]));
    m.setWeapon(r.w);
    m.setLight(this.worldView.lightGrid, dt); // the map's baked light where they stand
    const pws = r.d ? [] : powerupsFromBits(r.pw || 0);
    m.setPowerups(pws, tNow / 1000);
    this.remoteBadges(p, r, pws, tNow);
    this.powerupFx(r, m, pws, dt);
    this.animateRemote(p, r, dt, tNow, camPos);
    this.remoteWeaponFx(p, r, camPos);
  }

  // their jumps, landings, footsteps, jump pads and splashes
  remoteSteps(p, r, dt) {
    // left the ground going up fast: the jump thud
    if (p.wasGround && !r.gr && !r.d && r.v[2] > 180) this.audio.play('jump', r.o); // thud, no grunt
    // and the landing (Q3's EV_FALL_SHORT / land1 from their entity): a
    // real drop, not a stair step; a hard one from high up
    if (!r.gr && !r.d) p.fallVz = Math.min(p.fallVz ?? 0, r.v[2]);
    else {
      if (p.wasGround === false && r.gr && !r.d && (p.fallVz ?? 0) < -280) this.audio.play('land', r.o, { hard: p.fallVz < -650 });
      p.fallVz = 0;
    }
    this.footsteps(p.id, r.o, r.v, !!r.gr && !r.d && !(r.fl & 1), dt, p.appearance);
    if (!r.d) this.remotePads(p, r.o);
    if (!r.d && p.model.root.visible) this.waterFx(p.id, r.o, r.v, dt);
    p.wasGround = !!r.gr;
  }

  // badges over the head: each powerup, and health / armor over 100
  remoteBadges(p, r, pws, tNow) {
    const m = p.model;
    if (!p.badges) p.badges = new Badges(this.scene);
    if (r.d || !m.root.visible) { p.badges.hide(); return; }
    const list = pws.map((k) => ({ icon: k, color: POWERUPS[k].color }));
    if (r.bo & 1) list.push({ icon: 'health', color: 0x5cf08a }); // (green like the HUD: regen is the red cross)
    if (r.bo & 2) list.push({ icon: 'armor', color: 0xffd166 });
    if (this.voiceChat?.talking(p.id)) list.push({ icon: 'sound', color: 0x7ee0ff }); // voice chat
    for (const a of this.awards?.get(p.id) || []) list.push({ icon: 'w:' + a.w, color: WEAPONS[a.w].color }); // best accuracy with it
    p.badges.set(list, r.o, this.camera, tNow / 1000, m.topZ);
  }

  // what a powerup throws off its holder: dust, exhaust, a glow, sparks
  powerupFx(r, m, pws, dt) {
    if (pws.includes('haste') && r.gr && Math.hypot(r.v[0], r.v[1]) > 200 && Math.random() < dt * 25) {
      this.effects.mist.spawn({ pos: [r.o[0], r.o[1], r.o[2] - 20], vel: [0, 0, 20], life: 0.6, size: 3, endSize: 8, color: 0xd8c8b8, drag: 2 });
    }
    if (pws.includes('flight') && Math.random() < dt * 30) {
      this.effects.glow.spawn({ pos: [r.o[0], r.o[1], r.o[2] - 10], vel: [0, 0, -120], life: 0.3, size: 2.4, endSize: 0, color: 0xb060ff });
    }
    if (pws.includes('quad') && Math.random() < dt * 4) this.effects.flash([r.o[0], r.o[1], r.o[2] + 10], 0x3a7bff, 9000, 260, 0.3);
    // an aura: sparks in the powerup's colour spiralling around them
    if (pws.length && m.root.visible && Math.random() < dt * 22) {
      const pc = POWERUPS[pws[Math.floor(Math.random() * pws.length)]].color;
      const a = Math.random() * Math.PI * 2;
      this.effects.glow.spawn({ pos: [r.o[0] + Math.cos(a) * 18, r.o[1] + Math.sin(a) * 18, r.o[2] - 18 + Math.random() * 30], vel: [-Math.sin(a) * 60, Math.cos(a) * 60, 50], life: 0.6, size: 1.6, endSize: 0, color: pc, drag: 0.5 });
    }
    // quad damage crackles with little arcs
    if (pws.includes('quad') && m.root.visible && Math.random() < dt * 6) {
      const a = Math.random() * Math.PI * 2, z = r.o[2] - 10 + Math.random() * 40;
      const p0 = [r.o[0] + Math.cos(a) * 14, r.o[1] + Math.sin(a) * 14, z];
      const p1 = [r.o[0] + Math.cos(a + 1.2) * 16, r.o[1] + Math.sin(a + 1.2) * 16, z + (Math.random() - 0.5) * 20];
      this.effects.impact?.(p1, [0, 0, 1], 0x7ab4ff, 1);
      this.effects.tracer?.(p0, p1);
    }
  }

  // their body: detail by distance, the animation (throttled off screen), the face
  animateRemote(p, r, dt, tNow, camPos) {
    const m = p.model;
    const yaw = THREE.MathUtils.degToRad(r.a[1]);
    const fs = r.v[0] * Math.cos(yaw) + r.v[1] * Math.sin(yaw);
    const ss = r.v[0] * Math.sin(yaw) - r.v[1] * Math.cos(yaw);
    const dist = camPos.distanceTo(m.root.position);
    m.setFurShells(furShells(dist)); // fur detail by distance and frame load
    m.setGunLod(dist > GUN_LOD_DIST);
    m.setBodyLod(dist > BODY_LOD_DIST);
    // not drawn (out of sight, gibbed): skip the animation too.
    // Off screen or far away it runs every third frame (with the time it
    // missed), like Q3 animating remote players at the snapshot rate.
    const onScreen = _frustum.intersectsSphere(_sphere.set(m.root.position, 48));
    p.animDt = (p.animDt || 0) + dt;
    const throttled = (!onScreen || dist > 1400) && (PERF.frame + (p.animSlot ??= Math.floor(Math.random() * 3))) % 3 !== 0;
    // Freeze Tag: an ice block around them that melts as they're thawed
    this.iceBlock(p, r, m.root.visible, tNow);
    if (m.root.visible && !throttled && !r.fz) m.update({
      dt: Math.min(0.05, p.animDt), speed: Math.hypot(r.v[0], r.v[1]), forwardSpeed: fs, sideSpeed: ss, vz: r.v[2],
      onGround: !!r.gr, ducked: !!(r.fl & 1), pitch: r.a[0], dead: !!r.d, deadTime: p.deadTime, firing: !!r.lg,
      // feet follow stairs and slopes when close enough to see it
      ground: m.root.visible && camPos.distanceToSquared(m.root.position) < 1600 * 1600 ? this.groundZ : null,
    });
    if (!throttled) p.animDt = 0;
    this.remoteFace(p, r, dt, camPos, dist, onScreen);
  }

  // where their eyes go: picked a few times a second, only for beasts
  // close enough to see it (render/models.js setGaze / updateEyes); and
  // the mouth flaps with voice chat and with their voice lines (pain, death)
  remoteFace(p, r, dt, camPos, dist, onScreen) {
    const m = p.model;
    if (p.headPt) { p.headPt.x = r.o[0]; p.headPt.y = r.o[1]; p.headPt.z = r.o[2] + m.topZ - 6; } else p.headPt = { x: r.o[0], y: r.o[1], z: r.o[2] + m.topZ - 6 };
    p.headPt.dead = !!r.d || !m.root.visible;
    if (m.eyeRig && settings.eyes !== false && !r.d && m.root.visible && onScreen && dist < GAZE_RANGE_CAM) {
      p.gazeT = (p.gazeT ?? Math.random() * 0.15) - dt;
      if (p.gazeT <= 0) { p.gazeT = 0.12 + Math.random() * 0.06; this.pickGaze(p, camPos); }
    } else if (m.gazeAt) m.setGaze(null);
    if (m.root.visible && dist < GAZE_RANGE_CAM) m.setTalk(Math.max(this.voiceChat ? this.voiceChat.mouth(p.id) : 0, this.audio.voiceMouth(p.id)), dt);
  }

  // their lightning beam and chainsaw
  remoteWeaponFx(p, r, camPos) {
    const lgOn = r.lg && !r.d && r.w === 'lg';
    if (lgOn) {
      const angles = [r.a[0], r.a[1], 0];
      const { muzzle, forward } = muzzlePoint(r.o, r.fl & 1 ? 12 : 26, angles);
      const end = [muzzle[0] + forward[0] * 768, muzzle[1] + forward[1] * 768, muzzle[2] + forward[2] * 768];
      const bodies = this.remoteBodies().filter((b) => b.id !== p.id);
      if (!this.me.dead) bodies.push(this.myBody());
      const tr = traceShot(this.world, muzzle, end, bodies, p.id);
      // start the beam at the model's gun
      const gun = _gun;
      (p.model.weapon?.userData.muzzle || p.model.root).getWorldPosition(gun);
      this.effects.beam(p.id, [gun.x, gun.y, gun.z], tr.endpos, camPos);
      if (tr.fraction < 1 && tr.entityNum < 0 && Math.random() < 0.3) this.effects.impact(tr.endpos, tr.normal, 0x9ad8ff, 1);
    }
    this.audio.lightning(p.id, lgOn, r.o);
    // their chainsaw: idling while out, revving while they hold fire
    if (r.w === 'gt' && !r.d) this.audio.saw(p.id, r.o, true, !!r.lg);
  }

  // our own footsteps (quieter) and splashes
  localSteps(dt) {
    const me = this.players.get(this.myId);
    this.footsteps(this.myId, null, this.ps.velocity, this.ps.groundEntityNum !== ENTITYNUM_NONE && !this.me.dead && !(this.ps.pm_flags & PMF_DUCKED), dt, me?.appearance);
    if (!this.me.dead) this.waterFx(this.myId, this.ps.origin, this.ps.velocity, dt);
  }

  // ---- local lightning beam
  localBeam(camPos) {
    if (!this.firingLG || this.weapon !== 'lg' || this.me.dead) return;
    const ps = this.ps;
    const { muzzle, forward } = muzzlePoint(ps.origin, ps.viewheight, this.viewAngles);
    const end = [muzzle[0] + forward[0] * 768, muzzle[1] + forward[1] * 768, muzzle[2] + forward[2] * 768];
    const tr = traceShot(this.world, muzzle, end, this.remoteBodies(), this.myId);
    this.effects.beam(this.myId, this.viewMuzzleWorld(), tr.endpos, camPos);
    if (tr.fraction < 1 && tr.entityNum < 0 && Math.random() < 0.4) this.effects.impact(tr.endpos, tr.normal, 0x9ad8ff, 1);
  }

  // our predicted missiles, everyone else's at renderTime, and the
  // explosions that came in before their missile
  drawMissiles(renderTime) {
    const lt = this.localTime();
    this.gazeFrame = (this.gazeFrame || 0) + 1;
    for (const m of this.localMissiles.values()) {
      if (!m.alive) continue;
      const pos = evalTrajectory(m.tr, lt);
      this.gazeMissile('l' + m.cid, pos, m.tr.delta);
      this.effects.moveRocket('l' + m.cid, pos, m.tr.delta);
      if (m.kind === 'rocket') this.audio.missileLoop('l' + m.cid, pos);
    }
    for (const [id, m] of this.serverMissiles) this.drawServerMissile(id, m, renderTime);
    this.audio.missileSweep(); // rockets that exploded or vanished go quiet
    // missiles gone this frame: the eyes on them let go
    for (const [k, t] of this.gazeMissiles) if (t.frame !== this.gazeFrame) { t.dead = true; this.gazeMissiles.delete(k); }
    this.pendingExplosions = this.pendingExplosions.filter((e) => {
      if (renderTime < e.at) return true;
      this.effects.explosion(e.o, e.kind);
      this.explodeSound(e.o, e.kind);
      return false;
    });
  }

  drawServerMissile(id, m, renderTime) {
    if (m.explodeAt != null && renderTime >= m.explodeAt) {
      this.effects.removeRocket('s' + id); this.audio.missileStop('s' + id);
      this.effects.explosion(m.explodePos, m.kind);
      this.explodeSound(m.explodePos, m.kind);
      this.serverMissiles.delete(id);
      return;
    }
    // latest trajectory segment that has started by renderTime
    let seg = m.segs[0];
    for (const s of m.segs) if (s.time <= renderTime) seg = s;
    if (m.bounces && m.bounces.length && renderTime >= m.bounces[0]) {
      const at = evalTrajectory(seg, renderTime);
      this.audio.play('bounce', at);
      m.bounces.shift();
    }
    const pos = evalTrajectory(seg, Math.max(m.segs[0].time + 50, renderTime));
    this.gazeMissile('s' + id, pos, seg.delta);
    this.effects.moveRocket('s' + id, pos, seg.delta);
    if (m.kind === 'rocket') this.audio.missileLoop('s' + id, pos);
    if (renderTime - m.segs[0].time > 16000) { this.effects.removeRocket('s' + id); this.audio.missileStop('s' + id); this.serverMissiles.delete(id); }
  }

  // the gun in your hands: bob, sway, recoil kick and switching
  placeViewWeapon(dt, bob, onGround, showGun) {
    const vw = this.viewHolder;
    vw.visible = showGun && !this.me.dead && !this.intermission;
    this.kick = Math.max(0, this.kick - dt * 6);
    let lower = 0;
    if (this.weaponState === 'dropping') lower = 1 - Math.max(0, this.weaponTime) / WEAPON_DROP_TIME;
    else if (this.weaponState === 'raising') lower = Math.max(0, this.weaponTime) / WEAPON_RAISE_TIME;
    const swayX = Math.sin(this.bobCycle) * 0.6 * bob;
    const swayY = Math.abs(Math.cos(this.bobCycle)) * 0.5 * bob;
    // settings.gunPos: 'right' (the default) or 'center': smaller, low in
    // the middle of the screen, out of the way
    const mid = settings.gunPos === 'center';
    vw.position.set((mid ? 0 : 7) + swayX, (mid ? -11 : -8.5) - swayY - lower * 12 + (onGround ? 0 : 0.6), (mid ? -20 : -17) + this.kick * 2.5);
    vw.scale.setScalar(mid ? 0.72 : 1);
    vw.rotation.set(this.kick * 0.15 - lower * 0.6, 0, 0);
    if (this.weapon === 'lg' && this.firingLG) vw.position.x += (Math.random() - 0.5) * 0.3;
  }

  // everyone wading through ground fog pushes it around
  fogWakes() {
    const ps = this.ps;
    const em = this.fogEmitters || (this.fogEmitters = []);
    em.length = 0;
    if (!this.me.dead) em.push({ o: ps.origin, v: ps.velocity });
    for (const p of this.players.values()) if (p.id !== this.myId && p.render && !p.render.d && p.snaps.length) em.push({ o: p.render.o, v: p.render.v });
    // missiles cut a wake through it too
    for (const r of this.effects.rockets.values()) {
      if (r.vel && r.mesh.visible) em.push({ o: [r.mesh.position.x, r.mesh.position.y, r.mesh.position.z + 24], v: r.vel });
    }
    this.worldView.fogEmitters = em;
  }

  // your chainsaw: idling while it's out, revving while fire is held (the
  // rev also goes out to everyone with the lg flag); and the moving parts
  // of the gun in your hands
  animateViewWeapon(dt, tNow, showGun) {
    this.sawRev = this.weapon === 'gt' && !this.me.dead && this.input.locked && this.input.down('attack');
    this.audio.saw('me', null, this.weapon === 'gt' && !this.me.dead && !this.watching, this.sawRev);
    // spinning barrels, pulsing cores and turning cages on the gun in your hands
    if (this.viewWeapon && showGun) animateWeapon(this.viewWeapon, dt, this.input.down('attack') && this.input.locked && !this.me.dead, tNow / 1000);
    // rubber fist: keeps punching while fire is held
    if (this.viewWeapon?.userData.punch && showGun) {
      const holding = this.input.down('attack') && this.input.locked && !this.me.dead;
      if (holding || (this.punchPhase > 0 && this.punchPhase < 1)) this.punchPhase = ((this.punchPhase || 0) + dt / 0.4);
      if (!holding && this.punchPhase >= 1) this.punchPhase = 0;
      else if (holding) this.punchPhase %= 1;
      animatePunch(this.viewWeapon, this.punchPhase || 0);
    }
  }

  // the end-of-match stage instead of the map
  drawVictory(dt) {
    const r = this.renderer;
    const sz = r.getSize(new THREE.Vector2());
    this.victory.update(dt, sz.x / Math.max(1, sz.y));
    r.autoClear = true;
    r.render(this.victory.scene, this.victory.cam);
    r.autoClear = false;
  }

  // the map (through bloom, if on), then the gun over it
  drawScene(dt, showGun) {
    const r = this.renderer;
    // the shadow map redraws every frame normally, every other frame under
    // load and every fourth on the Fast preset
    r.shadowMap.autoUpdate = PERF.fast ? PERF.frame % 4 === 0 : PERF.load < 0.5 || PERF.frame % 2 === 0;
    if (settings.bloom && !PERF.fast) {
      const sz = r.getSize(new THREE.Vector2());
      if (sz.x !== this.composerSize[0] || sz.y !== this.composerSize[1] || r.getPixelRatio() !== this.composerSize[2]) {
        this.composerSize = [sz.x, sz.y, r.getPixelRatio()];
        this.composer.setPixelRatio(r.getPixelRatio());
        this.composer.setSize(sz.x, sz.y);
      }
      r.autoClear = true;
      this.composer.render(dt);
      r.autoClear = false;
    } else {
      r.autoClear = false;
      r.clear();
      r.render(this.scene, this.camera);
    }
    if (showGun) {
      r.clearDepth();
      r.render(this.viewScene, this.viewCam);
    }
  }

  // a frozen player's ice block: fades in when they freeze, sinks and
  // clears as teammates thaw them
  iceBlock(p, r, visible, tNow) {
    if (!r.fz || !visible) { if (p.ice) p.ice.visible = false; return; }
    if (!p.ice) {
      const mat = new THREE.MeshPhysicalMaterial({
        color: 0xbfe8ff, emissive: 0x2a6a9a, emissiveIntensity: 0.35, roughness: 0.15, metalness: 0,
        transparent: true, opacity: 0.55, depthWrite: false, flatShading: true,
      });
      const g = new THREE.IcosahedronGeometry(1, 1);
      p.ice = new THREE.Mesh(g, mat);
      p.ice.renderOrder = 2;
      this.scene.add(p.ice);
    }
    const thaw = Math.max(0, (r.fz - 1) / 100);
    const grow = Math.min(1, (tNow - (p.frozenAt || tNow - 1000)) / 250);
    const ice = p.ice;
    ice.visible = true;
    ice.position.set(r.o[0], r.o[1], r.o[2] + 6 - thaw * 16);
    ice.scale.set(24 * grow, 24 * grow, 38 * grow * (1 - thaw * 0.45));
    ice.rotation.z = p.id * 1.7; // (each block its own facets)
    ice.material.opacity = (0.55 - thaw * 0.3) * grow;
    ice.material.emissiveIntensity = 0.35 + Math.sin(tNow / 180) * 0.1 * (thaw > 0 ? 1 : 0);
  }

  // our own view while frozen: frosted edges and the thaw progress
  frostView(on) {
    const hudEl = this.hud.el;
    let el = this.frostEl;
    if (!el) { el = this.frostEl = document.createElement('div'); el.id = 'frozen-view'; hudEl.prepend(el); }
    el.classList.toggle('on', on);
    const pct = on ? Math.round(Math.max(0, this.frozen - 1)) : 0;
    this.hud.set('frost', pct, (v) => { el.innerHTML = v > 0 ? `<div style="position:absolute;left:50%;top:62%;transform:translateX(-50%);font-family:var(--font-num);font-size:28px;color:#dff4ff;text-shadow:0 0 12px #6ac8ff">THAWING ${v}%</div>` : ''; });
  }

  // First-person powerup feedback: tinted screen, glowing weapon, HUD timers
  updatePowerupView(tNow) {
    const active = this.me.dead ? [] : this.activePowerups();
    const now = performance.now();
    this.hudPowerupTimers(active, now);
    const main = active.find((k) => k !== 'invis') || active[0];
    const invis = active.includes('invis');
    this.hud.tint(main ? POWERUPS[main].color : null, invis);
    if (this.viewWeapon) {
      this.viewWeaponShell(main, tNow);
      this.viewWeaponInvis(invis);
    }
    this.powerupBeeps(active, now);
  }

  // the powerups' countdowns, and the long-respawn items you took, soonest
  // back first (stopped in a timeout)
  hudPowerupTimers(active, now) {
    this.hud.powerups(active.map((k) => ({ k, name: POWERUPS[k].name, color: POWERUPS[k].color, left: Math.ceil((this.powerupEnds[k] - now) / 1000) })));
    const st = this.timeout?.at ?? this.net.serverTime();
    this.hud.itemTimers(settings.itemTimers === false ? [] : [...this.myItems.values()]
      .map((t) => ({ item: t.item, held: t.rt === -2, left: Math.max(0, Math.ceil((t.rt - st) / 1000)) }))
      .sort((a, b) => (a.held - b.held) || a.left - b.left));
  }

  // a pulsing shell on the view weapon in the main powerup's colour
  viewWeaponShell(main, tNow) {
    const key = main || '';
    if (this.viewShellKey !== key || this.viewShellWeapon !== this.viewWeapon) {
      this.viewShellKey = key;
      this.viewShellWeapon = this.viewWeapon;
      if (this.viewShell) this.viewShell.removeFromParent();
      this.viewShell = null;
      if (main) this.viewShell = this.buildViewShell(main);
    }
    if (this.viewShell) {
      this.viewShell.position.copy(this.viewWeapon.position);
      this.viewShell.rotation.copy(this.viewWeapon.rotation);
      this.viewShell.traverse((o) => { if (o.isMesh) o.material.opacity = 0.25 + 0.2 * Math.sin(tNow / 150); });
    }
  }

  buildViewShell(main) {
    const mat = new THREE.MeshBasicMaterial({ color: POWERUPS[main].color, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false });
    // (without userData: Object3D.copy deep-copies it through JSON, and
    // a gun's holds its materials, whose textures went out as PNG data
    // URLs: a 250-350 ms freeze at every powerup pickup)
    const from = [];
    this.viewWeapon.traverse((o) => from.push(o));
    const ud = from.map((o) => o.userData);
    for (const o of from) o.userData = {};
    let shell;
    try { shell = this.viewWeapon.clone(true); } finally { from.forEach((o, i) => { o.userData = ud[i]; }); }
    shell.traverse((o) => { if (o.isMesh) o.material = mat; });
    shell.scale.multiplyScalar(1.06);
    this.viewHolder.add(shell);
    return shell;
  }

  // invisible: your own gun is ghostly too. Only on a change, and back
  // to each material's own look after (flash and smoke are see-through;
  // forcing them opaque every frame also compiled extra shader variants)
  viewWeaponInvis(invis) {
    if (this.viewInvis === invis && this.viewInvisGun === this.viewWeapon) return;
    this.viewInvis = invis;
    this.viewInvisGun = this.viewWeapon;
    this.viewWeapon.traverse((o) => {
      if (!o.isMesh) return;
      const m = o.material, base = m.userData.look || (m.userData.look = { transparent: m.transparent, opacity: m.opacity });
      m.transparent = invis || base.transparent;
      m.opacity = invis ? 0.35 : base.opacity;
    });
  }

  // warning beeps in the last 3 seconds
  powerupBeeps(active, now) {
    for (const k of active) {
      const left = this.powerupEnds[k] - now;
      const beep = Math.ceil(left / 1000);
      if (left < 3500 && this.lastBeep?.[k] !== beep) {
        this.lastBeep = { ...(this.lastBeep || {}), [k]: beep };
        this.audio.play('powerup_warn', null);
      }
    }
  }

  updateHud(hspeed) {
    // (at most HUD_HZ times a second: hundreds of frames a second of DOM
    // updates nobody can read)
    const now = performance.now();
    if (now - (this.hudAt || 0) < 1000 / HUD_HZ) return;
    this.hudAt = now;
    const hud = this.hud;
    hud.stats(Math.max(0, this.me.hp), this.me.ar, this.settingsRoom.promode ? this.me.ac : 0);
    hud.vote(this.vote ? { ...this.vote, left: Math.max(0, Math.ceil((this.vote.until - this.net.serverTime()) / 1000)), mine: this.myVote } : null, { yes: bindKey('vote_yes', 'F5'), no: bindKey('vote_no', 'F6') });
    hud.pause(this.timeout ? { left: Math.max(0, Math.ceil((this.timeout.until - this.net.serverTime()) / 1000)), by: this.name(this.timeout.by) } : null);
    hud.weapons(this.pendingWeapon, this.me.weapons, this.me.ammo);
    if (settings.showFps) hud.fpsText(this.physFps, settings.maxfps, this.renderFps, Math.round(this.net.rtt), this.input.raw, this.net.transport);
    else hud.fpsText('', '', '', '');
    hud.speedText(settings.showSpeed ? Math.round(hspeed) : 0);
    this.hudClock();
    this.hudWarmup();

    const list = [...this.players.values()].sort((a, b) => b.frags - a.frags);
    this.hudScoreLine(list);
    hud.roomText(`${this.map.name} · room ${this.code}`);
    this.updateWatchUI();
    this.hudScoreboard(list);
  }

  // the match clock: time left (or played, with no time limit), WARMUP, or
  // SUDDEN DEATH (a tie at the time limit playing on)
  hudClock() {
    const elapsedMs = (this.timeout?.at ?? this.net.serverTime()) - this.matchStart; // (the clock stops in a timeout)
    const c = matchClock({ timelimit: this.settingsRoom.timelimit, elapsedMs, phase: this.phase, suddenDeath: this.suddenDeath, intermission: !!this.intermission });
    this.hud.timerText(c.text, c.low, !!c.sudden);
  }

  // ready-up banner
  hudWarmup() {
    const hud = this.hud;
    const scoresUp = this.input.down('scores') && this.input.locked;
    if (this.phase === 'match' || this.intermission || this.watching) { hud.warmup(null); return; }
    if ((scoresUp || !this.input.locked) && this.phase !== 'countdown') { hud.warmup(null); return; }
    const humans = [...this.players.values()].filter((p) => !p.watch);
    const key = bindKey('ready', 'F3');
    const left = this.phase === 'countdown' ? Math.max(0, Math.ceil((this.countdownEnd - this.net.serverTime()) / 1000)) : 0;
    if (left && left <= 3 && left !== this.lastCountdownBeep) {
      this.lastCountdownBeep = left;
      this.audio.announce(['one', 'two', 'three'][left - 1]);
    }
    if (this.phase !== 'countdown') this.lastCountdownBeep = 0;
    hud.warmup({
      countdown: this.phase === 'countdown' ? left : 0,
      key, meReady: this.readyIds.has(this.myId),
      teams: this.teamMode ? { red: bindKey('team_red', 'F1'), blue: bindKey('team_blue', 'F2'), mine: this.players.get(this.myId)?.team } : null,
      players: humans.map((p) => ({ name: p.name, ready: this.readyIds.has(p.id), me: p.id === this.myId, team: p.team })),
    });
  }

  // the score line at the top: the teams', or yours against the best other
  // (`list`: the players by frags)
  hudScoreLine(list) {
    const me = this.players.get(this.myId);
    const leader = list[0];
    const fl = this.settingsRoom.fraglimit;
    const top = list.find((p) => p.id !== this.myId && !p.watch) || leader;
    if (this.teamMode) {
      const ts = this.teamScore || { red: 0, blue: 0 };
      this.hud.teamLine({
        red: ts.red, blue: ts.blue, mine: me?.team, limit: this.mode === 'ctf' ? this.settingsRoom.capturelimit : fl,
        flags: this.mode === 'ctf' ? this.flagState : null, carrying: this.flagState?.find((f) => f.c === this.myId)?.t,
      });
      return;
    }
    // a watcher has no score of its own: the followed player's, if any
    const fp = this.watching ? this.followView()?.p : null;
    const mine = this.watching ? fp : me;
    const best = this.watching ? list.find((p) => !p.watch && p !== fp) || top : top;
    this.hud.scoreLine({ me: mine ? mine.frags : 0, meName: this.watching ? fp?.name ?? null : 'You', leader: best ? best.frags : 0, leaderName: best && best !== me ? best.name : 'Best', fraglimit: fl, label: this.roundMode ? 'Rounds' : null });
  }

  // the scoreboard: held open, or up by itself at the end of the intermission
  hudScoreboard(list) {
    const fl = this.settingsRoom.fraglimit;
    const showScores = (this.input.down('scores') && this.input.locked) || (!!this.intermission && performance.now() - (this.victoryAt || this.intermissionAt || 0) > (this.victory?.lineupOn ? 10200 : 7900)); // (after the fade: the stage, the awards line-up, then the scores)
    const title = `${this.map.name} · ${MODES[this.mode]?.name || 'Free For All'}` +
      (this.mode === 'ctf' ? ` · first to ${this.settingsRoom.capturelimit} captures` : fl ? ` · first to ${fl}${this.roundMode ? ' rounds' : ''}` : '') + (this.settingsRoom.promode ? ' · ProMode' : '');
    this.hud.showScores(showScores, list.map((p) => ({
      id: p.id, name: p.name, frags: p.frags, deaths: p.deaths, ping: p.id === this.myId ? Math.round(this.net.rtt) : p.ping, host: p.id === this.ownerId, color: p.appearance?.fur,
      style: p.style || 0, medals: p.medals, stats: p.stats,
      team: p.team, queued: p.team === 'spectator' ? this.queue.indexOf(p.id) + 1 : 0, watch: !!p.watch,
      voice: this.voiceChat?.state(p.id) || null,
    })), this.myId, title, this.teamMode ? this.teamScore : null);
  }
}


function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// a key bound to an action, as the HUD shows it ('F5', 'R')
function bindKey(action, fallback) {
  return (settings.binds[action]?.[0] || fallback).replace(/^Key|^Digit/, '');
}

// " with the Rocket Launcher" after a frag message (nothing for a world death)
function withWeapon(mod) {
  const wn = WEAPONS[mod]?.name;
  return wn ? ` <span class="with">with the ${escapeHtml(wn)}</span>` : '';
}

// which pickup voice an item gets (audio.js s_pickup)
const PICKUP_HEAR_RANGE = 1400;
function pickupSound(def) {
  switch (def.kind) {
    case 'weapon': return { kind: 'weapon' };
    case 'ammo': return { kind: 'ammo' };
    case 'armor': return def.tier ? { kind: 'armor', heavy: def.tier === 3 } : { kind: 'armor_shard' };
    case 'health': return { kind: def.amount === 100 ? 'mega' : def.amount <= 5 ? 'health_small' : def.amount >= 50 ? 'health_large' : 'health' };
  }
  return { kind: 'item' };
}

function unpackTr(t) {
  return { type: t.y, base: t.b, delta: t.d, time: t.t };
}

// rail trail colour follows the shooter's accent/fur colour, kept bright
function railColor(p) {
  const c = new THREE.Color(p?.appearance?.fur ?? 0x40ff70);
  const hsl = {};
  c.getHSL(hsl);
  c.setHSL(hsl.h, Math.max(0.7, hsl.s), 0.6);
  return c.getHex();
}
