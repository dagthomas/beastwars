// Proximity voice chat.
//
// Off by default (Settings > Voice chat). With it on, holding the voice key
// (V) talks: your beast's head becomes a sound source that other players
// hear in 3D, full volume within 200 units, fading out by 1500, muffled
// through walls. Voice activation can replace push-to-talk.
//
// Transport: WebRTC peer-to-peer audio (Opus) between players in the same
// room, signalled through the game's WebSocket ('rtc' messages the room
// forwards to one player). Connections are lazy: only to players in
// hearing range (everyone in small rooms), at most MAX_PEERS, dropped when
// they've been out of range a while. If ICE can't connect a pair (or the
// player asks to hide their IP), that pair's voice goes through the game
// server instead: WebCodecs Opus, or 8 kHz mu-law without WebCodecs, as
// binary WebSocket frames (voice-codec.js).
//
// Privacy: the microphone is only opened once voice chat is on and you
// press the voice key (or pick voice activation, or test it in Settings),
// its audio only leaves while you talk (the track is disabled and no RTP
// is sent otherwise), and it's closed when you leave the match or turn
// voice chat off. Solo play (no server) has no voice chat.
import { settings, saveSettings, onSettingsChange, offSettingsChange, keyLabel } from './settings.js';
import { MASK_SHOT } from '/shared/collision.js';
import { occlusionParams } from './audio-env.js';
import { addIce } from './rtc.js';
import { CODEC_OPUS, CODEC_MULAW, MULAW_RATE, MULAW_FRAME, Resampler, mulawEncodeInto, mulawDecodeBlock, parseRelay } from './voice-codec.js';

const VOICE_DEFAULTS = {
  enabled: false, hear: true, speak: true, mode: 'ptt', threshold: 0.04, micId: '', micGain: 1,
  noiseSuppression: true, echoCancellation: true, teamOnly: false, relayOnly: false, loopback: false,
};
const vset = () => ({ ...VOICE_DEFAULTS, ...(settings.voice || {}) });
function setVoice(patch) { settings.voice = { ...vset(), ...patch }; saveSettings(); }

const HEAR_RANGE = 1500;     // silent beyond this
const FULL_RANGE = 200;      // full volume within this
const CONNECT_RANGE = 1700;  // connect to players closer than this...
const DROP_RANGE = 2100;     // ...and drop them once they're further than this
const DROP_AFTER = 8000;     // (for this long: no churn at the edge)
const SMALL_ROOM = 5;        // this few voice users: connect to all of them
const MAX_PEERS = 8;
const VOICE_WET = 0.1;       // voice's reverb send never goes above this (intelligibility)
const CONNECT_TIMEOUT = 12000; // ICE not connected by then: relay instead
const DEAD_TALK = 5000;      // the dead are heard at their body this long
const TALK_LEVEL = 0.012;    // RMS that counts as talking (icon, mouth)
export const ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }];
// ?voicerelay=1 skips WebRTC (testing the relay path)
const FORCE_RELAY = typeof location !== 'undefined' && new URLSearchParams(location.search).get('voicerelay') === '1';

// ---------------------------------------------------------------- the microphone

const MIC_ERRORS = {
  denied: 'No permission to use the microphone. Click the icon at the left of the address bar (a lock or a crossed-out mic), set Microphone to Allow, then press Test mic again.',
  notfound: 'No microphone found. Plug one in, then press Test mic.',
  busy: 'The microphone is in use by another app (or blocked by the system). Close the other app, then press Test mic again.',
  insecure: 'Voice chat needs a secure page (https:// or localhost).',
  ended: 'The microphone was disconnected.',
};
function errorKind(e) {
  switch (e?.name) {
    case 'NotAllowedError': case 'SecurityError': case 'PermissionDeniedError': return 'denied';
    case 'NotFoundError': case 'DevicesNotFoundError': case 'OverconstrainedError': return 'notfound';
    case 'NotReadableError': case 'TrackStartError': case 'AbortError': return 'busy';
  }
  return 'other';
}

// One microphone for the whole page. Users ('test', 'game', 'probe') hold
// it open; it closes when the last lets go. The signal goes mic -> gain
// (mic volume) -> a MediaStreamAudioDestinationNode, whose track is what
// peers get; an analyser on the gain drives the level meter and voice
// activation.
class Mic {
  constructor() {
    this.users = new Set();
    this.hotUsers = new Set();
    this.stream = null;
    this.error = null; // null or a MIC_ERRORS key ('other' carries errorText)
    this.errorText = '';
    this.subs = new Set();
  }

  attach(audio) { this.audio = audio; }
  get ctx() { return this.audio?.ctx; }
  on(fn) { this.subs.add(fn); return () => this.subs.delete(fn); }
  emit() { for (const fn of this.subs) fn(this); }
  message() { return !this.error ? '' : this.error === 'other' ? `Could not open the microphone: ${this.errorText}` : MIC_ERRORS[this.error]; }

  graph() {
    const ctx = this.ctx;
    if (this.graphCtx === ctx) return;
    this.graphCtx = ctx;
    this.gain = ctx.createGain();
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.buf = new Float32Array(1024);
    this.dest = ctx.createMediaStreamDestination();
    this.loop = ctx.createGain();
    this.loop.gain.value = 0;
    this.gain.connect(this.analyser);
    this.gain.connect(this.dest);
    this.gain.connect(this.loop).connect(ctx.destination);
    this.track = this.dest.stream.getAudioTracks()[0];
    this.track.enabled = false; // only while transmitting (VoiceChat.setTx)
  }

  // open the mic for `user`; resolves true when it's open
  async acquire(user) {
    this.users.add(user);
    if (this.stream) return true;
    if (!this.pending) this.pending = this.open().finally(() => { this.pending = null; });
    const ok = await this.pending;
    if (!this.users.size) this.stop(); // everyone let go while it opened
    if (!ok) this.users.delete(user);
    return ok && !!this.stream;
  }

  release(user) {
    this.users.delete(user);
    this.hotUsers.delete(user);
    if (!this.users.size) this.stop();
    else this.applySettings();
  }

  // whether the raw mic track runs (a meter, voice activation or push-to-talk needs it)
  hot(user, on) {
    if (on) this.hotUsers.add(user); else this.hotUsers.delete(user);
    if (this.raw) this.raw.enabled = this.hotUsers.size > 0;
    this.applySettings();
  }

  async open() {
    if (!navigator.mediaDevices?.getUserMedia) { this.setError('insecure'); return false; }
    this.audio.unlock();
    if (!this.ctx) { this.setError('other', 'no audio'); return false; }
    this.graph();
    const v = vset();
    const base = { echoCancellation: v.echoCancellation, noiseSuppression: v.noiseSuppression, autoGainControl: true, channelCount: 1 };
    let stream = null, err = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: v.micId ? { ...base, deviceId: { exact: v.micId } } : base });
    } catch (e) { err = e; }
    // the saved microphone is gone: fall back to the default one
    if (!stream && v.micId && ['OverconstrainedError', 'NotFoundError'].includes(err?.name)) {
      try { stream = await navigator.mediaDevices.getUserMedia({ audio: base }); err = null; setVoice({ micId: '' }); } catch (e) { err = e; }
    }
    if (!stream) { this.setError(errorKind(err), err?.message || String(err)); return false; }
    this.stream = stream;
    this.raw = stream.getAudioTracks()[0];
    this.raw.enabled = this.hotUsers.size > 0;
    this.raw.onended = () => { if (this.stream === stream) { this.stop(); this.setError('ended'); } };
    this.source = this.ctx.createMediaStreamSource(stream);
    this.source.connect(this.gain);
    this.setError(null);
    this.applySettings();
    return true;
  }

  stop() {
    if (!this.stream) return;
    for (const t of this.stream.getTracks()) t.stop();
    try { this.source.disconnect(); } catch { /* gone */ }
    this.stream = this.raw = this.source = null;
    if (this.track) this.track.enabled = false;
    this.emit();
  }

  // device or processing switches changed: reopen with the new constraints
  async restart() {
    if (!this.stream) return;
    const users = [...this.users];
    for (const t of this.stream.getTracks()) t.stop();
    try { this.source.disconnect(); } catch { /* gone */ }
    this.stream = this.raw = this.source = null;
    this.users = new Set(users);
    await this.acquire(users[0]);
  }

  applySettings() {
    if (!this.gain) return;
    const v = vset();
    this.gain.gain.value = Math.max(0, Math.min(4, Number(v.micGain) || 0));
    // hearing yourself: only while testing in Settings, and only if asked
    this.loop.gain.value = this.stream && this.hotUsers.has('test') && v.loopback ? 1 : 0;
  }

  setError(kind, text = '') { this.error = kind; this.errorText = text; this.emit(); }

  // RMS of the processed mic signal (0 when closed)
  level() {
    if (!this.stream || !this.raw?.enabled) return 0;
    this.analyser.getFloatTimeDomainData(this.buf);
    let s = 0;
    for (let i = 0; i < this.buf.length; i++) s += this.buf[i] * this.buf[i];
    return Math.sqrt(s / this.buf.length);
  }

  async permission() {
    try { return (await navigator.permissions.query({ name: 'microphone' })).state; } catch { return 'unknown'; }
  }
}
const mic = new Mic();

const worklets = new WeakMap();
function captureWorklet(ctx) {
  if (!worklets.has(ctx)) worklets.set(ctx, ctx.audioWorklet.addModule(new URL('./voice-capture.worklet.js', import.meta.url)));
  return worklets.get(ctx);
}

// ---------------------------------------------------------------- mutes (this browser session)

const MUTE_KEY = 'beastwars.voiceMutes';
function loadMutes() {
  try { return new Set(JSON.parse(sessionStorage.getItem(MUTE_KEY) || '[]')); } catch { return new Set(); }
}
function saveMutes(set) {
  try { sessionStorage.setItem(MUTE_KEY, JSON.stringify([...set])); } catch { /* storage off */ }
}

// ---------------------------------------------------------------- voice chat in a match

export class VoiceChat {
  constructor({ net, audio, hud, game, joined }) {
    this.net = net;
    this.audio = audio;
    this.hud = hud;
    this.game = game;
    this.myId = game.myId;
    mic.attach(audio);
    this.voiceOn = new Set((joined?.players || []).filter((p) => p.vo && p.id !== this.myId).map((p) => p.id));
    this.peers = new Map();    // id -> { state: 'asking' | 'connecting' | 'connected' | 'relay', pc?, sender? }
    this.speakers = new Map(); // id -> playback chain (WebRTC stream or relayed packets)
    this.relayTo = new Map();  // listener id -> { opus }: who gets our voice through the server
    this.backoff = new Map();  // id -> no new connection attempt before this time
    this.mutes = loadMutes();
    this.enabled = false;
    this.tx = false;
    this.vadUntil = 0;
    this.seq = 0;
    this.lastManage = 0;
    this.stats = { relaySent: 0, relayGot: 0 };
    this.opusEnc = typeof AudioEncoder !== 'undefined' && typeof AudioData !== 'undefined';
    this.opusDec = typeof AudioDecoder !== 'undefined' && typeof EncodedAudioChunk !== 'undefined';
    net.on('rtc', (m) => this.onSignal(m.from, m.d));
    net.on('voice', (m) => this.onPresence(m.id, m.on));
    net.on('vrq', (m) => this.onRelayRequest(m.from, m.on, m.opus));
    net.onBinary = (b) => this.onRelayPacket(b);
    this.onSettings = () => this.applySettings();
    onSettingsChange(this.onSettings);
    this.applySettings();
  }

  get ctx() { return this.audio.ctx; }

  // The master switch (enabled) overrides everything: off means no mic, no
  // connections, nothing played, and the room is told (others then don't
  // connect to us and the server relays nothing to us). "Hear others" and
  // "Let others hear me" narrow it down; both off is the same as off.
  applySettings() {
    if (this.stopped) return;
    const v = vset();
    const on = !!v.enabled && (v.hear || v.speak);
    if (on !== this.enabled) {
      this.enabled = on;
      this.net.send({ type: 'voice', on });
      if (!on) {
        for (const id of [...this.peers.keys()]) this.drop(id, true);
        this.relayTo.clear();
        this.setTx(false);
        mic.release('game');
        this.micTried = false;
        this.hear = undefined;
      }
    }
    if (!on) return;
    if (!v.speak) { this.setTx(false); mic.release('game'); this.micTried = false; }
    // hearing switched: ask for (or stop) relayed voice accordingly
    // (WebRTC audio keeps arriving but isn't played: place() mutes it)
    if (v.hear !== this.hear) {
      this.hear = v.hear;
      for (const [id, pe] of this.peers) if (pe.state === 'relay') this.net.send({ type: 'vrq', id, on: v.hear, opus: this.opusDec });
    }
    // voice activation listens all the time, so it opens the mic up front
    // (push-to-talk waits for the first press)
    if (v.speak && v.mode === 'vad' && !mic.stream && !this.micTried) this.openMic();
    // "hide my IP": move every WebRTC pair onto the server relay
    if (v.relayOnly || FORCE_RELAY) for (const [id, pe] of this.peers) if (pe.state !== 'relay') this.fallback(id, true);
  }

  async openMic() {
    if (this.micOpening) return;
    this.micOpening = true;
    this.micTried = true;
    const ok = await mic.acquire('game');
    this.micOpening = false;
    if (this.stopped || !this.enabled || !vset().speak) { mic.release('game'); return; }
    if (!ok) {
      this.blockedUntil = performance.now() + 4000;
      this.hud.chat(null, `Voice chat: ${mic.message()} You can still hear others.`);
    }
  }

  // ---- per frame (ClientGame.renderFrame)
  update(dt) {
    if (this.stopped || !this.ctx) return;
    const g = this.game, t = performance.now(), v = vset();
    const held = this.enabled && v.speak && g.input.locked && !g.chatOpen && g.input.down('voice');
    if (held && !mic.stream && !this.micOpening && t > (this.retryAt || 0)) { this.retryAt = t + 3000; this.openMic(); }
    if (this.enabled && mic.users.has('game')) mic.hot('game', v.mode === 'vad' || held);
    let tx = false;
    if (this.enabled && v.speak && mic.stream && mic.users.has('game')) {
      if (v.mode === 'vad') { if (mic.level() > v.threshold) this.vadUntil = t + 400; tx = t < this.vadUntil; }
      else tx = held;
    }
    this.setTx(tx);
    if (this.enabled && t - this.lastManage > 500) { this.lastManage = t; this.manage(t, v); }
    const talkers = this.place(dt, t, v);
    this.hud.voiceTx?.(tx ? 'on' : t < (this.blockedUntil || 0) ? 'blocked' : null, talkers);
  }

  setTx(tx) {
    if (tx === this.tx) return;
    this.tx = tx;
    if (mic.track) mic.track.enabled = tx;
    for (const pe of this.peers.values()) this.syncSender(pe);
    this.updateCapture();
  }

  // the WebRTC sender carries the mic track only while we talk: no RTP otherwise
  syncSender(pe) {
    if (!pe.sender || pe.pc?.connectionState === 'closed') return;
    const want = this.tx && mic.track ? mic.track : null;
    if (pe.sender.track === want) return;
    pe.sender.replaceTrack(want).catch(() => {});
  }

  // who may hear whom: spectators only with spectators; "hear only
  // teammates" in team modes
  audience(me, p, v = vset()) {
    if (!me || !p) return false;
    const a = me.team === 'spectator', b = p.team === 'spectator';
    if (a !== b) return false;
    if (!a && v.teamOnly && this.game.teamMode && p.team !== me.team) return false;
    return true;
  }

  isMuted(p) { return !!p && this.mutes.has(p.name); }

  // ---- connections: to the nearest voice users in range
  manage(t, v) {
    const g = this.game, me = g.players.get(this.myId), L = this.audio.listener.pos;
    const cands = [];
    for (const p of g.players.values()) {
      if (p.id === this.myId || !this.voiceOn.has(p.id) || this.isMuted(p) || !this.audience(me, p, v)) continue;
      const o = p.render?.o || L;
      cands.push({ id: p.id, d: Math.hypot(o[0] - L[0], o[1] - L[1], o[2] - L[2]), spec: p.team === 'spectator' });
    }
    cands.sort((a, b) => a.d - b.d);
    const small = cands.length <= SMALL_ROOM;
    const want = new Set();
    for (const c of cands) {
      if (want.size >= MAX_PEERS) break;
      if (small || c.spec || c.d < (this.peers.has(c.id) ? DROP_RANGE : CONNECT_RANGE)) want.add(c.id);
    }
    for (const id of want) {
      const pe = this.peers.get(id);
      if (pe) pe.wantAt = t;
      else if ((this.backoff.get(id) || 0) < t) this.connect(id);
    }
    for (const [id, pe] of this.peers) {
      const p = g.players.get(id);
      if (!p || !this.voiceOn.has(id) || this.isMuted(p) || !this.audience(me, p, v)) this.drop(id, true);
      else if (!want.has(id) && t - pe.wantAt > DROP_AFTER) { this.drop(id, true); this.backoff.set(id, t + 3000); }
      else if (pe.state !== 'relay' && pe.state !== 'connected' && t - pe.started > CONNECT_TIMEOUT) this.fallback(id, true);
    }
    for (const id of this.relayTo.keys()) if (!g.players.has(id)) this.relayTo.delete(id);
  }

  signal(to, d) { this.net.send({ type: 'rtc', to, d }); }

  connect(id) {
    const t = performance.now();
    if (vset().relayOnly || FORCE_RELAY || typeof RTCPeerConnection === 'undefined') { this.startRelay(id, true); return; }
    // the lower id makes the offer (no glare); the higher one asks for it
    if (this.myId < id) this.makePeer(id, true);
    else {
      this.peers.set(id, { id, state: 'asking', wantAt: t, started: t });
      this.signal(id, { t: 'req' });
    }
  }

  makePeer(id, offerer) {
    const t = performance.now();
    const old = this.peers.get(id);
    if (old?.pc) old.pc.close();
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    const pe = { id, pc, state: 'connecting', wantAt: old?.wantAt ?? t, started: t, sender: null, iceIn: [], iceOut: [], iceTimer: 0 };
    this.peers.set(id, pe);
    const live = () => this.peers.get(id) === pe && !this.stopped;
    // trickle ICE, a few candidates per message
    const flush = () => {
      pe.iceTimer = 0;
      if (!live()) return;
      const c = pe.iceOut.splice(0, 16);
      if (c.length) this.signal(id, { t: 'ice', c });
      if (pe.iceOut.length) pe.iceTimer = setTimeout(flush, 100);
    };
    pc.onicecandidate = (e) => {
      if (!e.candidate || !live()) return;
      pe.iceOut.push(e.candidate.toJSON());
      if (!pe.iceTimer) pe.iceTimer = setTimeout(flush, 100);
    };
    pc.ontrack = (e) => { if (live()) this.attachStream(id, e.streams[0] || new MediaStream([e.track])); };
    pc.onconnectionstatechange = () => {
      if (!live()) return;
      if (pc.connectionState === 'connected') pe.state = 'connected';
      else if (pc.connectionState === 'failed') this.fallback(id, true);
    };
    if (offerer) {
      pe.sender = pc.addTransceiver('audio', { direction: 'sendrecv' }).sender;
      this.syncSender(pe);
      (async () => {
        try {
          await pc.setLocalDescription(await pc.createOffer());
          if (live()) this.signal(id, { t: 'offer', sdp: pc.localDescription.sdp });
        } catch { if (live()) this.fallback(id, true); }
      })();
    }
    return pe;
  }

  async onSignal(from, d) {
    if (this.stopped || !d || typeof d !== 'object') return;
    const g = this.game, p = g.players.get(from), v = vset();
    const ok = this.enabled && !!p && this.voiceOn.has(from) && !this.isMuted(p) && this.audience(g.players.get(this.myId), p, v);
    const relayOnly = v.relayOnly || FORCE_RELAY || typeof RTCPeerConnection === 'undefined';
    let pe = this.peers.get(from);
    try {
      switch (d.t) {
        case 'req':
          if (!ok || (!pe && this.peers.size >= MAX_PEERS + 2)) { this.signal(from, { t: 'bye' }); return; }
          if (relayOnly) { this.startRelay(from, true); return; }
          if (from > this.myId && (!pe || pe.state === 'asking' || pe.state === 'relay')) this.makePeer(from, true);
          return;
        case 'offer': {
          if (!ok) { this.signal(from, { t: 'bye' }); return; }
          if (relayOnly) { this.startRelay(from, true); return; }
          if (from > this.myId || typeof d.sdp !== 'string') return; // only a lower id offers
          pe = this.makePeer(from, false);
          const pc = pe.pc;
          await pc.setRemoteDescription({ type: 'offer', sdp: d.sdp });
          const tr = pc.getTransceivers()[0];
          if (tr) { tr.direction = 'sendrecv'; pe.sender = tr.sender; this.syncSender(pe); }
          await pc.setLocalDescription(await pc.createAnswer());
          if (this.peers.get(from) !== pe) return;
          this.signal(from, { t: 'answer', sdp: pc.localDescription.sdp });
          for (const c of pe.iceIn.splice(0)) pc.addIceCandidate(c).catch(() => {});
          return;
        }
        case 'answer':
          if (!pe?.pc || pe.pc.signalingState !== 'have-local-offer' || typeof d.sdp !== 'string') return;
          await pe.pc.setRemoteDescription({ type: 'answer', sdp: d.sdp });
          for (const c of pe.iceIn.splice(0)) pe.pc.addIceCandidate(c).catch(() => {});
          return;
        case 'ice':
          if (pe?.pc) addIce(pe, d);
          return;
        case 'bye':
          if (pe) this.drop(from, false);
          this.backoff.set(from, performance.now() + 5000);
          return;
        case 'relay': // they couldn't connect (or hide their IP): the server carries this pair
          if (ok) this.startRelay(from, false);
          return;
      }
    } catch {
      if (this.peers.get(from)?.pc) this.fallback(from, true);
    }
  }

  // ICE failed (or timed out): this pair talks through the server
  fallback(id, tell) {
    if (tell) this.signal(id, { t: 'relay' });
    this.startRelay(id, false);
  }

  startRelay(id, tell) {
    const t = performance.now();
    let pe = this.peers.get(id);
    if (pe?.state === 'relay') { pe.wantAt = t; return; }
    if (pe?.pc) { clearTimeout(pe.iceTimer); pe.pc.close(); }
    this.detachStream(id);
    pe = { id, state: 'relay', wantAt: pe?.wantAt ?? t, started: t };
    this.peers.set(id, pe);
    if (tell) this.signal(id, { t: 'relay' });
    this.net.send({ type: 'vrq', id, on: vset().hear, opus: this.opusDec });
  }

  drop(id, tell) {
    const pe = this.peers.get(id);
    if (!pe) { this.removeSpeaker(id); return; }
    this.peers.delete(id);
    clearTimeout(pe.iceTimer);
    if (pe.pc) pe.pc.close();
    if (pe.state === 'relay') this.net.send({ type: 'vrq', id, on: false });
    if (tell) this.signal(id, { t: 'bye' });
    this.removeSpeaker(id);
  }

  onPresence(id, on) {
    if (id === this.myId) return;
    if (on) this.voiceOn.add(id);
    else { this.voiceOn.delete(id); this.drop(id, false); this.relayTo.delete(id); this.updateCapture(); }
  }

  // ---- relay: sending (the server fans our packets out to who asked)
  onRelayRequest(from, on, opus) {
    if (on) this.relayTo.set(from, { opus: !!opus }); else this.relayTo.delete(from);
    this.updateCapture();
  }

  updateCapture() {
    const need = this.tx && this.relayTo.size > 0 && !!mic.stream && !!this.ctx;
    const codec = this.opusEnc && [...this.relayTo.values()].every((r) => r.opus) ? CODEC_OPUS : CODEC_MULAW;
    if (this.enc && (!need || this.enc.codec !== codec)) this.stopEncoder();
    if (need && !this.enc) this.startEncoder(codec);
  }

  async startEncoder(codec) {
    const ctx = this.ctx;
    const enc = { codec, alive: true, nodes: [] };
    this.enc = enc;
    try { await captureWorklet(ctx); } catch { if (this.enc === enc) this.enc = null; return; }
    if (!enc.alive) return;
    try {
      if (codec === CODEC_OPUS) {
        enc.rs = ctx.sampleRate === 48000 ? null : new Resampler(ctx.sampleRate, 48000);
        enc.ts = 0;
        enc.coder = new AudioEncoder({
          output: (chunk) => {
            const u = new Uint8Array(4 + chunk.byteLength);
            chunk.copyTo(u.subarray(4));
            this.sendRelay(u, CODEC_OPUS);
          },
          error: () => { enc.alive = false; this.opusEnc = false; this.enc = null; this.updateCapture(); },
        });
        enc.coder.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 1, bitrate: 24000 });
      } else {
        enc.rs = new Resampler(ctx.sampleRate, MULAW_RATE);
        enc.acc = new Float32Array(MULAW_FRAME);
        enc.n = 0;
      }
      // mic -> (anti-alias for 8 kHz) -> capture worklet -> a silent sink (keeps it running)
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = codec === CODEC_OPUS ? 16000 : 3600;
      const node = new AudioWorkletNode(ctx, 'voice-capture', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], processorOptions: { frames: Math.round(ctx.sampleRate * 0.02) } });
      const sink = ctx.createGain();
      sink.gain.value = 0;
      mic.gain.connect(lp).connect(node).connect(sink).connect(ctx.destination);
      enc.nodes = [lp, node, sink];
      node.port.onmessage = (e) => this.encode(enc, e.data);
    } catch {
      enc.alive = false;
      if (this.enc === enc) this.enc = null;
      if (codec === CODEC_OPUS) { this.opusEnc = false; this.updateCapture(); }
    }
  }

  stopEncoder() {
    const enc = this.enc;
    this.enc = null;
    if (!enc) return;
    enc.alive = false;
    try { mic.gain?.disconnect(enc.nodes[0]); } catch { /* not connected */ }
    for (const n of enc.nodes) { try { n.disconnect(); } catch { /* gone */ } }
    if (enc.nodes[1]) enc.nodes[1].port.onmessage = null;
    try { enc.coder?.close(); } catch { /* closed */ }
  }

  encode(enc, f32) {
    if (!enc.alive || !this.tx) return;
    const x = enc.rs ? enc.rs.run(f32) : f32;
    if (!x.length) return;
    if (enc.codec === CODEC_OPUS) {
      if (enc.coder.state !== 'configured' || enc.coder.encodeQueueSize > 10) return;
      const ad = new AudioData({ format: 'f32', sampleRate: 48000, numberOfFrames: x.length, numberOfChannels: 1, timestamp: enc.ts, data: x });
      enc.ts += Math.round((x.length / 48000) * 1e6);
      enc.coder.encode(ad);
      ad.close();
    } else {
      for (let i = 0; i < x.length; i++) {
        enc.acc[enc.n++] = x[i];
        if (enc.n === MULAW_FRAME) {
          this.sendRelay(mulawEncodeInto(enc.acc, new Uint8Array(4 + MULAW_FRAME), 4), CODEC_MULAW);
          enc.n = 0;
        }
      }
    }
  }

  sendRelay(u, codec) {
    if (!this.relayTo.size) return;
    u[0] = 1; u[1] = codec; u[2] = this.seq & 255; u[3] = (this.seq >> 8) & 255;
    this.seq = (this.seq + 1) & 0xffff;
    this.stats.relaySent++;
    this.net.sendBinary?.(u);
  }

  // ---- relay: receiving
  onRelayPacket(buf) {
    if (this.stopped || !this.enabled || !this.ctx || !vset().hear) return;
    const pk = parseRelay(buf);
    if (!pk || this.peers.get(pk.from)?.state !== 'relay') return;
    const p = this.game.players.get(pk.from);
    if (!p || this.isMuted(p)) return;
    this.stats.relayGot++;
    const sp = this.speaker(pk.from);
    if (pk.codec === CODEC_MULAW) this.playPcm(sp, mulawDecodeBlock(pk.data), MULAW_RATE);
    else if (pk.codec === CODEC_OPUS && this.opusDec) {
      if (!sp.dec || sp.dec.state === 'closed') {
        sp.dec = new AudioDecoder({
          output: (ad) => {
            const f = new Float32Array(ad.numberOfFrames);
            ad.copyTo(f, { planeIndex: 0, format: 'f32-planar' });
            const rate = ad.sampleRate;
            ad.close();
            if (this.speakers.get(sp.id) === sp) this.playPcm(sp, f, rate);
          },
          error: () => { sp.dec = null; },
        });
        sp.dec.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 1 });
        sp.decTs = 0;
      }
      sp.dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: sp.decTs, data: pk.data.slice() }));
      sp.decTs += 20000;
    }
  }

  // a small jitter buffer: blocks play back to back, ~80 ms behind
  playPcm(sp, f32, rate) {
    const ctx = this.ctx;
    const b = ctx.createBuffer(1, f32.length, rate);
    b.copyToChannel(f32, 0);
    const src = ctx.createBufferSource();
    src.buffer = b;
    src.connect(sp.input);
    const now = ctx.currentTime;
    if (sp.nextT < now + 0.01 || sp.nextT > now + 0.5) sp.nextT = now + 0.08;
    src.start(sp.nextT);
    sp.nextT += b.duration;
  }

  // ---- playback: a 3D sound source per speaker at their head
  speaker(id) {
    let sp = this.speakers.get(id);
    if (sp) return sp;
    const ctx = this.ctx;
    const input = ctx.createGain();
    const an = ctx.createAnalyser();
    an.fftSize = 512;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 20000;
    const pan = ctx.createPanner();
    pan.panningModel = 'HRTF';
    pan.distanceModel = 'linear'; // full volume to FULL_RANGE, silent at HEAR_RANGE
    pan.refDistance = FULL_RANGE;
    pan.maxDistance = HEAR_RANGE;
    pan.rolloffFactor = 1;
    input.connect(an);
    input.connect(gain).connect(lp).connect(pan).connect(this.audio.buses?.voicechat || this.audio.master);
    // a little of the voice goes to the room's reverb (environmental
    // audio; capped so it stays easy to understand)
    const send = ctx.createGain();
    send.gain.value = 0;
    if (this.audio.verbIn) gain.connect(send).connect(this.audio.verbIn);
    sp = { id, input, an, gain, lp, pan, send, buf: new Float32Array(512), level: 0, occ: 1, occLp: 20000, occWet: 1, occAt: 0, nextT: 0, audible: false, deadAt: 0 };
    this.speakers.set(id, sp);
    return sp;
  }

  // WebRTC audio. Chrome only feeds a remote stream into WebAudio while a
  // media element plays it too, so it also goes to a muted <audio>.
  attachStream(id, stream) {
    const sp = this.speaker(id);
    if (sp.stream === stream) return;
    this.detachStream(id);
    sp.stream = stream;
    sp.el = new window.Audio();
    sp.el.muted = true;
    sp.el.srcObject = stream;
    sp.el.play().catch(() => {});
    sp.src = this.ctx.createMediaStreamSource(stream);
    sp.src.connect(sp.input);
  }

  detachStream(id) {
    const sp = this.speakers.get(id);
    if (!sp?.stream) return;
    try { sp.src.disconnect(); } catch { /* gone */ }
    sp.el.pause();
    sp.el.srcObject = null;
    sp.stream = sp.src = sp.el = null;
  }

  removeSpeaker(id) {
    const sp = this.speakers.get(id);
    if (!sp) return;
    this.detachStream(id);
    try { sp.dec?.close(); } catch { /* closed */ }
    try { sp.input.disconnect(); sp.pan.disconnect(); sp.send.disconnect(); } catch { /* gone */ }
    this.speakers.delete(id);
  }

  // move every speaker's source to their head, set its volume and
  // muffling; returns the names of who's talking
  place(dt, t, v) {
    const g = this.game, me = g.players.get(this.myId), L = this.audio.listener.pos;
    const ct = this.ctx.currentTime;
    const meSpec = me?.team === 'spectator';
    const talkers = [];
    for (const sp of this.speakers.values()) {
      const p = g.players.get(sp.id);
      if (!p) { this.removeSpeaker(sp.id); continue; }
      sp.an.getFloatTimeDomainData(sp.buf);
      let s = 0;
      for (let i = 0; i < sp.buf.length; i++) s += sp.buf[i] * sp.buf[i];
      const rms = Math.sqrt(s / sp.buf.length);
      sp.level = rms > sp.level ? rms : sp.level + (rms - sp.level) * Math.min(1, dt * 6);
      let audible = this.enabled && v.hear && !this.isMuted(p) && this.audience(me, p, v);
      let pos;
      if (meSpec && p.team === 'spectator') {
        pos = L; // spectators aren't in the arena: a radio between them
        sp.occ = 1; sp.occLp = 20000; sp.occWet = 0;
      } else {
        const r = p.render;
        pos = [r.o[0], r.o[1], r.o[2] + (p.model?.topZ ?? 34) - 6];
        // the dead: heard at their body for a few seconds (last words, not
        // callouts from beyond); a dead listener still hears everyone
        if (r.d || p.dead) { sp.deadAt ||= t; if (!g.me.dead && t - sp.deadAt > DEAD_TALK) audible = false; } else sp.deadAt = 0;
        const d = Math.hypot(pos[0] - L[0], pos[1] - L[1], pos[2] - L[2]);
        // walls: quieter and muffled (a world trace, a few times a second).
        // With environmental audio: the same occlusion as every other
        // sound (how deep behind walls, audio-env.js) and more reverb.
        if (t > sp.occAt) {
          sp.occAt = t + 150 + Math.random() * 100;
          if (this.audio.envOn && this.audio.world) {
            const P = occlusionParams(d < HEAR_RANGE ? this.audio.occlusion(pos) : 0);
            sp.occ = P.gain; sp.occLp = Math.max(1000, P.lp); sp.occWet = P.wet;
          } else {
            sp.occ = d < HEAR_RANGE && g.world?.trace && g.world.trace(L, pos, undefined, undefined, null, -1, MASK_SHOT).fraction < 0.98 ? 0.45 : 1;
            sp.occLp = sp.occ < 1 ? 900 : 20000; sp.occWet = 0;
          }
        }
        sp.dist = d;
      }
      const pp = sp.pan;
      if (pp.positionX) {
        pp.positionX.setTargetAtTime(pos[0], ct, 0.03); pp.positionY.setTargetAtTime(pos[2], ct, 0.03); pp.positionZ.setTargetAtTime(-pos[1], ct, 0.03);
      } else pp.setPosition(pos[0], pos[2], -pos[1]);
      sp.gain.gain.setTargetAtTime(audible ? sp.occ : 0, ct, 0.05);
      const air = Math.max(3500, Math.min(20000, 20000 * Math.exp(-(sp.dist || 0) / 1800)));
      sp.lp.frequency.setTargetAtTime(Math.min(air, sp.occLp), ct, 0.08);
      // reverb send: more when far or hidden, never more than VOICE_WET
      const wet = audible && this.audio.envOn ? Math.min(VOICE_WET, 0.05 * (1 + Math.min(1, (sp.dist || 0) / 1000)) * sp.occWet) * (this.audio.mix?.voicechat ?? 1) : 0;
      sp.send.gain.setTargetAtTime(wet, ct, 0.1);
      sp.audible = audible && (sp.dist ?? 0) < HEAR_RANGE;
      if (this.talking(sp.id)) talkers.push(p.name);
    }
    return talkers;
  }

  // ---- for the game and the HUD
  talking(id) {
    if (id === this.myId) return this.tx;
    const sp = this.speakers.get(id);
    return !!sp && sp.audible && sp.level > TALK_LEVEL;
  }
  // 0..1: opens the beast's mouth
  mouth(id) {
    const sp = this.speakers.get(id);
    return sp && sp.audible && sp.level > TALK_LEVEL ? Math.min(1, sp.level * 10) : 0;
  }
  // scoreboard / player list: 'talk', 'mute', 'on' or null
  state(id) {
    if (id === this.myId) return this.enabled ? (this.tx ? 'talk' : 'on') : null;
    const p = this.game.players.get(id);
    if (this.isMuted(p)) return 'mute';
    if (this.talking(id)) return 'talk';
    return this.voiceOn.has(id) ? 'on' : null;
  }
  link(id) { return this.peers.get(id)?.state || null; }

  setMuted(id, on) {
    const p = this.game.players.get(id);
    if (!p) return;
    if (on) this.mutes.add(p.name); else this.mutes.delete(p.name);
    saveMutes(this.mutes);
    if (on) { this.drop(id, true); this.backoff.set(id, performance.now() + 2000); }
  }

  stop() {
    if (this.stopped) return;
    for (const id of [...this.peers.keys()]) this.drop(id, true);
    for (const id of [...this.speakers.keys()]) this.removeSpeaker(id);
    this.setTx(false);
    this.stopEncoder();
    if (this.enabled) this.net.send({ type: 'voice', on: false });
    this.stopped = true;
    offSettingsChange(this.onSettings);
    for (const type of ['rtc', 'voice', 'vrq']) this.net.on(type, () => {});
    this.net.onBinary = null;
    mic.release('game');
    this.hud.voiceTx?.(null, []);
  }
}

// ---------------------------------------------------------------- pause menu: who's on voice, mute buttons

export function renderVoicePanel(box, game) {
  const vc = game?.voiceChat;
  box.classList.toggle('hidden', !vc);
  if (!vc) return;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const key = keyLabel(settings.binds.voice?.[0]);
  let html = `<div class="lbl">Voice chat</div>`;
  if (!vc.enabled) html += `<p class="hint">Off. Turn it on in Settings, then hold ${esc(key)} to talk.</p>`;
  else html += `<p class="hint">${vset().mode === 'vad' ? 'Voice activation' : `Hold ${esc(key)} to talk`}. Others hear you from your beast, within about 1500 units.</p>`;
  const list = [...game.players.values()].filter((p) => p.id !== game.myId && vc.voiceOn.has(p.id));
  if (vc.enabled && !list.length) html += '<p class="hint">Nobody else here has voice chat on.</p>';
  html += list.map((p) => {
    const muted = vc.isMuted(p), link = vc.link(p.id);
    const via = link === 'relay' ? 'via server' : link === 'connected' ? 'direct' : link ? 'connecting' : 'out of range';
    return `<div class="vrow${muted ? ' muted' : ''}"><span class="vname">${esc(p.name)}</span><span class="hint">${muted ? 'muted' : via}</span>` +
      `<button class="btn ghost small" data-mute="${p.id}">${muted ? 'Unmute' : 'Mute'}</button></div>`;
  }).join('');
  box.innerHTML = html;
  for (const b of box.querySelectorAll('[data-mute]')) {
    b.onclick = () => {
      const id = Number(b.dataset.mute);
      vc.setMuted(id, !vc.isMuted(game.players.get(id)));
      renderVoicePanel(box, game);
    };
  }
}

// ---------------------------------------------------------------- settings: the voice chat section

export function initVoiceSettings(audio) {
  mic.attach(audio);
  const $ = (id) => document.getElementById(id);
  const status = $('voice-status');
  let testing = false, raf = 0;

  const showStatus = (text, kind = '') => { status.textContent = text; status.className = `hint voice-status ${kind}`; };
  const modeUI = () => {
    const v = vset();
    $('vad-row').classList.toggle('hidden', v.mode !== 'vad');
    $('mic-thresh').style.left = `${Math.min(100, (v.threshold / 0.3) * 100)}%`;
    $('mic-thresh').classList.toggle('hidden', v.mode !== 'vad');
    const ptt = $('set-voice-mode').querySelector('option[value=ptt]');
    ptt.textContent = `Push to talk (hold ${keyLabel(settings.binds.voice?.[0]) || 'V'})`;
  };

  async function fillDevices() {
    const sel = $('set-mic');
    let list = [];
    try { list = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput'); } catch { /* no API */ }
    const real = list.filter((d) => d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications');
    const cur = vset().micId;
    sel.innerHTML = '<option value="">Default microphone</option>' +
      real.map((d, i) => `<option value="${d.deviceId.replace(/"/g, '&quot;')}">${(d.label || `Microphone ${i + 1}`).replace(/[<>&]/g, '')}</option>`).join('');
    // the saved mic is gone: the default is used (the setting stays, in case it comes back)
    sel.value = real.some((d) => d.deviceId === cur) ? cur : '';
    return { list, labelled: real.some((d) => d.label) };
  }

  async function refreshStatus() {
    if (mic.error) { showStatus(mic.message(), 'bad'); return; }
    const perm = await mic.permission();
    const { list, labelled } = await fillDevices();
    if (perm === 'denied') showStatus(MIC_ERRORS.denied, 'bad');
    else if (perm === 'granted' && !list.length) showStatus(MIC_ERRORS.notfound, 'bad');
    else if (!labelled && list.length) showStatus('Microphone names appear once you allow the mic (press Test mic).');
    else showStatus(vset().enabled ? `Ready. In a match, ${vset().mode === 'vad' ? 'talk and it transmits' : `hold ${keyLabel(settings.binds.voice?.[0])} to talk`}.` : 'Voice chat is off.');
  }

  function meter() {
    raf = 0;
    if (!testing) return;
    const lv = mic.level();
    const v = vset();
    $('mic-level').style.width = `${Math.min(100, (lv / 0.3) * 100)}%`;
    $('mic-meter').classList.toggle('hot', v.mode === 'vad' ? lv > v.threshold : lv > TALK_LEVEL);
    raf = requestAnimationFrame(meter);
  }

  async function startTest() {
    const v = vset();
    if (!v.enabled || !v.speak) { showStatus(!v.enabled ? 'Voice chat is off: turn it on to use the microphone.' : '"Let others hear me" is off: the microphone stays closed.'); return; }
    audio.unlock();
    testing = true;
    $('mic-test').textContent = 'Stop test';
    showStatus('Opening the microphone…');
    mic.hot('test', true);
    const ok = await mic.acquire('test');
    if (!testing) { mic.release('test'); return; }
    if (!ok) { stopTest(); showStatus(mic.message(), 'bad'); return; }
    mic.hot('test', true);
    fillDevices();
    showStatus(vset().loopback ? 'Testing: you hear yourself. Watch for feedback on speakers.' : 'Testing: speak and watch the meter.', 'ok');
    if (!raf) raf = requestAnimationFrame(meter);
  }

  function stopTest() {
    testing = false;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    mic.hot('test', false);
    mic.release('test');
    $('mic-test').textContent = 'Test mic';
    $('mic-level').style.width = '0%';
    $('mic-meter').classList.remove('hot');
  }

  const restartIfOpen = () => { if (mic.stream) mic.restart().then(() => { if (testing) mic.hot('test', true); }); };

  $('mic-test').onclick = () => { if (testing) { stopTest(); refreshStatus(); } else startTest(); };
  $('set-voice').onchange = async () => {
    const on = $('set-voice').checked;
    setVoice({ enabled: on });
    $('voice-body').classList.toggle('off', !on);
    if (!on) { stopTest(); refreshStatus(); return; }
    if (!vset().speak) { refreshStatus(); return; }
    // ask for the mic now (a click), not in the middle of a fight
    audio.unlock();
    showStatus('Asking for the microphone…');
    const ok = await mic.acquire('probe');
    mic.release('probe');
    if (ok) refreshStatus();
    else showStatus(`${mic.message()} You can still hear others.`, 'bad');
  };
  $('set-mic').onchange = () => { setVoice({ micId: $('set-mic').value }); restartIfOpen(); };
  $('set-ns').onchange = () => { setVoice({ noiseSuppression: $('set-ns').checked }); restartIfOpen(); };
  $('set-ec').onchange = () => { setVoice({ echoCancellation: $('set-ec').checked }); restartIfOpen(); };
  $('set-mic-gain').oninput = () => { setVoice({ micGain: Number($('set-mic-gain').value) }); mic.applySettings(); };
  $('set-loopback').onchange = () => { setVoice({ loopback: $('set-loopback').checked }); mic.applySettings(); };
  $('set-voice-mode').onchange = () => { setVoice({ mode: $('set-voice-mode').value }); modeUI(); };
  $('set-vad').oninput = () => { setVoice({ threshold: Number($('set-vad').value) }); modeUI(); };
  $('set-voice-hear').onchange = () => setVoice({ hear: $('set-voice-hear').checked });
  $('set-voice-speak').onchange = () => {
    setVoice({ speak: $('set-voice-speak').checked });
    if (!$('set-voice-speak').checked && testing) { stopTest(); refreshStatus(); }
  };
  $('set-voice-team').onchange = () => setVoice({ teamOnly: $('set-voice-team').checked });
  $('set-voice-relay').onchange = () => setVoice({ relayOnly: $('set-voice-relay').checked });
  $('set-vol-voicechat').oninput = () => {
    settings.mix = { ...settings.mix, voicechat: Number($('set-vol-voicechat').value) };
    audio.setMix(settings.mix);
    saveSettings();
  };
  navigator.mediaDevices?.addEventListener?.('devicechange', () => { if (!$('settings').classList.contains('hidden')) fillDevices(); });

  return {
    opened() {
      const v = vset();
      $('set-voice').checked = v.enabled;
      $('set-voice-hear').checked = v.hear;
      $('set-voice-speak').checked = v.speak;
      $('set-ns').checked = v.noiseSuppression;
      $('set-ec').checked = v.echoCancellation;
      $('set-mic-gain').value = v.micGain;
      $('set-loopback').checked = v.loopback;
      $('set-voice-mode').value = v.mode;
      $('set-vad').value = v.threshold;
      $('set-voice-team').checked = v.teamOnly;
      $('set-voice-relay').checked = v.relayOnly;
      $('set-vol-voicechat').value = settings.mix?.voicechat ?? 1;
      $('voice-body').classList.toggle('off', !v.enabled);
      modeUI();
      refreshStatus();
    },
    // the test (and its mic) ends with the settings screen
    closed() { if (testing) stopTest(); },
  };
}
