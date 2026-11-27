// Ambient map sound from the Quake 3 map's target_speaker entities
// (server/bsp.js exports the looping and repeating ones as map.speakers).
// The original .wav files live in Q3's pak0, which we don't have, so each
// speaker's `noise` name picks one of a few synthesized loops by keyword.
// Each loop is generated once per kind as a seamless 4 s buffer; a speaker
// is then just a looping buffer source through audio.out() (lowpass + HRTF
// panner) on the 'ambient' bus. Only the nearest few audible speakers play;
// they fade in and out as the listener moves.

const MAX_VOICES = 6; // speakers playing at once
const RADIUS = 1100; // beyond this a speaker is silent (and released)
const RESCAN = 0.25; // seconds between nearest-speaker scans
const FADE_IN = 1.5, FADE_OUT = 1.0;

// noise name -> synthesized loop (first match wins)
const KINDS = [
  ['lava', /lava|magma/],
  ['water', /water|drip|stream|fountain|river|splash|rain|wave|bubbl/],
  ['fire', /fire|flame|torch|burn|crackl/],
  ['steam', /steam|vent|hiss|gas/],
  ['machine', /machin|mech|pump|fan\b|fan\d|motor|gear|engine|servo/],
  ['hum', /hum|elec|buzz|generat|power|pulse|portal|tele|(^|[^a-z])tel|energy|zap|computer/],
  ['wind', /wind|suck|breeze|gust|air/],
];
export function speakerKind(noise) {
  const n = String(noise || '').toLowerCase().split('/').pop();
  for (const [kind, re] of KINDS) if (re.test(n)) return kind;
  return 'drone';
}
// per-kind loudness (the buffers are normalised): barely there, under
// distant footsteps; the 'ambient' mix slider (Environment) scales it all
const GAIN = { hum: 0.03, fire: 0.05, water: 0.04, wind: 0.035, machine: 0.035, steam: 0.02, lava: 0.045, drone: 0.025 };

// ---- loop synthesis. Tones use frequencies that are whole multiples of
// 1/LEN Hz so they wrap seamlessly; noisy textures cross-fade their tail
// into their head.
const LEN = 4;
function seamless(x, len, fade) {
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) out[i] = x[i];
  for (let i = 0; i < fade; i++) {
    const a = i / fade;
    out[i] = x[i] * Math.sqrt(a) + x[len + i] * Math.sqrt(1 - a);
  }
  return out;
}
function normalise(d, peak = 0.6) {
  let m = 1e-6;
  for (let i = 0; i < d.length; i++) m = Math.max(m, Math.abs(d[i]));
  const k = peak / m;
  for (let i = 0; i < d.length; i++) d[i] *= k;
  return d;
}
function rng(seed) { let s = seed >>> 0 || 1; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }

function synth(kind, sr) {
  const len = Math.round(LEN * sr), fade = Math.round(0.5 * sr), n = len + fade;
  const x = new Float32Array(n);
  const r = rng(kind.length * 7919 + kind.charCodeAt(0));
  const white = () => r() * 2 - 1;
  const TAU = Math.PI * 2;
  if (kind === 'hum') {
    // mains hum with a little buzz and a slow swell (all periodic in LEN)
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const s120 = Math.sin(TAU * 120 * t);
      const swell = 1 + 0.15 * Math.sin(TAU * 0.5 * t);
      x[i] = (0.55 * Math.sin(TAU * 60 * t) + 0.35 * s120 + 0.12 * Math.sin(TAU * 180 * t) + 0.05 * Math.sign(s120) * Math.abs(Math.sin(TAU * 240 * t))) * swell;
    }
    return normalise(x.subarray(0, len).slice());
  }
  if (kind === 'drone') {
    // soft room tone: slow-beating low sines over faint dark noise
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      lp += (white() - lp) * 0.01;
      x[i] = 0.4 * Math.sin(TAU * 55 * t) + 0.3 * Math.sin(TAU * 82.25 * t) + 0.2 * Math.sin(TAU * 110.5 * t) * (0.6 + 0.4 * Math.sin(TAU * 0.25 * t)) + lp * 2.5;
    }
    // the noise part isn't periodic: smooth the seam
    for (let i = len; i < n; i++) x[i] = x[i - len];
    return normalise(seamless(x, len, fade));
  }
  // noise-based textures
  let a = 0, b = 0; // filter states
  // `perSec` short events at random places (make(start sample) writes one)
  const scatter = (perSec, make) => { const k = Math.round(perSec * (n / sr)); for (let e = 0; e < k; e++) make(Math.floor(r() * n)); };
  if (kind === 'fire') {
    for (let i = 0; i < n; i++) {
      const w = white();
      a += (w - a) * 0.02; // roar (low)
      b += (w - b) * 0.25;
      const t = i / sr;
      x[i] = a * 3 * (0.8 + 0.2 * Math.sin(TAU * 0.7 * t + Math.sin(TAU * 0.23 * t))) + (w - b) * 0.04;
    }
    // crackles: short bright bursts
    scatter(14, (s) => { const d = Math.round(sr * (0.002 + r() * 0.012)), g = 0.2 + r() * 0.8; for (let i = 0; i < d && s + i < n; i++) x[s + i] += white() * g * Math.exp(-i / (d * 0.3)); return s; });
  } else if (kind === 'water') {
    for (let i = 0; i < n; i++) {
      const w = white();
      a += (w - a) * 0.08; b += (a - b) * 0.08;
      x[i] = (a - b) * 2.2; // band-limited rush
    }
    // bubbles and drips: short rising sine blips
    scatter(9, (s) => { const d = Math.round(sr * (0.015 + r() * 0.03)), f0 = 350 + r() * 900, g = 0.15 + r() * 0.35; let ph = 0; for (let i = 0; i < d && s + i < n; i++) { const f = f0 * (1 + 1.5 * i / d); ph += TAU * f / sr; x[s + i] += Math.sin(ph) * g * Math.sin(Math.PI * i / d); } return s; });
  } else if (kind === 'wind') {
    // noise through a slowly sweeping resonant band (state-variable filter)
    let lo = 0, bp = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      const fc = 280 + 220 * Math.sin(TAU * 0.25 * t) + 120 * Math.sin(TAU * 0.75 * t + 1);
      const f = 2 * Math.sin(Math.PI * fc / sr), q = 0.18;
      const hp = white() - lo - q * bp;
      bp += f * hp; lo += f * bp;
      const gust = 0.55 + 0.45 * Math.sin(TAU * 0.25 * t + 0.5) ** 2;
      x[i] = bp * gust;
    }
  } else if (kind === 'steam') {
    for (let i = 0; i < n; i++) {
      const w = white();
      a += (w - a) * 0.35;
      x[i] = (w - a) * (0.85 + 0.15 * Math.sin(TAU * 11 * i / sr) * Math.sin(TAU * 0.5 * i / sr));
    }
  } else if (kind === 'machine') {
    // a low motor tone, a clunk twice a second and a light ticking
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      const w = white();
      a += (w - a) * 0.01;
      const saw = ((45 * t) % 1) * 2 - 1;
      b += (saw - b) * 0.05;
      x[i] = b * 0.5 + a * 1.2;
    }
    for (let s = 0; s < n; s += Math.round(sr / 2)) { for (let i = 0; i < sr * 0.12 && s + i < n; i++) x[s + i] += Math.sin(TAU * 55 * i / sr) * 0.7 * Math.exp(-i / (sr * 0.03)); }
    for (let s = Math.round(sr / 16); s < n; s += Math.round(sr / 8)) { for (let i = 0; i < sr * 0.006 && s + i < n; i++) x[s + i] += white() * 0.12 * Math.exp(-i / (sr * 0.0015)); }
  } else if (kind === 'lava') {
    // deep churn with slow blubs
    for (let i = 0; i < n; i++) {
      const w = white();
      a += (w - a) * 0.006; b += (a - b) * 0.05;
      x[i] = a * 6 + (a - b) * 2;
    }
    scatter(2.5, (s) => { const d = Math.round(sr * (0.08 + r() * 0.12)), f0 = 60 + r() * 70, g = 0.4 + r() * 0.5; let ph = 0; for (let i = 0; i < d && s + i < n; i++) { ph += TAU * f0 * (1 + 0.8 * i / d) / sr; x[s + i] += Math.sin(ph) * g * Math.sin(Math.PI * i / d) ** 2; } return s; });
  }
  return normalise(seamless(x, len, fade));
}

export class MapAmbience {
  constructor(audio, speakers = []) {
    this.audio = audio;
    this.speakers = (speakers || []).map((s, i) => ({ ...s, i, kind: speakerKind(s.noise) }));
    this.voices = new Map(); // speaker index -> voice
    this.scanAt = 0;
    this.stopped = false;
    this.log = []; // recent start / stop events (for debugging: window.__mapAmbience)
    if (typeof window !== 'undefined') window.__mapAmbience = this;
  }

  buffer(kind) {
    const a = this.audio;
    a.ambienceBuffers = a.ambienceBuffers || new Map(); // shared across maps
    let buf = a.ambienceBuffers.get(kind);
    if (!buf) {
      const d = synth(kind, a.ctx.sampleRate);
      buf = a.ctx.createBuffer(1, d.length, a.ctx.sampleRate);
      buf.copyToChannel(d, 0);
      a.ambienceBuffers.set(kind, buf);
    }
    return buf;
  }

  note(what, sp, extra = '') {
    const line = `${what} ${sp.kind} (${sp.noise}) #${sp.i}${extra}`;
    this.log.push(line);
    if (this.log.length > 100) this.log.shift();
    console.debug(`[ambience] ${line}`);
  }

  start(sp, now) {
    const a = this.audio, ctx = a.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.buffer(sp.kind);
    src.loop = true;
    src.playbackRate.value = 0.94 + ((sp.i * 37) % 13) / 100; // neighbours don't phase exactly
    const env = ctx.createGain();
    env.gain.value = 0;
    let out;
    if (sp.global) {
      // global speakers are heard everywhere, unpanned
      out = ctx.createGain();
      out.connect(a.buses?.ambient || a.master);
    } else {
      out = a.out(sp.o, 1, 0.08, 'ambient', true); // (muffled behind walls: audio.js tracks it)
    }
    src.connect(env).connect(out);
    src.start(now, (sp.i * 0.713) % LEN);
    const v = { src, env, out, gain: 0, burstUntil: 0, nextBurst: now + Math.random() * 2 };
    this.voices.set(sp.i, v);
    this.note('start', sp);
    return v;
  }

  release(i, v, now) {
    v.env.gain.cancelScheduledValues(now);
    v.env.gain.setValueAtTime(v.env.gain.value, now);
    v.env.gain.linearRampToValueAtTime(0, now + FADE_OUT);
    try { v.src.stop(now + FADE_OUT + 0.05); } catch { /* already stopped */ }
    this.audio.untrack?.(v.out);
    v.src.onended = () => { try { v.env.disconnect(); v.out.disconnect(); v.out.__panner?.disconnect(); } catch { /* gone */ } };
    this.voices.delete(i);
    this.note('stop', this.speakers[i]);
  }

  // call every frame with the listener position (the camera)
  update(pos) {
    const a = this.audio;
    if (this.stopped || !this.speakers.length || !a.ctx || a.ctx.state !== 'running' || !pos) return;
    const now = a.ctx.currentTime;
    if (now < this.scanAt) return;
    this.scanAt = now + RESCAN;
    // nearest audible speakers (global ones count as right here, once per sound)
    const cand = [];
    const seenGlobal = new Set();
    for (const sp of this.speakers) {
      let d;
      if (sp.global) {
        if (seenGlobal.has(sp.noise)) continue;
        seenGlobal.add(sp.noise);
        d = RADIUS * 0.5;
      } else d = Math.hypot(sp.o[0] - pos[0], sp.o[1] - pos[1], sp.o[2] - pos[2]);
      if (d < RADIUS) cand.push([d, sp]);
    }
    // playing ones rank a little closer, so near-ties don't swap back and forth
    const rank = ([d, sp]) => (this.voices.has(sp.i) ? d * 0.8 : d);
    cand.sort((x, y) => rank(x) - rank(y));
    const want = new Map(cand.slice(0, MAX_VOICES).map(([d, sp]) => [sp.i, d]));
    for (const [i, v] of [...this.voices]) if (!want.has(i)) this.release(i, v, now);
    for (const [i, d] of want) {
      const sp = this.speakers[i];
      const v = this.voices.get(i) || this.start(sp, now);
      // fade out over the last 40% of the radius (the panner does the rest)
      const edge = Math.max(0, Math.min(1, (RADIUS - d) / (RADIUS * 0.4)));
      let target = (GAIN[sp.kind] ?? 0.08) * edge * (sp.global ? 0.5 : 1);
      if (!sp.looped) {
        // repeating speaker (wait / random): a swell every wait ± random seconds
        if (now >= v.nextBurst) {
          v.burstUntil = now + 2.5;
          v.nextBurst = now + Math.max(1, (sp.wait || 5) + (sp.random || 0) * (Math.random() * 2 - 1));
        }
        if (now > v.burstUntil) target = 0;
      }
      if (Math.abs(target - v.gain) > 1e-4 || v.gain === 0) {
        v.env.gain.setTargetAtTime(target, now, v.gain === 0 ? FADE_IN / 3 : 0.4);
        v.gain = target || 1e-9;
      }
    }
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    const now = this.audio.ctx?.currentTime ?? 0;
    for (const [i, v] of [...this.voices]) this.release(i, v, now);
  }
}
