// Procedural sound effects with WebAudio. Positional sounds use a
// PannerNode relative to the listener (the camera). The only recorded
// sounds are the announcer's lines (sounds/announcer/, voiced with
// OmniVoice).
//
// Environmental audio (Settings > Environmental audio, audio-env.js): the
// listener's surroundings pick a blend of three reverbs (small room / hall
// / outdoors, plus a flutter echo in corridors), and sounds behind walls
// are muffled, quieter and more reverberant. Off: one arena reverb, no
// occlusion (as it always was).
import { settings } from './settings.js';
import { MASK_SHOT } from '/shared/collision.js';
import { ENV_RAYS, occlusionAt, occlusionParams, airLowpass, reverbSend, probeEnvironment, classifyEnvironment, flutterFor, SOUND_FULLVOLUME, SOUND_RANGE, inEarshot } from './audio-env.js';

const AUDIO_HZ = 120; // listener and moving loops: updates a second, whatever the frame rate

// the reverbs: impulse builder, wet level at full mix
const REVERBS = {
  room: [(a) => a.makeRoomImpulse(), 0.6],
  hall: [(a) => a.makeImpulse(1.8), 0.55], // (the classic arena reverb; the only one with the setting off)
  outdoor: [(a) => a.makeOutdoorImpulse(), 0.5],
};
const CLASSIC_ENV = { open: 0, size: 0, corridor: 0, width: 0, mix: { room: 0, hall: 1, outdoor: 0 }, label: 'classic' };
const ENV_EVERY = 250;   // ms between listener-environment probes
const TRACK_EVERY = 125; // ms between occlusion re-checks of looping sounds (8 Hz)
const OCC_CACHE_MS = 100;
const OCC_PER_FRAME = 6;  // full occlusion checks per frame; past that, cheap ones
const RAYS_PER_FRAME = 4; // an environment probe's 12 rays go out over 3 frames
const ANNOUNCER = ['prepare', 'three', 'two', 'one', 'fight', 'ready', 'warmup',
  'flag_taken', 'enemy_flag', 'red_scores', 'blue_scores', 'flag_returned',
  'took_lead', 'tied_lead', 'lost_lead', 'red_leads', 'blue_leads', 'teams_tied',
  'red_wins', 'blue_wins', 'victory', 'defeat', 'round_over'];
// Animal voices (sounds/animals/<head>_<kind>_<take>.mp3, voiced with
// OmniVoice) and how each species is processed so it sounds less human:
// rate = pitch, growl = gravelly distortion, lp/hp = filters, trem = amp
// wobble [Hz, depth], wobble = pitch wobble [Hz, depth].
const VOICE_KINDS = ['pain', 'pain2', 'death']; // jumps are just a thud
// how loud the beasts cry: under the guns (a cry at full level was as loud
// as an explosion), the death the loudest
const VOICE_LEVEL = 0.2;
const VOICE_VOL = { pain: 0.5 * VOICE_LEVEL, pain2: 0.6 * VOICE_LEVEL, death: 0.75 * VOICE_LEVEL, jump: 0.15 * VOICE_LEVEL };
// Information sounds: what Q3 players listen for to track opponents
// (footsteps, jumps and landings, pickups, jump pads, teleports). Q3 has
// no occlusion: they come through walls at full distance volume. Here a
// wall still muffles them (you hear that it's behind one) but takes
// little of their level.
const CUES = new Set(['step', 'jump', 'land', 'pickup', 'jumppad', 'teleport']);
const CUE_OCC = { gain: 0.85, lp: 2600 };
// mixer categories (each has its own volume slider)
const CATEGORY = {
  shotgun: 'weapons', mg: 'weapons', rocket_fire: 'weapons', grenade_fire: 'weapons', rail: 'weapons', plasma: 'weapons',
  bfg: 'weapons', gauntlet: 'weapons', gauntlet_hit: 'weapons', lg_start: 'weapons', explode: 'weapons', bounce: 'weapons',
  plasma_hit: 'weapons', quad_fire: 'weapons', noammo: 'weapons', switch: 'weapons',
  jump: 'jump', land: 'jump', jumppad: 'jump', step: 'jump', teleport: 'jump',
};
// Weapon / impact samples (sounds/sfx/<name>_<n>.mp3, generated with
// Stable Audio Open; the shotgun, machinegun, grenade launcher and railgun
// are recordings): sound name -> [sample, gain, reverb send, variants]
const SFX = {
  shotgun: ['shotgun', 1.05, 0.3, 1], // a recorded shotgun (freesound_community)
  mg: ['mg', 0.65, 0.1, 1], // one shot, 1.5x tempo: each round of a 10/s burst stays distinct
  rocket_fire: ['rocket', 0.42, 0.25, 2, (a, t, out) => a.rocketWhoosh(t, out), { lp: 2400, attack: 0.018 }],
  explode: ['explode', 1.25, 0.4, 2],
  grenade_fire: ['grenade', 1.0, 0.3, 1],
  lg_start: ['lgstrike', 0.75, 0.3, 2],
  rail: ['rail', 0.9, 0.35, 1],
  plasma: ['plasma', 0.5, 0.15, 2, (a, t, out) => a.plasmaBody(t, out), { rate: 0.9, lp: 6500 }], // a low thup and an electric zap over it
  bfg: ['bfg', 1.1, 0.4, 2],
  gib: ['gib', 1.0, 0.3, 2],
};
// minimum seconds between two plays of the same sound from the same spot
// (weapon fire is paced by the weapons themselves: tiny gaps)
const SOUND_GAP = {
  pain: 0.4, death: 0.2, hit: 0.07, gib: 0.15, bounce: 0.1, land: 0.15, jump: 0.1, jumppad: 0.2, step: 0.12,
  pickup: 0.1, noammo: 0.35, explode: 0.05, gauntlet: 0.15, gauntlet_hit: 0.1, frag: 0.3, respawn: 0.2,
  plasma_hit: 0.04, switch: 0.08, powerup_warn: 0.5, mg: 0.02, shotgun: 0.05, mover: 0.1,
};
const SPECIES = {
  fox: { rate: 1.1, hp: 350, lp: 9000 },
  wolf: { rate: 0.94, growl: 0.35, lp: 6500 },
  bear: { rate: 0.8, growl: 0.65, lp: 4200, low: 5 },
  rabbit: { rate: 1.22, hp: 500, lp: 12000 },
  cat: { rate: 1.06, wobble: [6.5, 0.05] },
  boar: { rate: 0.86, growl: 0.5, lp: 5200, low: 3 },
  frog: { rate: 0.92, trem: [26, 0.65], lp: 5000 },
  panda: { rate: 0.92, growl: 0.2, low: 2 },
  croc: { rate: 0.76, growl: 0.75, lp: 3400, low: 6 },
  owl: { rate: 1.0, trem: [8, 0.55], hp: 250 },
  // no recordings: synthesized voices (synthVoice): the fish blubs and
  // gurgles, the hawk screeches
  fish: { synth: 'fish', rate: 1 },
  hawk: { synth: 'hawk', rate: 1 },
};
// whose recorded clips a head uses
const clipsOf = (head) => (head in SPECIES && !SPECIES[head].synth ? head : 'fox');

// Mouths: a voice clip's loudness envelope (RMS, ENV_HZ samples a second,
// 0..1), worked out once per decoded clip; a beast's jaw follows it while
// the clip plays (voiceMouth). No analyser per beast per frame.
const ENV_HZ = 50;
const envCache = new WeakMap();
function clipEnvelope(buf) {
  let e = envCache.get(buf);
  if (e) return e;
  const d = buf.getChannelData(0), step = Math.max(1, Math.floor(buf.sampleRate / ENV_HZ));
  const n = Math.ceil(d.length / step);
  e = new Float32Array(n);
  let max = 1e-6;
  for (let i = 0; i < n; i++) {
    const a = i * step, b = Math.min(d.length, a + step);
    let sum = 0, c = 0;
    for (let j = a; j < b; j += 4) { sum += d[j] * d[j]; c++; }
    e[i] = Math.sqrt(sum / Math.max(1, c));
    if (e[i] > max) max = e[i];
  }
  for (let i = 0; i < n; i++) e[i] = Math.min(1, Math.pow(e[i] / max, 0.6) * 1.15);
  envCache.set(buf, e);
  return e;
}
// the synthesized voices (fish, hawk): a shape per line
const synthEnv = (dur, wob) => Float32Array.from({ length: Math.round(dur * ENV_HZ) }, (_, i) => {
  const t = i / ENV_HZ, k = Math.min(1, t / 0.04) * Math.max(0, 1 - t / dur);
  return k * (wob ? 0.6 + 0.4 * Math.abs(Math.sin(t * wob)) : 1);
});
const SYNTH_ENV = { pain: synthEnv(0.35, 0), pain2: synthEnv(0.5, 22), death: synthEnv(1.1, 14) };

export class Audio {
  constructor() {
    this.ctx = null;
    this.volume = 0.6;
    this.listener = { pos: [0, 0, 0], fwd: [1, 0, 0] };
    this.lgLoops = new Map();
    // environmental audio: the collision world sounds are traced against
    // (the match's, or the menu battle's), set by whoever owns the listener
    this.world = null;
    this.envState = CLASSIC_ENV; // (the listener's surroundings: audio-env.js classifyEnvironment)
    this.occCache = new Map();
    this.tracked = new Set(); // looping sources whose occlusion follows them
    this.envAt = 0; this.trackAt = 0; this.occBudget = OCC_PER_FRAME; this.probe = null;
    // work counters (read them with __game.audio.envStats)
    this.envStats = { frames: 0, ms: 0, traces: 0, occ: 0, occCached: 0, probes: 0 };
  }

  get envOn() { return settings.envAudio !== false; }

  // must be called from a user gesture
  unlock() {
    if (this.ctx) {
      // (music asked for before the browser let us play: it starts now)
      if (this.ctx.state === 'suspended') this.ctx.resume().then(() => this.retryMusic());
      else this.retryMusic();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    // master bus: soft saturation -> glue compressor -> limiter. Loud
    // moments slam and pump instead of clipping.
    this.master = this.ctx.createGain();
    this.master.gain.value = this.volume;
    const drive = this.ctx.createWaveShaper();
    const curve = new Float32Array(2048);
    for (let i = 0; i < curve.length; i++) { const x = (i / (curve.length - 1)) * 2 - 1; curve[i] = Math.tanh(x * 1.6) / Math.tanh(1.6); }
    drive.curve = curve;
    drive.oversample = '4x'; // no aliasing crackle when heavy bass hits the saturation
    const glue = this.ctx.createDynamicsCompressor();
    glue.threshold.value = -20; glue.knee.value = 8; glue.ratio.value = 3.5; glue.attack.value = 0.008; glue.release.value = 0.18;
    const limit = this.ctx.createDynamicsCompressor();
    limit.threshold.value = -3; limit.knee.value = 0; limit.ratio.value = 20; limit.attack.value = 0.001; limit.release.value = 0.08;
    const makeup = this.ctx.createGain(); makeup.gain.value = 1.25;
    this.master.connect(drive).connect(glue).connect(makeup).connect(limit).connect(this.ctx.destination);
    // category buses feeding the master
    this.buses = {};
    // (voicechat: other players' microphones, voice.js)
    for (const c of ['fx', 'weapons', 'jump', 'voice', 'music', 'ambient', 'voicechat']) {
      this.buses[c] = this.ctx.createGain();
      if (c !== 'music' && c !== 'jump') this.buses[c].connect(this.master);
    }
    // jump / land thuds skip the master chain too: the 1 ms limiter bends
    // a slow bass wave inside a single cycle, which clicks
    this.jumpOut = this.ctx.createGain();
    this.jumpOut.gain.value = this.volume;
    this.buses.jump.connect(this.jumpOut).connect(this.ctx.destination);
    // music skips the compressor and make-up gain (they pumped it up);
    // it only follows the main volume
    this.musicOut = this.ctx.createGain();
    this.musicOut.gain.value = this.volume;
    this.buses.music.connect(this.musicOut).connect(this.ctx.destination);
    this.applyMix();
    this.buildReverbs();
    // shared noise buffer
    const len = this.ctx.sampleRate * 2;
    this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    this.loadAnnouncer();
    this.loadSfx();
  }

  loadSfx() {
    this.sfx = new Map();
    // the lightning gun's crackling arc loop (WAV: MP3 padding would click at the seam)
    fetch('/sounds/sfx/lgloop_0.wav').then((r) => r.arrayBuffer()).then((b) => this.ctx.decodeAudioData(b))
      .then((buf) => { this.lgLoopBuf = buf; }).catch(() => {});
    for (const [, [name, , , n]] of Object.entries(SFX)) {
      if (this.sfx.has(name)) continue;
      const list = [];
      this.sfx.set(name, list);
      for (let i = 0; i < n; i++) {
        fetch(`/sounds/sfx/${name}_${i}.mp3`).then((r) => { if (!r.ok) throw new Error(); return r.arrayBuffer(); })
          .then((b) => this.ctx.decodeAudioData(b)).then((buf) => list.push(buf)).catch(() => {});
      }
    }
  }

  // a recorded weapon/impact sound if we have one (random variant and a
  // little pitch spread so rapid fire doesn't sound like a loop)
  sample(name, pos, opts) {
    const def = SFX[name];
    const list = def && this.sfx?.get(def[0]);
    if (!list || !list.length) return false;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = list[Math.floor(Math.random() * list.length)];
    const shape = def[5];
    src.playbackRate.value = (opts.pitch || 1) * (shape?.rate || 1) * (0.96 + Math.random() * 0.08);
    const out = this.out(pos, def[1] * (opts.gain ?? 1), def[2]);
    // no clicks: a recording that starts or ends mid-wave is faded in over
    // 2 ms (the punch stays) and out over its last 12
    const fade = this.edgeFade(t, src.buffer.duration / src.playbackRate.value, 0.002, 0.012);
    src.connect(fade);
    if (shape) {
      // take the edge off: lowpass and a short fade in over the transient
      let node = fade;
      if (shape.lp) { const f = this.ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = shape.lp; f.Q.value = 0.5; node.connect(f); node = f; }
      if (shape.attack) {
        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(1, t + shape.attack);
        node.connect(g); node = g;
      }
      node.connect(out);
    } else fade.connect(out);
    src.start(t);
    if (def[4]) def[4](this, t, out); // extra synthesized layer (e.g. sub thump)
    return true;
  }

  // a gain that rises from silence over `fadeIn` s at t and falls back over
  // the last `fadeOut` s of a dur-long sound: no click at either edge
  edgeFade(t, dur, fadeIn, fadeOut) {
    const g = this.ctx.createGain();
    const end = t + Math.max(dur, fadeIn + fadeOut);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(1, t + fadeIn);
    g.gain.setValueAtTime(1, end - fadeOut);
    g.gain.linearRampToValueAtTime(0, end);
    return g;
  }

  loadAnnouncer() {
    this.voices = new Map();
    for (const name of ANNOUNCER) {
      fetch(`/sounds/announcer/${name}.mp3`)
        .then((r) => r.arrayBuffer())
        .then((b) => this.ctx.decodeAudioData(b))
        .then((buf) => this.voices.set(name, buf))
        .catch(() => {});
    }
  }

  // announcer line, with a short arena echo; a newer line cuts the last one
  announce(name) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const buf = this.voices?.get(name);
    if (!buf) return;
    try { this.voiceSrc?.stop(); } catch { /* already ended */ }
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const dry = this.ctx.createGain(); dry.gain.value = 1.1;
    const delay = this.ctx.createDelay(1); delay.delayTime.value = 0.13;
    const fb = this.ctx.createGain(); fb.gain.value = 0.28;
    const wet = this.ctx.createBiquadFilter(); wet.type = 'lowpass'; wet.frequency.value = 2200;
    const wg = this.ctx.createGain(); wg.gain.value = 0.35;
    src.connect(dry).connect(this.master);
    src.connect(delay).connect(wet).connect(wg).connect(this.master);
    wet.connect(fb).connect(delay);
    src.start(t);
    this.voiceSrc = src;
    // let the echo tail die, then drop the feedback loop
    src.onended = () => setTimeout(() => { try { fb.disconnect(); } catch { /* gone */ } }, 1500);
  }

  // The reverb bus: every send goes into verbIn, which feeds three
  // convolvers (generated impulses, made once) whose wet levels crossfade
  // with the listener's surroundings, and a flutter echo (a feedback delay)
  // for corridors. A convolver whose share is zero is unplugged after its
  // tail dies, so it costs nothing.
  buildReverbs() {
    const ctx = this.ctx;
    this.verbIn = ctx.createGain();
    this.verb = this.verbIn; // (the send target)
    this.verbOut = ctx.createGain();
    this.verbOut.connect(this.master);
    this.reverbs = {};
    for (const [name, [make, level]] of Object.entries(REVERBS)) {
      const conv = ctx.createConvolver();
      conv.buffer = make(this);
      const wet = ctx.createGain();
      wet.gain.value = CLASSIC_ENV.mix[name] * level;
      conv.connect(wet).connect(this.verbOut);
      const on = wet.gain.value > 0;
      if (on) this.verbIn.connect(conv);
      this.reverbs[name] = { conv, wet, level, on, offAt: 0 };
    }
    // corridor flutter: sound bouncing between two close walls
    const fl = { in: ctx.createGain(), delay: ctx.createDelay(0.1), lp: ctx.createBiquadFilter(), fb: ctx.createGain() };
    fl.in.gain.value = 0;
    fl.delay.delayTime.value = 0.03;
    fl.lp.type = 'lowpass'; fl.lp.frequency.value = 3500;
    fl.fb.gain.value = 0.5;
    this.verbIn.connect(fl.in).connect(fl.delay).connect(fl.lp).connect(this.verbOut);
    fl.lp.connect(fl.fb).connect(fl.delay);
    this.flutter = fl;
  }

  // A stereo reverb impulse secs long: per channel, white noise low-passed
  // by smooth(k) (k: 0..1 through the impulse; lower is darker), shaped by
  // sample(i, k, lp, rate) into the tail plus its early reflections
  stereoImpulse(secs, smooth, sample) {
    const rate = this.ctx.sampleRate, len = Math.floor(rate * secs);
    const buf = this.ctx.createBuffer(2, len, rate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const k = i / len;
        lp += (Math.random() * 2 - 1 - lp) * smooth(k);
        d[i] = sample(i, k, lp, rate);
      }
    }
    return buf;
  }

  // a small room / corridor: dense bright early reflections, a short tail
  makeRoomImpulse() {
    return this.stereoImpulse(0.45, (k) => 0.85 - k * 0.5, (i, k, lp, rate) => {
      const early = i < rate * 0.04 && Math.random() < 0.012 ? (Math.random() * 2 - 1) * Math.exp(-i / (rate * 0.025)) : 0;
      return (lp * Math.exp(-i / (rate * 0.075)) * 0.8 + early) * 0.6;
    });
  }

  // outdoors: nearly dry, a couple of far slaps off distant walls and a
  // faint wash (mono: it's quiet and cheap)
  makeOutdoorImpulse() {
    const rate = this.ctx.sampleRate, len = Math.floor(rate * 0.9);
    const buf = this.ctx.createBuffer(1, len, rate);
    const d = buf.getChannelData(0);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / rate;
      lp += (Math.random() * 2 - 1 - lp) * 0.25;
      d[i] = t > 0.06 ? lp * 0.05 * Math.exp(-(t - 0.06) / 0.22) : 0;
    }
    for (const [at, amp] of [[0.19, 0.4], [0.33, 0.22], [0.52, 0.12]]) {
      const s = Math.floor(at * rate), n = Math.floor(0.03 * rate);
      let f = 0;
      for (let i = 0; i < n && s + i < len; i++) {
        f += (Math.random() * 2 - 1 - f) * 0.2; // darkened: highs don't carry
        d[s + i] += f * amp * Math.exp(-i / (n * 0.3));
      }
    }
    return buf;
  }

  makeImpulse(secs) {
    // early reflections, then a smooth tail that loses its highs
    return this.stereoImpulse(secs, (k) => 0.5 - k * 0.42, (i, k, lp, rate) => {
      const early = i < rate * 0.08 && Math.random() < 0.004 ? (Math.random() * 2 - 1) * 0.8 : 0;
      return (lp * Math.pow(1 - k, 3.2) + early) * 0.6;
    });
  }

  // load an animal's voice clips (both takes of every line) once
  loadAnimal(head) {
    if (!this.ctx || !SPECIES[head] || SPECIES[head].synth) return;
    head = clipsOf(head);
    this.animalBufs = this.animalBufs || new Map();
    if (this.animalBufs.has(head)) return;
    const set = {};
    this.animalBufs.set(head, set);
    for (const kind of VOICE_KINDS) {
      set[kind] = [];
      for (const take of [0, 1]) {
        fetch(`/sounds/animals/${head}_${kind}_${take}.mp3`)
          .then((r) => r.arrayBuffer()).then((b) => this.ctx.decodeAudioData(b))
          .then((buf) => { clipEnvelope(buf); set[kind].push(buf); }).catch(() => {});
      }
    }
  }

  // how far open a beast's mouth is (0..1) for the voice line it's playing
  voiceMouth(id) {
    const m = this.mouths?.get(id);
    if (!m || !this.ctx) return 0;
    const i = Math.floor((this.ctx.currentTime - m.t0) * ENV_HZ * m.rate);
    if (i >= m.env.length) { this.mouths.delete(id); return 0; }
    return i < 0 ? 0 : m.env[i];
  }

  // an animal yelps / screams / grunts: species processing, a per-player
  // detune, and one voice at a time per player
  animal(head, kind, pos, { id = 0, gain = 1 } = {}) {
    if (!this.ctx || this.ctx.state !== 'running') return false;
    if (pos && !this.hears(pos)) return true; // (out of earshot: nothing to fall back to)
    const sp = SPECIES[head] || SPECIES.fox;
    if (sp.synth) return this.synthVoice(sp.synth, kind, pos, id, gain);
    this.loadAnimal(clipsOf(head));
    const bufs = this.animalBufs.get(clipsOf(head))?.[kind];
    if (!bufs || !bufs.length) return false;
    this.voicesById = this.voicesById || new Map();
    this.voiceAt = this.voiceAt || new Map();
    const t = this.ctx.currentTime;
    // one cry at a time per beast: a fresh pain sound isn't cut off and
    // restarted by the next hit (machinegun fire); deaths always play
    if (kind !== 'death' && t - (this.voiceAt.get(id) ?? -9) < 0.55) return true;
    this.voiceAt.set(id, t);
    const prev = this.voicesById.get(id);
    if (prev) {
      // cut short, but faded (a hard stop mid-wave clicks)
      prev.__fade.gain.cancelScheduledValues(t);
      prev.__fade.gain.setTargetAtTime(0, t, 0.004);
      try { prev.stop(t + 0.03); } catch { /* ended */ }
    }
    const src = this.ctx.createBufferSource();
    src.buffer = bufs[Math.floor(Math.random() * bufs.length)];
    const detune = 1 + ((((id * 37) % 11) - 5) * 0.012) + (Math.random() - 0.5) * 0.04;
    src.playbackRate.value = sp.rate * detune;
    // (the clips start and end mid-wave: faded in and out, no clicks)
    src.__fade = this.edgeFade(t, src.buffer.duration / src.playbackRate.value, 0.004, 0.015);
    src.connect(src.__fade);
    let node = src.__fade;
    if (sp.wobble) {
      const lfo = this.ctx.createOscillator(); lfo.frequency.value = sp.wobble[0];
      const lg = this.ctx.createGain(); lg.gain.value = sp.wobble[1] * sp.rate;
      lfo.connect(lg).connect(src.playbackRate); lfo.start(t); lfo.stop(t + 3);
    }
    if (sp.hp) { const f = this.ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = sp.hp; node.connect(f); node = f; }
    if (sp.low) { const f = this.ctx.createBiquadFilter(); f.type = 'lowshelf'; f.frequency.value = 250; f.gain.value = sp.low; node.connect(f); node = f; }
    if (sp.growl) {
      // parallel distortion with a fast amplitude flutter: gravel in the throat
      const sh = this.ctx.createWaveShaper();
      const c = new Float32Array(1024);
      for (let i = 0; i < c.length; i++) { const x = (i / 1023) * 2 - 1; c[i] = Math.tanh(x * (2 + sp.growl * 10)); }
      sh.curve = c;
      const flut = this.ctx.createGain(); flut.gain.value = 0.6;
      const lfo = this.ctx.createOscillator(); lfo.frequency.value = 38 + Math.random() * 10;
      const lg = this.ctx.createGain(); lg.gain.value = 0.4;
      lfo.connect(lg).connect(flut.gain); lfo.start(t); lfo.stop(t + 3);
      const wet = this.ctx.createGain(); wet.gain.value = sp.growl * 0.55;
      const mix = this.ctx.createGain();
      node.connect(mix);
      node.connect(sh).connect(flut).connect(wet).connect(mix);
      node = mix;
    }
    if (sp.trem) {
      const tg = this.ctx.createGain(); tg.gain.value = 1 - sp.trem[1] / 2;
      const lfo = this.ctx.createOscillator(); lfo.frequency.value = sp.trem[0];
      const lg = this.ctx.createGain(); lg.gain.value = sp.trem[1] / 2;
      lfo.connect(lg).connect(tg.gain); lfo.start(t); lfo.stop(t + 3);
      node.connect(tg); node = tg;
    }
    if (sp.lp) { const f = this.ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = sp.lp; node.connect(f); node = f; }
    // (kept moderate: pain on every fall or hit shouldn't dominate the mix)
    const vol = VOICE_VOL[kind] ?? VOICE_LEVEL;
    node.connect(this.out(pos, vol * gain, kind === 'death' ? 0.35 : 0.2, kind === 'jump' ? 'jump' : 'voice'));
    src.start(t);
    (this.mouths ||= new Map()).set(id, { env: clipEnvelope(src.buffer), rate: src.playbackRate.value, t0: t });
    this.voicesById.set(id, src);
    src.onended = () => { if (this.voicesById.get(id) === src) this.voicesById.delete(id); };
    return true;
  }

  // Voices without recordings, made on the spot. Fish: "blubb blubb", rising
  // bubble blips over a wet gurgle in the throat (death: a long sinking
  // gurgle). Hawk: a raspy "kee-eer" screech that falls away (death: a
  // long falling cry). Each player gets their own pitch.
  synthVoice(kind, what, pos, id, gain) {
    const ctx = this.ctx, t = ctx.currentTime;
    if (what !== 'death' && t - (this.voiceAt?.get(id) ?? -9) < 0.55) return true;
    (this.voiceAt = this.voiceAt || new Map()).set(id, t);
    (this.mouths ||= new Map()).set(id, { env: SYNTH_ENV[what] || SYNTH_ENV.pain, rate: 1, t0: t });
    const vol = VOICE_VOL[what] ?? VOICE_LEVEL;
    const out = this.out(pos, vol * gain, what === 'death' ? 0.35 : 0.2, what === 'jump' ? 'jump' : 'voice');
    const k = (1 + ((((id * 37) % 11) - 5) * 0.02)) * (0.97 + Math.random() * 0.06);
    if (kind === 'fish') {
      // a bubble: a sine that rises quickly as it pops
      const bubble = (at, f0, dur, g) => {
        const o = ctx.createOscillator(); o.type = 'sine';
        o.frequency.setValueAtTime(f0 * k, t + at); o.frequency.exponentialRampToValueAtTime(f0 * 2.3 * k, t + at + dur);
        const e = ctx.createGain(); this.env(e, t + at, 0.006, g, dur);
        o.connect(e).connect(out); o.start(t + at); o.stop(t + at + dur + 0.05);
      };
      // the gurgle: low noise with a fast wobble
      const gurgle = (at, dur, g, f = 380) => {
        const n = this.noiseSrc();
        const lp = ctx.createBiquadFilter(); lp.type = 'bandpass'; lp.frequency.value = f * k; lp.Q.value = 2.5;
        const tr = ctx.createGain(); tr.gain.value = 0.5;
        const lfo = ctx.createOscillator(); lfo.frequency.value = 18 + Math.random() * 8;
        const lg = ctx.createGain(); lg.gain.value = 0.5;
        lfo.connect(lg).connect(tr.gain); lfo.start(t + at); lfo.stop(t + at + dur + 0.05);
        const e = ctx.createGain(); this.env(e, t + at, 0.02, g, dur);
        n.connect(lp).connect(tr).connect(e).connect(out); n.start(t + at); n.stop(t + at + dur + 0.05);
      };
      if (what === 'jump') { bubble(0, 240, 0.07, 0.5); return true; }
      if (what === 'death') {
        gurgle(0, 1.1, 0.9, 320);
        let at = 0;
        for (let i = 0; i < 9; i++) { bubble(at, 260 - i * 16 + Math.random() * 40, 0.06 + Math.random() * 0.05, 0.55 - i * 0.04); at += 0.07 + Math.random() * 0.08; }
        bubble(at + 0.15, 130, 0.14, 0.6); // the last "blubb"
        return true;
      }
      // pain: "blubb blubb" (pain2, hurt worse: three, more gurgle)
      const n = what === 'pain2' ? 3 : 2;
      for (let i = 0; i < n; i++) bubble(i * 0.13, 190 + Math.random() * 40 - i * 15, 0.09, 0.7);
      gurgle(0, 0.18 + n * 0.08, what === 'pain2' ? 0.8 : 0.55);
      return true;
    }
    // hawk: a sawtooth screech through a nasal band, with a rasp
    const cry = (at, f0, fPeak, f1, dur, g) => {
      const o = ctx.createOscillator(); o.type = 'sawtooth';
      o.frequency.setValueAtTime(f0 * k, t + at);
      o.frequency.linearRampToValueAtTime(fPeak * k, t + at + dur * 0.25);
      o.frequency.exponentialRampToValueAtTime(f1 * k, t + at + dur);
      const vib = ctx.createOscillator(); vib.frequency.value = 28 + Math.random() * 8;
      const vg = ctx.createGain(); vg.gain.value = 35 * k;
      vib.connect(vg).connect(o.frequency); vib.start(t + at); vib.stop(t + at + dur + 0.05);
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 2600; bp.Q.value = 1.3;
      const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 700;
      const e = ctx.createGain(); this.env(e, t + at, 0.015, g, dur);
      o.connect(bp).connect(hp).connect(e).connect(out); o.start(t + at); o.stop(t + at + dur + 0.05);
      // breath / rasp
      const nz = this.noiseSrc();
      const nb = ctx.createBiquadFilter(); nb.type = 'bandpass'; nb.frequency.value = 3400; nb.Q.value = 2;
      const ne = ctx.createGain(); this.env(ne, t + at, 0.01, g * 0.35, dur * 0.8);
      nz.connect(nb).connect(ne).connect(out); nz.start(t + at); nz.stop(t + at + dur + 0.05);
    };
    if (what === 'jump') { cry(0, 1500, 1700, 1300, 0.08, 0.25); return true; }
    if (what === 'death') { cry(0, 1700, 2500, 800, 0.95, 0.6); cry(0.02, 850, 1250, 400, 0.9, 0.25); return true; }
    if (what === 'pain2') { cry(0, 1800, 2600, 1300, 0.38, 0.6); cry(0.42, 1700, 2200, 1100, 0.22, 0.4); return true; }
    cry(0, 1800, 2400, 1400, 0.28, 0.55); // "kee-eer"
    return true;
  }

  // per-category volumes; `self` scales sounds you make yourself
  setMix(mix) { this.mix = { ...this.mix, ...mix }; this.applyMix(); }
  applyMix() {
    const m = this.mix || {};
    if (!this.buses) return;
    this.buses.weapons.gain.value = m.weapons ?? 1;
    this.buses.jump.gain.value = m.jump ?? 1;
    this.buses.voice.gain.value = m.voice ?? 1;
    this.buses.music.gain.value = (m.music ?? 0.5) * 0.3;
    this.buses.ambient.gain.value = m.ambient ?? 0.5; // map ambience (ambience-audio.js); 0 silences it
    this.buses.voicechat.gain.value = m.voicechat ?? 1;
  }

  // ---- music (sounds/music/*.mp3, generated with ACE-Step in ComfyUI).
  // Streamed through an <audio> element into the music bus; switching
  // tracks crossfades.
  music(which) {
    if (!this.ctx) return;
    if (!which) {
      // silence: a quick fade, then the track is paused for good
      this.musicMode = null;
      this.musicGen = (this.musicGen || 0) + 1; // cancels tracks still starting up
      const old = this.musicTrack;
      this.musicTrack = null;
      if (old) this.stopTrack(old, 0.15, 500);
      return;
    }
    const lists = { menu: ['menu'], battle: ['battle1', 'battle2'] };
    const list = lists[which];
    if (!list || this.musicMode === which) return;
    this.musicMode = which;
    this.playTrack(list, Math.floor(Math.random() * list.length));
  }

  // a track whose play() the browser refused (no click on the page yet)
  // gets another go once there's been one (unlock)
  retryMusic() {
    const tr = this.musicTrack;
    if (tr && !tr.dead && tr.el.paused) tr.el.play().catch(() => {});
  }

  stopTrack(tr, tau, ms) {
    const g = tr.gain.gain, now = this.ctx.currentTime;
    g.cancelScheduledValues(now); // a pending fade-in must not undo the fade-out
    g.setValueAtTime(g.value, now);
    g.setTargetAtTime(0.0001, now, tau);
    tr.dead = true;
    // (out of the graph too: a connected media element source and its gain
    // stayed alive, element and all, for every track ever started)
    setTimeout(() => { tr.el.pause(); tr.el.removeAttribute('src'); tr.el.load(); tr.src.disconnect(); tr.gain.disconnect(); }, ms);
  }

  playTrack(list, i) {
    const t = this.ctx.currentTime;
    const old = this.musicTrack;
    if (old) this.stopTrack(old, 0.6, 3000);
    const gen = this.musicGen || 0;
    const el = new window.Audio(`/sounds/music/${list[i]}.mp3`);
    el.crossOrigin = 'anonymous';
    el.preload = 'auto';
    const src = this.ctx.createMediaElementSource(el);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.setTargetAtTime(1, t + 0.1, 0.8);
    src.connect(gain).connect(this.buses.music);
    // one track ends: the next in the list
    const mode = this.musicMode;
    const track = { el, src, gain, dead: false };
    el.onended = () => { if (this.musicMode === mode && !track.dead) this.playTrack(list, (i + 1) % list.length); };
    // if music was stopped while this was still starting, stop it now
    el.play().then(() => { if (track.dead || gen !== (this.musicGen || 0)) el.pause(); }).catch(() => {});
    this.musicTrack = track;
  }

  setVolume(v) {
    this.volume = v;
    if (this.master) this.master.gain.value = v;
    if (this.musicOut) this.musicOut.gain.value = v;
    if (this.jumpOut) this.jumpOut.gain.value = v;
  }

  setListener(pos, fwd, up = [0, 0, 1]) {
    this.listener.pos = pos;
    if (!this.ctx) return;
    // the ear moves at most AUDIO_HZ times a second: at hundreds of frames a
    // second every update would queue nine automation events for nothing
    const now = performance.now();
    if (now - (this.listenAt || 0) < 1000 / AUDIO_HZ) return;
    this.listenAt = now;
    const l = this.ctx.listener;
    const t = this.ctx.currentTime;
    // WebAudio is y-up; map game z-up (x,y,z) -> (x, z, -y)
    if (l.positionX) {
      l.positionX.setValueAtTime(pos[0], t); l.positionY.setValueAtTime(pos[2], t); l.positionZ.setValueAtTime(-pos[1], t);
      l.forwardX.setValueAtTime(fwd[0], t); l.forwardY.setValueAtTime(fwd[2], t); l.forwardZ.setValueAtTime(-fwd[1], t);
      l.upX.setValueAtTime(up[0], t); l.upY.setValueAtTime(up[2], t); l.upZ.setValueAtTime(-up[1], t);
    } else {
      l.setPosition(pos[0], pos[2], -pos[1]);
      l.setOrientation(fwd[0], fwd[2], -fwd[1], up[0], up[2], -up[1]);
    }
    this.envTick();
  }

  // ---- environmental audio

  // once a frame (from setListener): re-probe the surroundings a few times
  // a second, re-check looping sounds' occlusion at 8 Hz
  envTick() {
    if (!this.reverbs) return;
    const t0 = performance.now();
    this.envStats.frames++;
    this.inTick = true;
    this.occBudget = OCC_PER_FRAME;
    try {
      if (this.probe) this.probeStep();
      else if (t0 >= this.envAt) {
        this.envAt = t0 + ENV_EVERY;
        if (this.envOn && this.world && this.listener.pos) {
          // the rays are spread over a few frames (no spikes on big maps)
          this.probe = { world: this.world, pos: [...this.listener.pos], rays: this.rayBuf || (this.rayBuf = []), i: 0 };
          this.probeStep();
        } else this.updateEnvironment(CLASSIC_ENV);
      }
      if (t0 >= this.trackAt && this.tracked.size) { this.trackAt = t0 + TRACK_EVERY; this.updateTracked(); }
    } finally { this.inTick = false; }
    this.envStats.ms += performance.now() - t0;
  }

  probeStep() {
    const p = this.probe;
    const to = Math.min(ENV_RAYS.length, p.i + RAYS_PER_FRAME);
    const ok = probeEnvironment(p.world, p.pos, p.rays, p.i, to);
    this.envStats.traces += to - p.i;
    p.i = to;
    if (ok && to < ENV_RAYS.length) return;
    this.probe = null;
    this.envStats.probes++;
    // inside a wall (noclip, a glitch): keep what we had
    this.updateEnvironment(ok ? classifyEnvironment(p.rays) : this.envState);
  }

  // crossfade the reverbs to the listener's surroundings
  updateEnvironment(env) {
    if (!this.envOn) env = CLASSIC_ENV;
    this.envState = env;
    const t = this.ctx.currentTime, now = performance.now();
    for (const [name, r] of Object.entries(this.reverbs)) {
      const target = env.mix[name] * r.level;
      r.wet.gain.setTargetAtTime(target, t, 0.35);
      if (target > 0.002) {
        r.offAt = 0;
        if (!r.on) { this.verbIn.connect(r.conv); r.on = true; }
      } else if (r.on) {
        // unplug once it has faded and its tail has died
        if (!r.offAt) r.offAt = now + 3000;
        else if (now > r.offAt) { try { this.verbIn.disconnect(r.conv); } catch { /* not connected */ } r.on = false; r.offAt = 0; }
      }
    }
    const fl = env === CLASSIC_ENV ? { delay: 0.03, gain: 0 } : flutterFor(env);
    this.flutter.delay.delayTime.setTargetAtTime(fl.delay, t, 0.1);
    this.flutter.in.gain.setTargetAtTime(fl.gain, t, 0.3);
  }

  // How hidden a sound at pos is from the listener (0 in view .. 1 deep
  // behind walls; audio-env.js). Cached per 48-unit cell for 100 ms, so a
  // machinegun's stream of shots traces once.
  occlusion(pos) {
    if (!this.envOn || !this.world || !pos) return 0;
    const L = this.listener.pos;
    if (!L) return 0;
    const key = `${Math.round(pos[0] / 48)},${Math.round(pos[1] / 48)},${Math.round(pos[2] / 48)}`;
    const now = performance.now();
    const c = this.occCache.get(key);
    if (c && now - c.t < OCC_CACHE_MS && Math.abs(c.l0 - L[0]) + Math.abs(c.l1 - L[1]) + Math.abs(c.l2 - L[2]) < 32) {
      this.envStats.occCached++;
      return c.occ;
    }
    // a burst of new sources in one frame: past the budget, reuse an old
    // answer for the spot, else one straight trace (in view or not)
    if (this.occBudget-- <= 0) {
      this.envStats.occCached++;
      if (c) return c.occ;
      const tr = this.world.trace(L, pos, undefined, undefined, null, -1, MASK_SHOT);
      this.envStats.traces++;
      return (1 - tr.fraction) * Math.hypot(pos[0] - L[0], pos[1] - L[1], pos[2] - L[2]) > 24 && !tr.startsolid ? 0.8 : 0;
    }
    const r = occlusionAt(this.world, L, pos);
    this.envStats.occ++;
    this.envStats.traces += r.traces;
    if (!this.inTick) this.envStats.ms += performance.now() - now; // (envTick times itself)
    if (this.occCache.size > 300) this.occCache.clear();
    this.occCache.set(key, { t: now, l0: L[0], l1: L[1], l2: L[2], occ: r.occ });
    this.lastOcc = { pos, occ: r.occ }; // (for debugging)
    return r.occ;
  }

  // looping sources: follow them as they move and the listener does
  updateTracked() {
    const t = this.ctx.currentTime, L = this.listener.pos;
    const on = this.envOn;
    const wall = performance.now();
    for (const g of this.tracked) {
      const o = g.__occ;
      // a moving source that stopped being updated (left without a stop)
      if (o.seen && wall - o.seen > 2000) { this.tracked.delete(g); continue; }
      // nothing moved (a speaker on the wall, the listener standing still)
      const p = o.pos, m = o.at;
      if (m && m[6] === on && Math.abs(m[0] - p[0]) + Math.abs(m[1] - p[1]) + Math.abs(m[2] - p[2]) + Math.abs(m[3] - L[0]) + Math.abs(m[4] - L[1]) + Math.abs(m[5] - L[2]) < 16) continue;
      o.at = [p[0], p[1], p[2], L[0], L[1], L[2], on];
      const dist = Math.hypot(o.pos[0] - L[0], o.pos[1] - L[1], o.pos[2] - L[2]);
      const occ = on ? this.occlusion(o.pos) : 0;
      const P = occlusionParams(occ);
      o.lp.frequency.setTargetAtTime(Math.min(airLowpass(dist), P.lp), t, 0.08);
      o.dry.gain.setTargetAtTime(P.gain, t, 0.08);
      if (o.send) o.send.gain.setTargetAtTime(on ? reverbSend(o.verb, dist, occ) : o.verb * (1 + Math.min(1.5, dist / 1500)), t, 0.1);
      o.occ = occ;
    }
  }

  // a tracked source moved (lightning, missiles)
  track(out, pos) { if (out?.__occ) { out.__occ.pos = pos; out.__occ.seen = performance.now(); } }
  untrack(out) { if (out) this.tracked.delete(out); }

  // output node: positional if pos given, else direct. track: a looping
  // source (untrack it when it stops) whose occlusion is kept up to date
  out(pos, gain = 1, verb = 0.18, cat = this.cat || 'fx', track = false) {
    const g = this.ctx.createGain();
    // no position = a sound you make yourself
    g.gain.value = gain * (pos ? 1 : (this.mix?.self ?? 1)) * (this.amb ?? 1);
    const bus = this.buses?.[cat] || this.master;
    // some of everything goes to the reverb (distant sounds more, hidden
    // ones more still: they're heard mostly by what bounces around)
    let dist = 0;
    if (pos) {
      const l = this.listener.pos;
      dist = Math.hypot(pos[0] - l[0], pos[1] - l[1], pos[2] - l[2]);
    }
    const env = this.envOn;
    const occ = pos && env ? this.occlusion(pos) : 0;
    let send = null;
    if (this.verb && verb > 0) {
      send = this.ctx.createGain();
      send.gain.value = env ? reverbSend(verb, dist, occ) : verb * (1 + Math.min(1.5, dist / 1500));
      g.connect(send).connect(this.verb);
    }
    if (pos) {
      // air absorbs the highs of far away sounds; walls take far more
      // (from the information sounds: only some highs, CUE_OCC)
      let P = occlusionParams(occ);
      if (this.cue && occ > 0) P = { ...P, gain: Math.max(P.gain, CUE_OCC.gain), lp: Math.max(P.lp, CUE_OCC.lp) };
      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = Math.min(airLowpass(dist), P.lp);
      g.connect(lp);
      let node = lp;
      if (occ > 0 || track) {
        const dry = this.ctx.createGain();
        dry.gain.value = P.gain;
        lp.connect(dry);
        node = dry;
        if (track) { g.__occ = { pos, lp, dry, send, verb, occ }; this.tracked.add(g); }
      }
      return this.pan(pos, node, g, bus);
    }
    g.connect(bus);
    return g;
  }

  // HRTF panner from node to the master bus; `returned` is what callers
  // connect their sources to (it remembers the panner for moving sounds)
  pan(pos, node, returned, bus = this.master) {
    const p = this.ctx.createPanner();
    p.panningModel = 'HRTF';
    // Q3's falloff: full volume close by, linear to nothing at SOUND_RANGE
    p.distanceModel = 'linear';
    p.refDistance = SOUND_FULLVOLUME;
    p.rolloffFactor = 1;
    p.maxDistance = SOUND_RANGE;
    if (p.positionX) { p.positionX.value = pos[0]; p.positionY.value = pos[2]; p.positionZ.value = -pos[1]; }
    else p.setPosition(pos[0], pos[2], -pos[1]);
    node.connect(p).connect(bus);
    returned.__panner = p;
    return returned;
  }

  // ---- layers for heavy impacts
  // a sine sliding from f0 down (or up) to f1 over dur (not started)
  sweep(t, f0, f1, dur) {
    const o = this.ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    return o;
  }
  // sub-bass drop: the chest-thump under weapons and explosions
  thump(t, out, f0, f1, dur, gain = 1) {
    const o = this.sweep(t, f0, f1, dur);
    const g = this.ctx.createGain(); this.env(g, t, 0.002, gain, dur);
    o.connect(g).connect(out); o.start(t); o.stop(t + dur + 0.05);
  }
  // the plasma bolt's body: a quick low thup and a bright electric zap
  plasmaBody(t, out) {
    this.thump(t, out, 330, 115, 0.09, 0.55);
    const o = this.ctx.createOscillator(); o.type = 'sawtooth';
    o.frequency.setValueAtTime(1500, t); o.frequency.exponentialRampToValueAtTime(420, t + 0.06);
    const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1100; f.Q.value = 1.6;
    const g = this.ctx.createGain(); this.env(g, t, 0.001, 0.22, 0.06);
    o.connect(f).connect(g).connect(out); o.start(t); o.stop(t + 0.09);
  }
  // bright transient at the very start: what makes a shot "snap"
  crack(t, out, dur = 0.03, gain = 1, freq = 2500) {
    const n = this.noiseSrc();
    const f = this.ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = freq;
    const g = this.ctx.createGain(); this.env(g, t, 0.0008, gain, dur);
    n.connect(f).connect(g).connect(out); n.start(t); n.stop(t + dur + 0.02);
  }
  // scattered crackles: debris and shrapnel after a blast
  debris(t, out, count, start, span, gain = 0.4) {
    for (let i = 0; i < count; i++) {
      const at = t + start + Math.random() * span;
      const n = this.noiseSrc();
      const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 800 + Math.random() * 3500; f.Q.value = 3;
      const g = this.ctx.createGain(); this.env(g, at, 0.001, gain * (0.4 + Math.random() * 0.6), 0.02 + Math.random() * 0.05);
      n.connect(f).connect(g).connect(out); n.start(at); n.stop(at + 0.1);
    }
  }

  // ---- small synth voices for the pickup / powerup sounds
  // a tone gliding f0 -> f1, struck at t + at and dying away over dur
  tone(out, t, type, f0, f1, at, dur, gain) {
    const o = this.ctx.createOscillator(); o.type = type;
    o.frequency.setValueAtTime(f0, t + at);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + at + dur);
    const g = this.ctx.createGain(); this.env(g, t + at, 0.004, gain, dur);
    o.connect(g).connect(out); o.start(t + at); o.stop(t + at + dur + 0.05);
  }
  // filtered noise, its filter gliding freq -> f1
  hiss(out, t, type, freq, q, at, dur, gain, f1 = freq) {
    const n = this.noiseSrc();
    const f = this.ctx.createBiquadFilter(); f.type = type; f.Q.value = q;
    f.frequency.setValueAtTime(freq, t + at);
    if (f1 !== freq) f.frequency.exponentialRampToValueAtTime(f1, t + at + dur);
    const g = this.ctx.createGain(); this.env(g, t + at, 0.002, gain, dur);
    n.connect(f).connect(g).connect(out); n.start(t + at); n.stop(t + at + dur + 0.05);
  }
  // struck metal: a plate's inharmonic partials, the high ones dying first
  metal(out, t, at, f, dur, gain) {
    [[1, 1], [2.32, 0.6], [4.25, 0.35], [6.63, 0.2]].forEach(([m, k], i) =>
      this.tone(out, t, 'sine', f * m, f * m * 0.998, at, dur / (1 + i * 0.7), gain * k));
  }

  noiseSrc() {
    const s = this.ctx.createBufferSource();
    s.buffer = this.noise;
    s.loop = true;
    s.loopStart = Math.random();
    return s;
  }

  // attack: a straight line up from silence (an exponential ramp from near
  // zero stays flat, then jumps in its last fraction of a millisecond: a
  // click); decay: exponential, as a struck thing dies away
  env(g, t, a, peak, d) {
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(peak, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
  }

  // could you hear a sound from pos? In range, and from a place your own
  // can see into (this.audible: the map's PVS, set by the game)
  hears(pos) { return inEarshot(this.listener?.pos, pos, this.audible); }

  play(name, pos = null, opts = {}) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    // (opts.far: a global sound, like Q3's powerup pickups: heard everywhere)
    if (pos && !opts.far && !this.hears(pos)) return;
    // the same sound from (about) the same place right after it just
    // played is skipped: no machine-gun stacks of hits, pains, bounces
    const gap = SOUND_GAP[name] ?? 0.03;
    const key = pos ? `${name}|${Math.round(pos[0] / 96)},${Math.round(pos[1] / 96)},${Math.round(pos[2] / 96)}` : name;
    const now = this.ctx.currentTime;
    this.lastPlayed = this.lastPlayed || new Map();
    if (now - (this.lastPlayed.get(key) ?? -9) < gap) return;
    // Q3 mixed a fixed number of channels: in a big fight far-away sounds
    // make way instead of piling up voices (each one is a little node graph)
    if (pos && this.listener?.pos) {
      const ends = this.voiceEnds || (this.voiceEnds = new Float64Array(48));
      let active = 0;
      for (let i = 0; i < ends.length; i++) if (ends[i] > now) active++;
      const L = this.listener.pos;
      const far = Math.hypot(pos[0] - L[0], pos[1] - L[1], pos[2] - L[2]) > 700;
      if (active >= ends.length || (far && active >= 24)) return;
      ends[this.voiceCursor = ((this.voiceCursor || 0) + 1) % ends.length] = now + 0.5;
    }
    this.lastPlayed.set(key, now);
    if (this.lastPlayed.size > 400) this.lastPlayed.clear();
    this.cat = CATEGORY[name] || 'fx';
    this.cue = CUES.has(name);
    // opts.amb scales everything this sound builds (the menu's faint
    // background battle plays at a fraction of full volume)
    this.amb = opts.amb ?? 1;
    try {
      if (this.sample(name, pos, opts)) return;
      const fn = this['s_' + name];
      if (fn) fn.call(this, this.ctx.currentTime, pos, opts);
    } finally { this.cat = null; this.amb = 1; this.cue = false; }
  }

  // ------------------------------------------------ sounds

  s_shotgun(t, pos) {
    const out = this.out(pos, 1.0, 0.3);
    this.crack(t, out, 0.04, 1.4, 1200);
    this.thump(t, out, 95, 36, 0.32, 1.6);
    const n = this.noiseSrc();
    const f = this.ctx.createBiquadFilter(); f.type = 'lowpass';
    f.frequency.setValueAtTime(5000, t); f.frequency.exponentialRampToValueAtTime(300, t + 0.35);
    const g = this.ctx.createGain(); this.env(g, t, 0.003, 1.2, 0.4);
    n.connect(f).connect(g).connect(out); n.start(t, Math.random()); n.stop(t + 0.5);
    const o = this.ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(140, t); o.frequency.exponentialRampToValueAtTime(40, t + 0.2);
    const og = this.ctx.createGain(); this.env(og, t, 0.002, 0.9, 0.22);
    o.connect(og).connect(out); o.start(t); o.stop(t + 0.3);
    // pump click
    const c = this.noiseSrc(); const cf = this.ctx.createBiquadFilter(); cf.type = 'bandpass'; cf.frequency.value = 2500; cf.Q.value = 4;
    const cg = this.ctx.createGain(); this.env(cg, t + 0.45, 0.002, 0.3, 0.05);
    c.connect(cf).connect(cg).connect(out); c.start(t + 0.44); c.stop(t + 0.6);
  }

  // Powerups all start with the same deep boom (you know it's a powerup),
  // then each has a voice of its own: quad a dark rising roar, haste a
  // whoosh and a quick run up, battlesuit a metal hum and a hiss of
  // pressure, regen a heartbeat into a warm chord, invisibility a glassy
  // fall that fades out, flight a rush of air and wingbeats.
  s_powerup(t, pos, { kind = 'quad', far = false } = {}) {
    // (someone else's: a global sound, heard anywhere, a little quieter)
    const out = this.out(null, far ? 0.25 : 0.35);
    const ctx = this.ctx;
    const tone = (type, f0, f1, at, dur, gain) => this.tone(out, t, type, f0, f1, at, dur, gain);
    const hiss = (type, freq, q, at, dur, gain, f1 = freq) => this.hiss(out, t, type, freq, q, at, dur, gain, f1);
    this.thump(t, out, 95, 38, 0.55, 1.1);
    switch (kind) {
      case 'quad': {
        for (const d of [0, 0.8]) {
          const o = ctx.createOscillator(); o.type = 'sawtooth';
          o.frequency.setValueAtTime(55 + d, t); o.frequency.exponentialRampToValueAtTime(110 + d, t + 0.9);
          const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 4;
          lp.frequency.setValueAtTime(180, t); lp.frequency.exponentialRampToValueAtTime(1600, t + 0.8);
          const g = ctx.createGain(); this.env(g, t, 0.08, 0.45, 1.0);
          o.connect(lp).connect(g).connect(out); o.start(t); o.stop(t + 1.2);
        }
        tone('square', 220, 440, 0.25, 0.7, 0.08);
        break;
      }
      case 'haste':
        hiss('bandpass', 400, 2, 0, 0.4, 0.5, 6000);
        [523, 659, 784, 1047, 1319, 1568].forEach((f, i) => tone('triangle', f, f, 0.05 + i * 0.035, 0.14, 0.2));
        break;
      case 'battlesuit':
        this.metal(out, t, 0, 196, 1.3, 0.3);
        tone('square', 98, 98, 0, 0.9, 0.06);
        hiss('lowpass', 5000, 1, 0.15, 0.7, 0.3, 1200);
        break;
      case 'regen':
        for (const at of [0, 0.2]) this.thump(t + at, out, 75, 40, 0.16, 0.9);
        [392, 494, 587, 784].forEach((f) => tone('sine', f, f, 0.35, 0.8, 0.12));
        break;
      case 'invis':
        [[2093, 1047], [1568, 784], [2637, 1319]].forEach(([a, b], i) => tone('sine', a, b, i * 0.08, 1.0, 0.12));
        hiss('highpass', 6000, 1, 0, 0.9, 0.18, 2500);
        break;
      case 'flight':
        hiss('bandpass', 300, 1.5, 0, 0.8, 0.5, 2500);
        for (const at of [0.1, 0.32, 0.54]) hiss('lowpass', 700, 1, at, 0.12, 0.6);
        tone('sine', 300, 900, 0.1, 0.7, 0.15);
        break;
      default:
        [1, 1.5, 2].forEach((m, i) => tone('triangle', 196 * m, 196 * m, i * 0.07, 0.8, 0.15));
    }
  }

  s_quad_fire(t) {
    const out = this.out(null, 0.25);
    const o = this.ctx.createOscillator(); o.type = 'sawtooth';
    o.frequency.setValueAtTime(70, t); o.frequency.exponentialRampToValueAtTime(40, t + 0.25);
    const g = this.ctx.createGain(); this.env(g, t, 0.005, 0.8, 0.25);
    o.connect(g).connect(out); o.start(t); o.stop(t + 0.3);
  }

  s_powerup_warn(t) {
    const out = this.out(null, 0.2);
    const o = this.ctx.createOscillator(); o.type = 'sine'; o.frequency.value = 660;
    const g = this.ctx.createGain(); this.env(g, t, 0.005, 0.5, 0.12);
    o.connect(g).connect(out); o.start(t); o.stop(t + 0.15);
  }

  s_powerup_end(t) {
    const out = this.out(null, 0.3);
    const o = this.ctx.createOscillator(); o.type = 'triangle';
    o.frequency.setValueAtTime(440, t); o.frequency.exponentialRampToValueAtTime(110, t + 0.5);
    const g = this.ctx.createGain(); this.env(g, t, 0.01, 0.6, 0.5);
    o.connect(g).connect(out); o.start(t); o.stop(t + 0.6);
  }

  s_regen(t) {
    const out = this.out(null, 0.12);
    const o = this.ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(520, t); o.frequency.exponentialRampToValueAtTime(780, t + 0.12);
    const g = this.ctx.createGain(); this.env(g, t, 0.005, 0.5, 0.15);
    o.connect(g).connect(out); o.start(t); o.stop(t + 0.2);
  }

  s_plasma_hit(t, pos) {
    const out = this.out(pos, 0.4);
    const n = this.noiseSrc(); const f = this.ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 1800;
    const g = this.ctx.createGain(); this.env(g, t, 0.002, 0.6, 0.08);
    n.connect(f).connect(g).connect(out); n.start(t); n.stop(t + 0.1);
  }

  s_plasma(t, pos) {
    const out = this.out(pos, 0.45);
    const o = this.ctx.createOscillator(); o.type = 'square';
    o.frequency.setValueAtTime(900, t); o.frequency.exponentialRampToValueAtTime(260, t + 0.09);
    const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1200; f.Q.value = 2;
    const g = this.ctx.createGain(); this.env(g, t, 0.002, 0.8, 0.09);
    o.connect(f).connect(g).connect(out); o.start(t); o.stop(t + 0.12);
  }

  s_bfg(t, pos) {
    const out = this.out(pos, 1.0);
    const o = this.ctx.createOscillator(); o.type = 'sawtooth';
    o.frequency.setValueAtTime(70, t); o.frequency.exponentialRampToValueAtTime(420, t + 0.25);
    const f = this.ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 1500;
    const g = this.ctx.createGain(); this.env(g, t, 0.01, 0.9, 0.35);
    o.connect(f).connect(g).connect(out); o.start(t); o.stop(t + 0.4);
    const n = this.noiseSrc(); const nf = this.ctx.createBiquadFilter(); nf.type = 'bandpass'; nf.frequency.value = 600;
    const ng = this.ctx.createGain(); this.env(ng, t, 0.01, 0.6, 0.3);
    n.connect(nf).connect(ng).connect(out); n.start(t); n.stop(t + 0.35);
  }

  // (the chainsaw's engine is a loop: saw(); a swing at nothing is silent)
  s_gauntlet() {}

  // the chainsaw biting: a grinding snarl through meat and bone, a deep
  // thump under it and splinters flying off
  s_gauntlet_hit(t, pos) {
    const out = this.out(pos, 0.9, 0.2);
    const n = this.noiseSrc();
    const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 2.5;
    f.frequency.setValueAtTime(1400, t); f.frequency.exponentialRampToValueAtTime(420, t + 0.3);
    const sh = this.ctx.createWaveShaper(); sh.curve = this.sawCurve();
    const g = this.ctx.createGain(); this.env(g, t, 0.003, 1.0, 0.32);
    n.connect(f).connect(sh).connect(g).connect(out); n.start(t); n.stop(t + 0.4);
    this.thump(t, out, 95, 38, 0.3, 1.2);
    this.debris(t, out, 7, 0.02, 0.25, 0.5);
  }

  // soft clipping for the engine: a two-stroke's raw, buzzing edge
  sawCurve() {
    if (!this._sawCurve) {
      const c = new Float32Array(1024);
      for (let i = 0; i < c.length; i++) { const x = (i / 1023) * 2 - 1; c[i] = Math.tanh(x * 4.5); }
      this._sawCurve = c;
    }
    return this._sawCurve;
  }

  // A chainsaw's engine, one loop per saw (key: 'me' or a player id), kept
  // alive by calling this every frame while the saw is out. Idle: a low,
  // lumpy two-stroke putter. rev: it screams up into a heavy, bassy roar
  // with the chain rattling on top, and winds back down when let go. Not
  // called for a while (or on: false): it dies away and is freed.
  saw(key, pos, on, rev) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    this.saws ||= new Map();
    let s = this.saws.get(key);
    if (on && pos && !this.hears(pos)) on = false;
    if (!on) { if (s) this.stopSaw(key, s); return; }
    const ctx = this.ctx, t = ctx.currentTime;
    if (!s) {
      const out = this.out(pos, 0.0001, 0.15, 'weapons', !!pos);
      // engine: two detuned saws and a sub an octave down, driven hard, then
      // a lowpass that opens up with the revs
      const o1 = ctx.createOscillator(); o1.type = 'sawtooth';
      const o2 = ctx.createOscillator(); o2.type = 'square';
      const sub = ctx.createOscillator(); sub.type = 'sine';
      const pre = ctx.createGain(); pre.gain.value = 0.5;
      const sh = ctx.createWaveShaper(); sh.curve = this.sawCurve();
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 3;
      // the putter: each firing stroke a thump (amplitude modulation)
      const amp = ctx.createGain();
      const lfo = ctx.createOscillator(); lfo.type = 'square';
      const depth = ctx.createGain();
      lfo.connect(depth).connect(amp.gain);
      o1.connect(pre); o2.connect(pre);
      pre.connect(sh).connect(lp).connect(amp);
      const subG = ctx.createGain(); subG.gain.value = 0.7;
      sub.connect(subG).connect(amp);
      // the chain: a metallic rattle that only comes in with the revs
      const n = this.noiseSrc();
      const nf = ctx.createBiquadFilter(); nf.type = 'bandpass'; nf.frequency.value = 2600; nf.Q.value = 1.4;
      const chain = ctx.createGain(); chain.gain.value = 0;
      n.connect(nf).connect(chain).connect(out);
      amp.connect(out);
      for (const nd of [o1, o2, sub, lfo, n]) nd.start(t);
      s = { out, o1, o2, sub, lp, amp, lfo, depth, chain, nodes: [o1, o2, sub, lfo, n], level: key === 'me' ? 0.5 : 0.8, rev: null };
      this.saws.set(key, s);
      this.sawTick ||= setInterval(() => this.sawSweep(), 250);
    }
    s.seen = performance.now();
    if (s.rev !== !!rev) {
      // revving up is quick, winding down slower
      s.rev = !!rev;
      const k = rev ? 0.06 : 0.22;
      const f = rev ? 86 : 38;
      s.o1.frequency.setTargetAtTime(f, t, k);
      s.o2.frequency.setTargetAtTime(f * 1.012, t, k);
      s.sub.frequency.setTargetAtTime(f / 2, t, k);
      s.lfo.frequency.setTargetAtTime(rev ? f / 2 : 13, t, k);
      s.depth.gain.setTargetAtTime(rev ? 0.18 : 0.45, t, k);
      s.amp.gain.setTargetAtTime(rev ? 0.8 : 0.55, t, k);
      s.lp.frequency.setTargetAtTime(rev ? 2600 : 520, t, k);
      s.chain.gain.setTargetAtTime(rev ? 0.35 : 0, t, k);
      s.out.gain.setTargetAtTime(s.level * (rev ? 1 : 0.45), t, k);
    }
    if (pos) {
      const p = s.out.__panner;
      if (p?.positionX) { p.positionX.value = pos[0]; p.positionY.value = pos[2]; p.positionZ.value = -pos[1]; }
      this.track(s.out, pos);
    }
  }

  stopSaw(key, s) {
    const t = this.ctx.currentTime;
    s.out.gain.setTargetAtTime(0.0001, t, 0.12);
    s.o1.frequency.setTargetAtTime(20, t, 0.3);
    for (const nd of s.nodes) nd.stop(t + 0.7);
    this.untrack(s.out);
    this.saws.delete(key);
  }

  // saws nobody has kept alive (their owner gone, out of sight) die away
  sawSweep() {
    const now = performance.now();
    for (const [key, s] of this.saws) if (now - s.seen > 1200) this.stopSaw(key, s); // (slow frames mustn't kill it)
    if (!this.saws.size) { clearInterval(this.sawTick); this.sawTick = null; }
  }

  s_mg(t, pos) {
    const out = this.out(pos, 0.55, 0.12);
    this.crack(t, out, 0.018, 0.9, 3000);
    this.thump(t, out, 120, 55, 0.07, 0.7);
    const n = this.noiseSrc();
    const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1400 + Math.random() * 300; f.Q.value = 0.9;
    const g = this.ctx.createGain(); this.env(g, t, 0.001, 1.0, 0.07);
    n.connect(f).connect(g).connect(out); n.start(t); n.stop(t + 0.1);
    const o = this.ctx.createOscillator(); o.type = 'square';
    o.frequency.setValueAtTime(180, t); o.frequency.exponentialRampToValueAtTime(60, t + 0.05);
    const og = this.ctx.createGain(); this.env(og, t, 0.001, 0.4, 0.05);
    o.connect(og).connect(out); o.start(t); o.stop(t + 0.08);
  }

  s_grenade_fire(t, pos) {
    const out = this.out(pos, 0.8, 0.2);
    this.thump(t, out, 110, 45, 0.18, 1.0);
    const o = this.ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(220, t); o.frequency.exponentialRampToValueAtTime(70, t + 0.15);
    const g = this.ctx.createGain(); this.env(g, t, 0.002, 1.0, 0.18);
    o.connect(g).connect(out); o.start(t); o.stop(t + 0.25);
    const n = this.noiseSrc(); const f = this.ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 900;
    const ng = this.ctx.createGain(); this.env(ng, t, 0.002, 0.7, 0.15);
    n.connect(f).connect(ng).connect(out); n.start(t); n.stop(t + 0.2);
  }

  s_bounce(t, pos) {
    const out = this.out(pos, 0.35);
    const o = this.ctx.createOscillator(); o.type = 'triangle';
    o.frequency.setValueAtTime(600 + Math.random() * 200, t); o.frequency.exponentialRampToValueAtTime(300, t + 0.06);
    const g = this.ctx.createGain(); this.env(g, t, 0.001, 0.6, 0.07);
    o.connect(g).connect(out); o.start(t); o.stop(t + 0.1);
  }

  s_rail(t, pos) {
    const out = this.out(pos, 0.9, 0.35);
    this.crack(t, out, 0.05, 1.2, 3500);
    this.thump(t, out, 75, 28, 0.55, 1.5);
    const o = this.ctx.createOscillator(); o.type = 'sawtooth';
    o.frequency.setValueAtTime(1600, t); o.frequency.exponentialRampToValueAtTime(90, t + 0.5);
    const f = this.ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.setValueAtTime(6000, t); f.frequency.exponentialRampToValueAtTime(400, t + 0.6);
    const g = this.ctx.createGain(); this.env(g, t, 0.003, 0.8, 0.6);
    o.connect(f).connect(g).connect(out); o.start(t); o.stop(t + 0.7);
    const n = this.noiseSrc(); const nf = this.ctx.createBiquadFilter(); nf.type = 'highpass'; nf.frequency.value = 2500;
    const ng = this.ctx.createGain(); this.env(ng, t, 0.002, 0.6, 0.35);
    n.connect(nf).connect(ng).connect(out); n.start(t); n.stop(t + 0.4);
    // charge-up hum while it reloads
    const h = this.ctx.createOscillator(); h.type = 'sine';
    h.frequency.setValueAtTime(120, t + 0.3); h.frequency.linearRampToValueAtTime(420, t + 1.4);
    const hg = this.ctx.createGain(); hg.gain.setValueAtTime(0.0001, t); hg.gain.linearRampToValueAtTime(0.08, t + 0.5); hg.gain.linearRampToValueAtTime(0.0001, t + 1.45);
    h.connect(hg).connect(out); h.start(t + 0.3); h.stop(t + 1.5);
  }

  // the rocket leaving the tube: a low push and a rising rush of air
  rocketWhoosh(t, out) {
    this.thump(t, out, 85, 40, 0.3, 0.9);
    const n = this.noiseSrc();
    const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 0.9;
    f.frequency.setValueAtTime(260, t); f.frequency.exponentialRampToValueAtTime(900, t + 0.35);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.55, t + 0.06);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
    n.connect(f).connect(g).connect(out); n.start(t); n.stop(t + 0.55);
  }

  // Rockets in flight: a fluttering jet roar with a rumble under it that
  // follows each rocket, pitched up while it comes at you and down as it
  // goes away. Called every frame per rocket; missileStop when it's gone.
  missileLoop(key, pos) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    if (!this.missileLoops) this.missileLoops = new Map();
    const now = this.ctx.currentTime;
    const l = this.listener.pos;
    const dist = Math.hypot(pos[0] - l[0], pos[1] - l[1], pos[2] - l[2]);
    let m = this.missileLoops.get(key);
    if (!m) {
      if (this.missileLoops.size >= 8) return; // plenty of roar already
      const out = this.out(pos, 0.0001, 0.15, 'weapons', true);
      const jet = this.noiseSrc();
      const bp = this.ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 700; bp.Q.value = 0.8;
      const flutter = this.ctx.createGain(); flutter.gain.value = 0.65;
      const lfo = this.ctx.createOscillator(); lfo.frequency.value = 11 + Math.random() * 5;
      const lg = this.ctx.createGain(); lg.gain.value = 0.3;
      lfo.connect(lg).connect(flutter.gain);
      jet.connect(bp).connect(flutter).connect(out);
      const rumble = this.noiseSrc();
      const lp = this.ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 170;
      const rg = this.ctx.createGain(); rg.gain.value = 1.3;
      rumble.connect(lp).connect(rg).connect(out);
      const hum = this.ctx.createOscillator(); hum.type = 'sawtooth'; hum.frequency.value = 58;
      const hl = this.ctx.createBiquadFilter(); hl.type = 'lowpass'; hl.frequency.value = 260;
      const hg = this.ctx.createGain(); hg.gain.value = 0.12;
      hum.connect(hl).connect(hg).connect(out);
      for (const s of [jet, rumble, lfo, hum]) s.start(now);
      out.gain.setTargetAtTime(0.42, now, 0.06);
      m = { out, bp, hum, nodes: [jet, rumble, lfo, hum], dist, t: now };
      this.missileLoops.set(key, m);
    }
    // (followed at most AUDIO_HZ times a second, as the ear: setListener)
    if (now - m.t < 1 / AUDIO_HZ) { m.seen = performance.now(); return; }
    // Doppler from how fast the distance changes
    const dt = Math.max(1 / 240, now - m.t);
    const closing = (m.dist - dist) / dt;
    const k = Math.max(0.72, Math.min(1.4, 1 + closing / 1800));
    m.bp.frequency.setTargetAtTime(700 * k, now, 0.03);
    m.hum.frequency.setTargetAtTime(58 * k, now, 0.03);
    m.dist = dist; m.t = now; m.seen = performance.now();
    const p = m.out.__panner;
    if (p?.positionX) { p.positionX.value = pos[0]; p.positionY.value = pos[2]; p.positionZ.value = -pos[1]; }
    this.track(m.out, pos);
  }

  missileStop(key) {
    const m = this.missileLoops?.get(key);
    if (!m) return;
    const t = this.ctx.currentTime;
    m.out.gain.setTargetAtTime(0.0001, t, 0.04);
    for (const n of m.nodes) n.stop(t + 0.3);
    this.missileLoops.delete(key);
    this.untrack(m.out);
  }

  // Every loop a match keeps going, stopped (leaving mid-fight: the sweeps
  // that end them run from the match's frames, so a rocket in flight, a
  // lightning beam, a revving saw or a BFG charge went on in the menu)
  stopLoops() {
    if (!this.ctx) return;
    for (const k of [...(this.missileLoops?.keys() || [])]) this.missileStop(k);
    for (const id of [...this.lgLoops.keys()]) this.lightning(id, false);
    for (const [k, s] of [...(this.saws || [])]) this.stopSaw(k, s);
    this.bfgCharge(null);
  }

  // loops whose rocket stopped being reported (cleared without a stop)
  missileSweep() {
    if (!this.missileLoops) return;
    const now = performance.now();
    for (const [k, m] of this.missileLoops) if (now - m.seen > 300) this.missileStop(k);
  }

  s_rocket_fire(t, pos) {
    const out = this.out(pos, 0.9, 0.25);
    this.thump(t, out, 130, 42, 0.28, 1.3);
    this.crack(t, out, 0.02, 0.6, 1500);
    const n = this.noiseSrc();
    const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 1.2;
    f.frequency.setValueAtTime(400, t); f.frequency.exponentialRampToValueAtTime(2200, t + 0.25);
    const g = this.ctx.createGain(); this.env(g, t, 0.01, 1.0, 0.45);
    n.connect(f).connect(g).connect(out); n.start(t); n.stop(t + 0.6);
    const o = this.ctx.createOscillator(); o.type = 'triangle';
    o.frequency.setValueAtTime(90, t); o.frequency.exponentialRampToValueAtTime(50, t + 0.3);
    const og = this.ctx.createGain(); this.env(og, t, 0.005, 0.6, 0.3);
    o.connect(og).connect(out); o.start(t); o.stop(t + 0.4);
  }

  s_explode(t, pos) {
    const out = this.out(pos, 1.6, 0.45);
    this.crack(t, out, 0.035, 1.3, 1800);
    this.thump(t, out, 95, 24, 0.9, 2.2);
    this.thump(t, out, 180, 55, 0.25, 0.9);
    this.debris(t, out, 10, 0.12, 0.9, 0.35);
    const n = this.noiseSrc();
    const f = this.ctx.createBiquadFilter(); f.type = 'lowpass';
    f.frequency.setValueAtTime(3000, t); f.frequency.exponentialRampToValueAtTime(120, t + 1.0);
    const g = this.ctx.createGain(); this.env(g, t, 0.005, 1.4, 1.1);
    n.connect(f).connect(g).connect(out); n.start(t); n.stop(t + 1.3);
    const o = this.ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(110, t); o.frequency.exponentialRampToValueAtTime(28, t + 0.6);
    const og = this.ctx.createGain(); this.env(og, t, 0.004, 1.5, 0.7);
    o.connect(og).connect(out); o.start(t); o.stop(t + 0.8);
  }

  s_hit(t, pos, { dmg = 10 } = {}) {
    // Q3-style hit beep: higher pitch for smaller hits
    const out = this.out(null, 0.35);
    const o = this.ctx.createOscillator(); o.type = 'square';
    o.frequency.value = dmg >= 75 ? 520 : dmg >= 50 ? 700 : dmg >= 25 ? 880 : 1100;
    const g = this.ctx.createGain(); this.env(g, t, 0.002, 0.5, 0.09);
    o.connect(g).connect(out); o.start(t); o.stop(t + 0.12);
  }

  s_pain(t, pos, { pitch = 1 } = {}) {
    const out = this.out(pos, 0.32);
    const o = this.ctx.createOscillator(); o.type = 'sawtooth';
    o.frequency.setValueAtTime(420 * pitch, t); o.frequency.exponentialRampToValueAtTime(180 * pitch, t + 0.2);
    const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 900; f.Q.value = 2;
    const g = this.ctx.createGain(); this.env(g, t, 0.01, 0.7, 0.2);
    o.connect(f).connect(g).connect(out); o.start(t); o.stop(t + 0.3);
  }

  s_death(t, pos, { pitch = 1 } = {}) {
    const out = this.out(pos, 0.45);
    const o = this.ctx.createOscillator(); o.type = 'sawtooth';
    o.frequency.setValueAtTime(500 * pitch, t); o.frequency.exponentialRampToValueAtTime(90 * pitch, t + 0.7);
    const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 800; f.Q.value = 1.5;
    const g = this.ctx.createGain(); this.env(g, t, 0.01, 0.9, 0.7);
    o.connect(f).connect(g).connect(out); o.start(t); o.stop(t + 0.8);
  }

  s_gib(t, pos) {
    const out = this.out(pos, 1.0, 0.35);
    this.thump(t, out, 80, 30, 0.35, 1.4);
    this.debris(t, out, 8, 0.05, 0.6, 0.5);
    for (let i = 0; i < 5; i++) {
      const n = this.noiseSrc();
      const f = this.ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 600 + Math.random() * 600;
      const g = this.ctx.createGain(); this.env(g, t + i * 0.05, 0.003, 0.8, 0.12);
      n.connect(f).connect(g).connect(out); n.start(t + i * 0.05); n.stop(t + i * 0.05 + 0.2);
    }
  }

  // A footstep: a padded thump and a short muffled scuff (enough mid
  // range to hear which way it came from, no hiss). weight: 0.7 light
  // (rabbit) .. 1.4 heavy (bear); fades out by ~1000 units.
  // Footsteps by what's underfoot (render/surfaces.js): stone scuffs, tile
  // clicks, metal rings, grates rattle, wood knocks hollow, sand and snow
  // crunch, ice clinks, flesh squelches, shallow liquid splashes.
  s_step(t, pos, { weight = 1, surf = 'stone', slimy = false } = {}) {
    // (others' steps carry: Q3's falloff, out to 1330 units, is the panner's)
    const out = this.out(pos, pos ? 0.9 : 0.25, 0);
    const k = (0.9 + Math.random() * 0.2) / weight;
    const ctx = this.ctx;
    const burst = (type, freq, q, at, dur, g) => {
      const n = this.noiseSrc();
      const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
      const e = ctx.createGain(); this.env(e, t + at, 0.002, g, dur);
      n.connect(f).connect(e).connect(out); n.start(t + at); n.stop(t + at + dur + 0.03);
    };
    const ring = (freq, at, dur, g) => {
      const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = freq;
      const e = ctx.createGain(); this.env(e, t + at, 0.002, g, dur);
      o.connect(e).connect(out); o.start(t + at); o.stop(t + at + dur + 0.03);
    };
    if (slimy) {
      // a fish's wet feet: a squelch, a sticky smack and a little bubble
      // pop on top of whatever the floor sounds like
      burst('lowpass', 520 * k, 3, 0, 0.11, 0.7);
      burst('bandpass', 1500 * k, 4, 0.012, 0.035, 0.35);
      const o = ctx.createOscillator(); o.type = 'sine';
      o.frequency.setValueAtTime(260 * k, t + 0.03); o.frequency.exponentialRampToValueAtTime(620 * k, t + 0.08);
      const e = ctx.createGain(); this.env(e, t + 0.03, 0.004, 0.22, 0.05);
      o.connect(e).connect(out); o.start(t + 0.03); o.stop(t + 0.12);
    }
    switch (surf) {
      case 'metal':
        this.softThump(t, out, 170 * k, 80 * k, 0.04 * weight, 0.6);
        burst('bandpass', 1900 * k, 7, 0, 0.05, 0.5);
        ring(640 * k * (0.97 + Math.random() * 0.06), 0, 0.16, 0.07);
        ring(1410 * k, 0, 0.1, 0.04);
        return;
      case 'grate':
        this.softThump(t, out, 140 * k, 60 * k, 0.05 * weight, 0.5);
        for (let i = 0; i < 3; i++) burst('bandpass', (2600 + Math.random() * 1600) * k, 10, i * 0.018 + Math.random() * 0.01, 0.015, 0.45);
        burst('bandpass', 420 * k, 5, 0, 0.09, 0.35);
        return;
      case 'wood':
        this.softThump(t, out, 190 * k, 95 * k, 0.06 * weight, 0.9);
        burst('bandpass', 380 * k, 3, 0, 0.07, 0.6);
        ring(230 * k, 0, 0.08, 0.1);
        return;
      case 'sand':
        this.softThump(t, out, 110 * k, 60 * k, 0.04 * weight, 0.4);
        for (let i = 0; i < 4; i++) burst('bandpass', (900 + Math.random() * 900) * k, 0.8, i * 0.014, 0.03, 0.3);
        return;
      case 'snow':
        this.softThump(t, out, 120 * k, 60 * k, 0.04 * weight, 0.4);
        for (let i = 0; i < 5; i++) burst('highpass', (2500 + Math.random() * 2500) * k, 1, i * 0.012, 0.02, 0.28);
        return;
      case 'ice':
        this.softThump(t, out, 160 * k, 80 * k, 0.03 * weight, 0.5);
        burst('bandpass', 4200 * k, 9, 0, 0.025, 0.5);
        ring(2900 * k, 0, 0.09, 0.04);
        return;
      case 'tile':
        this.softThump(t, out, 160 * k, 75 * k, 0.04 * weight, 0.7);
        burst('bandpass', 2500 * k, 2.5, 0, 0.03, 0.55);
        return;
      case 'flesh':
        burst('lowpass', 600 * k, 2, 0, 0.1, 0.6);
        { const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(220 * k, t); o.frequency.exponentialRampToValueAtTime(110 * k, t + 0.1);
          const e = ctx.createGain(); this.env(e, t, 0.005, 0.35, 0.1); o.connect(e).connect(out); o.start(t); o.stop(t + 0.15); }
        return;
      case 'splash':
        burst('bandpass', 1100 * k, 1, 0, 0.12, 0.6);
        burst('highpass', 3000, 1, 0.02, 0.06, 0.25);
        this.softThump(t, out, 120 * k, 60 * k, 0.05 * weight, 0.3);
        return;
    }
    // stone (and everything else): a soft thump and a gritty scuff
    burst('highpass', 3200, 1, 0, 0.012, 0.15);
    this.softThump(t, out, 150 * k, 70 * k, 0.045 * weight, 0.8);
    const n = this.noiseSrc();
    const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 700 * k; f.Q.value = 0.9;
    const lp = this.ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1600;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.45, t + 0.006);
    g.gain.setTargetAtTime(0, t + 0.006, 0.018);
    n.connect(f).connect(lp).connect(g).connect(out); n.start(t); n.stop(t + 0.12);
  }

  // push-off: just a soft, bassy thud (no tone, no hiss)
  // The push off: a low thud (felt on big speakers), its octave (what small
  // speakers and headsets actually play: the ear fills in the fundamental)
  // and a soft muffled scuff of the feet. Soft attacks: no click.
  s_jump(t, pos) {
    const out = this.out(pos, pos ? 0.6 : 0.42, 0);
    this.softThump(t, out, 95, 50, 0.11, 0.9);
    this.softThump(t, out, 190, 100, 0.08, 0.7); // (its low-pass halves 190 Hz)
    const n = this.noiseSrc();
    const f = this.ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 420; f.Q.value = 0.6;
    const g = this.ctx.createGain(); this.env(g, t, 0.006, 0.3, 0.05);
    n.connect(f).connect(g).connect(out); n.start(t, Math.random()); n.stop(t + 0.12);
  }

  // A click-free bass thud: a sine that fades in over a few ms (an instant
  // start is a click) and dies away smoothly, low-passed so nothing but
  // the thump gets through.
  softThump(t, out, f0, f1, dur, gain = 1) {
    const o = this.sweep(t, f0, f1, dur);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.008);
    g.gain.setTargetAtTime(0, t + 0.008, dur / 3);
    const lp = this.ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 200; lp.Q.value = 0.5;
    o.connect(g).connect(lp).connect(out);
    o.start(t); o.stop(t + 0.008 + dur * 2.5);
  }

  s_land(t, pos, { hard = false } = {}) {
    const out = this.out(pos, hard ? 0.36 : 0.2, 0); // (hard: a fall; kept from booming)
    this.softThump(t, out, hard ? 85 : 100, hard ? 34 : 48, hard ? 0.22 : 0.1, hard ? 1.2 : 0.6);
    // a muffled body-thump, only low end
    const n = this.noiseSrc();
    const f = this.ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = hard ? 220 : 180;
    const g = this.ctx.createGain(); this.env(g, t, 0.012, hard ? 0.7 : 0.35, hard ? 0.14 : 0.07);
    n.connect(f).connect(g).connect(out); n.start(t); n.stop(t + 0.2);
  }

  // the intro's narrator (sounds/intro/<name>.mp3), dry and upfront
  loadNarration(names) {
    this.narration = this.narration || new Map();
    return Promise.all(names.map((n) => this.narration.has(n) ? null : fetch(`/sounds/intro/${n}.mp3`)
      .then((r) => r.arrayBuffer()).then((b) => this.ctx.decodeAudioData(b))
      .then((buf) => this.narration.set(n, buf)).catch(() => {})));
  }

  narrate(name) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const buf = this.narration?.get(name);
    if (!buf) return;
    try { this.narratorSrc?.stop(); } catch { /* ended */ }
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const g = this.ctx.createGain(); g.gain.value = 1.25;
    src.connect(g).connect(this.buses?.voice || this.master);
    src.start();
    this.narratorSrc = src;
  }

  // a stadium crowd roaring up
  s_crowd(t) {
    const out = this.out(null, 0.5, 0.4);
    for (const [lo, hi, gain] of [[300, 900, 0.8], [900, 2600, 0.45]]) {
      const n = this.noiseSrc();
      const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = Math.sqrt(lo * hi); f.Q.value = 0.7;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(gain, t + 1.2);
      g.gain.setValueAtTime(gain, t + 3.2);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 5.5);
      const lfo = this.ctx.createOscillator(); lfo.frequency.value = 3 + Math.random() * 2;
      const lg = this.ctx.createGain(); lg.gain.value = gain * 0.25;
      lfo.connect(lg).connect(g.gain);
      n.connect(f).connect(g).connect(out); n.start(t); n.stop(t + 5.6); lfo.start(t); lfo.stop(t + 5.6);
    }
  }

  // your flag was stolen: a two-tone alarm
  s_flag_alarm(t) {
    const out = this.out(null, 0.32, 0.25);
    for (let i = 0; i < 4; i++) {
      const o = this.ctx.createOscillator(); o.type = 'square';
      o.frequency.value = i % 2 ? 620 : 880;
      const f = this.ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 2400;
      const g = this.ctx.createGain(); this.env(g, t + i * 0.19, 0.01, 0.5, 0.17);
      o.connect(f).connect(g).connect(out); o.start(t + i * 0.19); o.stop(t + i * 0.19 + 0.2);
    }
  }

  // a capture: party horn and a sparkly rise
  s_capture(t) {
    const out = this.out(null, 0.4, 0.3);
    [523, 659, 784, 1047].forEach((f0, i) => {
      const o = this.ctx.createOscillator(); o.type = 'triangle'; o.frequency.value = f0;
      const g = this.ctx.createGain(); this.env(g, t + i * 0.09, 0.01, 0.45, 0.35);
      o.connect(g).connect(out); o.start(t + i * 0.09); o.stop(t + i * 0.09 + 0.45);
    });
    const n = this.noiseSrc(); const f = this.ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 5000;
    const g = this.ctx.createGain(); this.env(g, t, 0.05, 0.25, 0.8);
    n.connect(f).connect(g).connect(out); n.start(t); n.stop(t + 1);
  }

  // the victory stage's crowd (render/victory.js): a swell of "yaaay!"s
  // (buzzy voices through an "ah" formant, sliding up), a roar of noise
  // behind them, a whistle and a patter of claps; opts.n: how many cheer
  s_crowd_cheer(t, pos, { n = 4 } = {}) {
    const ctx = this.ctx, out = this.out(null, 0.22, 0.35);
    const voices = Math.min(6, Math.max(2, n));
    for (let i = 0; i < voices; i++) {
      const at = t + Math.random() * 0.25, dur = 0.7 + Math.random() * 0.5, f0 = 190 + Math.random() * 230;
      const o = ctx.createOscillator(); o.type = 'sawtooth';
      o.frequency.setValueAtTime(f0, at); o.frequency.linearRampToValueAtTime(f0 * 1.45, at + dur * 0.35);
      o.frequency.exponentialRampToValueAtTime(f0 * 1.1, at + dur);
      const vib = ctx.createOscillator(); vib.frequency.value = 5 + Math.random() * 2;
      const vg = ctx.createGain(); vg.gain.value = f0 * 0.03;
      vib.connect(vg).connect(o.frequency);
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 850 + Math.random() * 250; bp.Q.value = 3;
      const g = ctx.createGain(); this.env(g, at, 0.08, 0.28, dur);
      o.connect(bp).connect(g).connect(out);
      o.start(at); o.stop(at + dur + 0.1); vib.start(at); vib.stop(at + dur + 0.1);
    }
    const roar = this.noiseSrc(); const rf = ctx.createBiquadFilter(); rf.type = 'bandpass'; rf.frequency.value = 1100; rf.Q.value = 0.8;
    const rg = ctx.createGain(); this.env(rg, t, 0.25, 0.3, 1.3);
    roar.connect(rf).connect(rg).connect(out); roar.start(t); roar.stop(t + 1.7);
    // a wolf whistle
    const w = ctx.createOscillator(); w.type = 'sine';
    const wt = t + 0.2;
    w.frequency.setValueAtTime(1500, wt); w.frequency.exponentialRampToValueAtTime(2900, wt + 0.18);
    w.frequency.setValueAtTime(1800, wt + 0.3); w.frequency.exponentialRampToValueAtTime(1200, wt + 0.6);
    const wg = ctx.createGain(); this.env(wg, wt, 0.03, 0.12, 0.6);
    w.connect(wg).connect(out); w.start(wt); w.stop(wt + 0.7);
    // claps: short bright noise bursts
    for (let i = 0; i < 10; i++) {
      const at = t + 0.1 + Math.random() * 1.1;
      const c = this.noiseSrc(); const cf = ctx.createBiquadFilter(); cf.type = 'bandpass'; cf.frequency.value = 1800 + Math.random() * 900; cf.Q.value = 1.2;
      const cg = ctx.createGain(); this.env(cg, at, 0.002, 0.35, 0.05);
      c.connect(cf).connect(cg).connect(out); c.start(at); c.stop(at + 0.08);
    }
  }

  // a cartoon sob: "boo-hoo-hoo", three wobbling falling syllables through
  // an "oo" formant, then a wet sniffly gasp; opts.pitch varies the crier
  s_sob(t, pos, { pitch = 1 } = {}) {
    const ctx = this.ctx, out = this.out(null, 0.3, 0.3);
    [0, 0.26, 0.46].forEach((at, i) => {
      const dur = i ? 0.17 : 0.24, f0 = (i ? 330 : 380) * pitch;
      const o = ctx.createOscillator(); o.type = 'triangle';
      o.frequency.setValueAtTime(f0, t + at); o.frequency.exponentialRampToValueAtTime(f0 * 0.72, t + at + dur);
      const vib = ctx.createOscillator(); vib.frequency.value = 9;
      const vg = ctx.createGain(); vg.gain.value = f0 * 0.05;
      vib.connect(vg).connect(o.frequency);
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 900; lp.Q.value = 4;
      const g = ctx.createGain(); this.env(g, t + at, 0.02, 0.6, dur);
      o.connect(lp).connect(g).connect(out);
      o.start(t + at); o.stop(t + at + dur + 0.05); vib.start(t + at); vib.stop(t + at + dur + 0.05);
    });
    // the gasp in: breathy noise rising
    const n = this.noiseSrc(); const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 3;
    f.frequency.setValueAtTime(900, t + 0.72); f.frequency.exponentialRampToValueAtTime(2600, t + 0.95);
    const g = ctx.createGain(); this.env(g, t + 0.72, 0.1, 0.25, 0.15);
    n.connect(f).connect(g).connect(out); n.start(t + 0.72); n.stop(t + 1.0);
  }

  // Doors, plats and buttons (shared/movers.js), quiet and positional:
  //  door    a clunk and a gritty slide for the move; a thud when it stops
  //  plat    a low motor hum that swells for the ride; a clank at the end
  //  button  a sharp double click as it goes in
  // opts: kind, stop (the move ended), dur (seconds the move takes)
  s_mover(t, pos, { kind = 'door', stop = false, dur = 1 } = {}) {
    const ctx = this.ctx;
    const out = this.out(pos, 0.32, 0.25);
    const noise = (type, freq, q, a, peak, d, at = t) => {
      const n = this.noiseSrc(); const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
      const g = ctx.createGain(); this.env(g, at, a, peak, d);
      n.connect(f).connect(g).connect(out); n.start(at); n.stop(at + a + d + 0.05);
    };
    if (kind === 'button') {
      this.crack(t, out, 0.006, 0.7, 2200);
      this.crack(t + 0.045, out, 0.008, 0.5, 1600);
      this.thump(t, out, 260, 140, 0.04, 0.35);
      return;
    }
    if (stop) {
      this.thump(t, out, kind === 'plat' ? 110 : 85, 42, 0.16, 0.8);
      noise('bandpass', kind === 'plat' ? 1100 : 500, 4, 0.002, 0.45, 0.12);
      return;
    }
    const len = Math.max(0.25, Math.min(kind === 'plat' ? 3 : 1.6, dur));
    if (kind === 'plat') {
      // the motor: a buzzy fundamental under a lowpass, rising a little
      const o = ctx.createOscillator(); o.type = 'sawtooth';
      o.frequency.setValueAtTime(52, t); o.frequency.linearRampToValueAtTime(64, t + len);
      const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 320;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.5, t + 0.12);
      g.gain.setValueAtTime(0.5, t + len - 0.1); g.gain.exponentialRampToValueAtTime(0.0001, t + len);
      o.connect(f).connect(g).connect(out); o.start(t); o.stop(t + len + 0.05);
      this.thump(t, out, 140, 70, 0.08, 0.5);
      return;
    }
    // door: clunk, then the slide
    this.thump(t, out, 120, 55, 0.09, 0.7);
    const n = this.noiseSrc(); const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 380; f.Q.value = 1.2;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.35, t + 0.06);
    g.gain.setValueAtTime(0.35, t + len - 0.12); g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    n.connect(f).connect(g).connect(out); n.start(t); n.stop(t + len + 0.05);
  }

  // launch pad: a deep whoomp sweeping up in the bass, a muffled rush of air
  s_jumppad(t, pos) {
    const out = this.out(pos, 0.55, 0.1);
    const o = this.ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(48, t); o.frequency.exponentialRampToValueAtTime(130, t + 0.28);
    const g = this.ctx.createGain(); this.env(g, t, 0.01, 0.9, 0.3);
    o.connect(g).connect(out); o.start(t); o.stop(t + 0.36);
    this.thump(t, out, 90, 40, 0.12, 0.7);
    const n = this.noiseSrc(); const f = this.ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 320;
    const ng = this.ctx.createGain(); this.env(ng, t, 0.02, 0.5, 0.28);
    n.connect(f).connect(ng).connect(out); n.start(t); n.stop(t + 0.35);
  }

  // Pickups, one voice per kind (like Q3's w_pkup / am_pkup / ar*_pkup /
  // n_health / m_health), so you can tell what someone took by ear:
  //  weapon        gear being handled and reloaded: mag out, mag in, bolt
  //  ammo          a light box clack
  //  armor_shard   a tiny rattle
  //  armor         plates and buckles rattling, settling with a clank;
  //                heavier and longer for red
  //  health        liquid: bubbles blooping up and a gulp (more for 25 / 50)
  //  mega          big glugging bubbles and a rising shimmer
  //  item          (anything else) a short blip
  // pos: somebody else's pickup, heard where it happened
  s_pickup(t, pos, { kind = 'item', heavy = false } = {}) {
    const ctx = this.ctx;
    const out = this.out(pos, pos ? 0.8 : 0.3, 0.12);
    const tone = (type, f0, f1, at, dur, gain) => this.tone(out, t, type, f0, f1, at, dur, gain);
    const noise = (type, freq, q, at, dur, gain, f1 = freq) => this.hiss(out, t, type, freq, q, at, dur, gain, f1);
    const metal = (at, f, dur, gain) => this.metal(out, t, at, f, dur, gain);
    // a chime: notes struck one after another, each with a soft octave
    const chime = (notes, step, dur, gain, at = 0) => notes.forEach((f, i) => {
      tone('triangle', f, f, at + i * step, dur, gain);
      tone('sine', f * 2, f * 2, at + i * step, dur * 0.6, gain * 0.3);
    });
    const rnd = (a, b) => a + Math.random() * (b - a);
    // a bubble: a sine whose pitch shoots up as it pops (the "bloop")
    const bubble = (at, f, dur = 0.07, gain = 0.3) => tone('sine', f, f * rnd(2.2, 3), at, dur, gain);
    // a rattle: loose metal ticking against itself, thinning out
    const rattle = (at, count, span, lo, hi, gain) => {
      for (let i = 0; i < count; i++) {
        const k = i / count;
        noise('bandpass', rnd(lo, hi), 12, at + span * (k + rnd(-0.3, 0.3) / count), rnd(0.012, 0.022), gain * (1 - k * 0.6));
      }
    };
    switch (kind) {
      case 'weapon':
        // picked up and made ready: a handling thump, the magazine slid out
        // and clicked home, the bolt pulled back and let go
        noise('lowpass', 500, 1, 0, 0.07, 0.7);
        this.thump(t, out, 120, 70, 0.08, 0.5);
        noise('bandpass', 900, 3, 0.05, 0.08, 0.35, 2200);
        noise('bandpass', 2800, 9, 0.17, 0.025, 1.0);
        this.thump(t + 0.17, out, 240, 110, 0.06, 0.6);
        noise('bandpass', 1400, 4, 0.27, 0.07, 0.4, 3600);
        noise('bandpass', 1900, 4, 0.37, 0.04, 1.1);
        this.thump(t + 0.37, out, 160, 55, 0.14, 0.9);
        tone('triangle', 1250, 1240, 0.37, 0.12, 0.06);
        break;
      case 'ammo':
        noise('bandpass', 1500, 3, 0, 0.04, 0.8);
        this.thump(t, out, 260, 120, 0.06, 0.5);
        noise('bandpass', 2400, 5, 0.05, 0.03, 0.6);
        rattle(0.08, 4, 0.08, 3000, 5000, 0.35); // rounds shifting in the box
        break;
      // Each family has its own signature, so you can tell them apart by
      // ear: armor is struck metal (a ring, no tune), health a rising chime
      // over a little liquid, powerups (s_powerup) a deep boom and a voice
      // of their own.
      case 'armor_shard':
        // a light, high ting
        metal(0, 1900, 0.35, 0.4);
        rattle(0.02, 3, 0.08, 4500, 7000, 0.3);
        break;
      case 'armor': {
        // combat (yellow): one solid clank and a ring; heavy (red): two
        // deeper ones and a long ring, like a breastplate dropped on
        const hits = heavy ? [0, 0.13] : [0];
        for (const at of hits) {
          noise('bandpass', heavy ? 650 : 900, 3, at, 0.06, heavy ? 0.7 : 1.0);
          this.thump(t + at, out, heavy ? 140 : 190, 55, heavy ? 0.22 : 0.14, heavy ? 0.7 : 0.75);
        }
        metal(0.01, heavy ? 380 : 560, heavy ? 1.1 : 0.7, 0.22);
        if (heavy) metal(0.14, 285, 1.2, 0.18);
        rattle(0.05, heavy ? 8 : 6, heavy ? 0.3 : 0.2, 2400, 5000, 0.35); // buckles settling
        break;
      }
      case 'health_small':
        // +5: a quick high two-note blip
        chime([1047, 1568], 0.06, 0.12, 0.2);
        bubble(0, rnd(700, 800), 0.05, 0.12);
        break;
      case 'health': case 'health_large': {
        // +25: three notes up; +50: four, lower and fuller
        const big = kind === 'health_large';
        chime(big ? [392, 494, 587, 784] : [523, 659, 784], 0.065, big ? 0.3 : 0.22, big ? 0.24 : 0.2);
        for (let i = 0; i < (big ? 4 : 2); i++) bubble(rnd(0, 0.15), rnd(300, 520), rnd(0.05, 0.08), 0.12);
        if (big) tone('sine', 196, 196, 0, 0.35, 0.18);
        break;
      }
      case 'mega': {
        // a long sweep up a whole chord over a deep swell, ending in sparkle
        this.thump(t, out, 110, 45, 0.4, 0.8);
        chime([262, 330, 392, 523, 659, 784, 1047], 0.055, 0.5, 0.2);
        const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = 131;
        const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 2;
        lp.frequency.setValueAtTime(200, t); lp.frequency.exponentialRampToValueAtTime(2200, t + 0.5);
        const g = ctx.createGain(); this.env(g, t, 0.15, 0.2, 0.7);
        o.connect(lp).connect(g).connect(out); o.start(t); o.stop(t + 1);
        [1568, 2093, 2637].forEach((f, i) => tone('sine', f, f * 1.01, 0.42 + i * 0.05, 0.4, 0.07));
        for (let i = 0; i < 3; i++) bubble(rnd(0, 0.2), rnd(160, 320), 0.1, 0.15);
        break;
      }
      default:
        tone('triangle', 523, 659, 0, 0.12, 0.35);
    }
  }

  // the BFG charging: a hum that climbs and thickens (p 0..1), null stops it
  bfgCharge(p) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const t = this.ctx.currentTime;
    if (p == null) {
      if (this.charge) {
        const c = this.charge;
        this.charge = null;
        c.g.gain.setTargetAtTime(0, t, 0.03);
        setTimeout(() => { try { c.o1.stop(); c.o2.stop(); c.lfo.stop(); } catch { /* stopped */ } }, 200);
      }
      return;
    }
    if (!this.charge) {
      const out = this.out(null, 1, 0.1, 'weapons');
      const g = this.ctx.createGain(); g.gain.value = 0;
      const o1 = this.ctx.createOscillator(); o1.type = 'sawtooth';
      const o2 = this.ctx.createOscillator(); o2.type = 'square';
      const lp = this.ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 6;
      // a wobble that speeds up as it fills
      const lfo = this.ctx.createOscillator(); const lg = this.ctx.createGain(); lg.gain.value = 0.35;
      const trem = this.ctx.createGain(); trem.gain.value = 0.65;
      lfo.connect(lg).connect(trem.gain);
      o1.connect(lp); o2.connect(lp); lp.connect(trem).connect(g).connect(out);
      o1.start(); o2.start(); lfo.start();
      this.charge = { g, o1, o2, lp, lfo };
    }
    const c = this.charge;
    c.o1.frequency.setTargetAtTime(70 + p * 260, t, 0.02);
    c.o2.frequency.setTargetAtTime(141 + p * 523, t, 0.02);
    c.lp.frequency.setTargetAtTime(400 + p * 2600, t, 0.02);
    c.lfo.frequency.setTargetAtTime(4 + p * 22, t, 0.02);
    c.g.gain.setTargetAtTime(0.05 + p * 0.12, t, 0.02);
  }

  // a BFG ball's lightning striking someone
  s_bfg_zap(t, pos) {
    const out = this.out(pos, pos ? 0.6 : 0.35, 0.2, 'weapons');
    this.crack(t, out, 0.05, 0.9, 2000);
    const o = this.ctx.createOscillator(); o.type = 'sawtooth';
    o.frequency.setValueAtTime(1800, t); o.frequency.exponentialRampToValueAtTime(300, t + 0.08);
    const g = this.ctx.createGain(); this.env(g, t, 0.002, 0.18, 0.08);
    o.connect(g).connect(out); o.start(t); o.stop(t + 0.12);
  }

  s_switch(t) {
    const out = this.out(null, 0.2);
    const n = this.noiseSrc(); const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1800; f.Q.value = 5;
    const g = this.ctx.createGain(); this.env(g, t, 0.002, 0.8, 0.05);
    n.connect(f).connect(g).connect(out); n.start(t); n.stop(t + 0.1);
  }

  s_noammo(t) {
    const out = this.out(null, 0.2);
    const o = this.ctx.createOscillator(); o.type = 'square'; o.frequency.value = 180;
    const g = this.ctx.createGain(); this.env(g, t, 0.002, 0.4, 0.04);
    o.connect(g).connect(out); o.start(t); o.stop(t + 0.08);
  }

  s_frag(t) {
    const out = this.out(null, 0.25);
    [660, 880, 1320].forEach((fq, i) => {
      const o = this.ctx.createOscillator(); o.type = 'triangle'; o.frequency.value = fq;
      const g = this.ctx.createGain(); this.env(g, t + i * 0.07, 0.005, 0.6, 0.18);
      o.connect(g).connect(out); o.start(t + i * 0.07); o.stop(t + i * 0.07 + 0.3);
    });
  }

  // A powerup came back (Q3's poweruprespawn, heard everywhere): a high,
  // bright rising chime with a shimmer and a ringing top note
  s_powerup_spawn(t) {
    const ctx = this.ctx, out = this.out(null, 0.32, 0.45);
    const notes = [1318.5, 1760, 2637, 3520];
    notes.forEach((f, i) => {
      const at = t + i * 0.07, dur = i === notes.length - 1 ? 1.3 : 0.35;
      for (const [type, mul, g] of [['sine', 1, 0.5], ['triangle', 2.002, 0.12]]) {
        const o = ctx.createOscillator(); o.type = type; o.frequency.value = f * mul;
        const e = ctx.createGain(); this.env(e, at, 0.004, g, dur);
        o.connect(e).connect(out); o.start(at); o.stop(at + dur + 0.05);
      }
    });
    // shimmer on the last note and a sprinkle of sparkle
    const top = t + 0.21;
    const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = 5274;
    const tr = ctx.createGain(); tr.gain.value = 0.5;
    const lfo = ctx.createOscillator(); lfo.frequency.value = 13;
    const lg = ctx.createGain(); lg.gain.value = 0.5;
    lfo.connect(lg).connect(tr.gain);
    const e = ctx.createGain(); this.env(e, top, 0.02, 0.12, 1.1);
    o.connect(tr).connect(e).connect(out); o.start(top); o.stop(top + 1.2); lfo.start(top); lfo.stop(top + 1.2);
    const n = this.noiseSrc();
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 7000;
    const ne = ctx.createGain(); this.env(ne, t, 0.01, 0.12, 0.5);
    n.connect(hp).connect(ne).connect(out); n.start(t); n.stop(t + 0.6);
  }

  // Q3's telein / teleout: a rising shimmer of air and a zap, at both ends
  // of a teleport (yours and everyone's you can hear)
  s_teleport(t, pos) {
    const out = this.out(pos, pos ? 1.0 : 0.8, 0.25);
    const n = this.noiseSrc();
    const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 2.5;
    f.frequency.setValueAtTime(400, t); f.frequency.exponentialRampToValueAtTime(3200, t + 0.28);
    const g = this.ctx.createGain(); this.env(g, t, 0.03, 0.9, 0.3);
    n.connect(f).connect(g).connect(out); n.start(t, Math.random()); n.stop(t + 0.4);
    const o = this.ctx.createOscillator(); o.type = 'triangle';
    o.frequency.setValueAtTime(220, t); o.frequency.exponentialRampToValueAtTime(990, t + 0.22);
    const og = this.ctx.createGain(); this.env(og, t, 0.01, 0.35, 0.25);
    o.connect(og).connect(out); o.start(t); o.stop(t + 0.32);
    this.softThump(t, out, 120, 60, 0.12, 0.5);
  }

  s_respawn(t, pos) {
    const out = this.out(pos, 0.4);
    const o = this.ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(900, t); o.frequency.exponentialRampToValueAtTime(300, t + 0.4);
    const g = this.ctx.createGain(); this.env(g, t, 0.01, 0.5, 0.4);
    o.connect(g).connect(out); o.start(t); o.stop(t + 0.5);
  }

  // continuous lightning hum per shooter
  lightning(id, on, pos) {
    if (!this.ctx) return;
    let l = this.lgLoops.get(id);
    if (on) {
      if (!l) {
        const out = this.out(pos, 0.0001, 0.18, 'weapons', !!pos);
        const o = this.ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = 95;
        const o2 = this.ctx.createOscillator(); o2.type = 'square'; o2.frequency.value = 190.7;
        const n = this.noiseSrc();
        const nf = this.ctx.createBiquadFilter(); nf.type = 'bandpass'; nf.frequency.value = 3000; nf.Q.value = 0.8;
        const ng = this.ctx.createGain(); ng.gain.value = 0.35;
        const f = this.ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 1800;
        const mix = this.ctx.createGain(); mix.gain.value = 0.25;
        o.connect(f); o2.connect(f); f.connect(mix);
        n.connect(nf).connect(ng).connect(mix);
        mix.connect(out);
        o.start(); o2.start(); n.start();
        const nodes = [o, o2, n];
        if (this.lgLoopBuf) {
          // the recorded arc on top; the synth hum underneath gives it body
          mix.gain.value = 0.12;
          const arc = this.ctx.createBufferSource();
          arc.buffer = this.lgLoopBuf; arc.loop = true;
          arc.playbackRate.value = 0.95 + Math.random() * 0.1;
          const ag = this.ctx.createGain(); ag.gain.value = 0.9;
          arc.connect(ag).connect(out);
          arc.start(0, Math.random() * this.lgLoopBuf.duration);
          nodes.push(arc);
        }
        out.gain.setTargetAtTime(id === 'me' ? 0.55 : 0.8, this.ctx.currentTime, 0.02);
        l = { out, nodes, panner: null, nextZap: 0 };
        this.lgLoops.set(id, l);
        this.play('lg_start', pos);
      }
      // lightning keeps striking: random short cracks while the beam is on
      const now = this.ctx.currentTime;
      const strikes = this.sfx?.get('lgstrike');
      if (strikes?.length && now >= l.nextZap) {
        l.nextZap = now + 0.09 + Math.random() * 0.22;
        const buf = strikes[Math.floor(Math.random() * strikes.length)];
        const src = this.ctx.createBufferSource();
        src.buffer = buf;
        src.playbackRate.value = 0.85 + Math.random() * 0.5;
        const g = this.ctx.createGain();
        const len = 0.08 + Math.random() * 0.12;
        g.gain.setValueAtTime(0, now);
        g.gain.linearRampToValueAtTime(0.35 + Math.random() * 0.3, now + 0.004);
        g.gain.exponentialRampToValueAtTime(0.0001, now + len);
        src.connect(g).connect(l.out);
        src.start(now, Math.random() * Math.max(0, buf.duration - 0.3), len + 0.05);
      }
      if (pos) {
        // update panner position (the node after `out`)
        const p = l.out.__panner;
        if (p && p.positionX) { p.positionX.value = pos[0]; p.positionY.value = pos[2]; p.positionZ.value = -pos[1]; }
        this.track(l.out, pos);
      }
    } else if (l) {
      const t = this.ctx.currentTime;
      l.out.gain.setTargetAtTime(0.0001, t, 0.03);
      for (const nd of l.nodes) nd.stop(t + 0.2);
      this.lgLoops.delete(id);
      this.untrack(l.out);
    }
  }

  s_lg_start(t, pos) {
    const out = this.out(pos, 0.4);
    const n = this.noiseSrc(); const f = this.ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 2000;
    const g = this.ctx.createGain(); this.env(g, t, 0.003, 0.8, 0.12);
    n.connect(f).connect(g).connect(out); n.start(t); n.stop(t + 0.2);
  }
}
