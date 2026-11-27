"""Trailer audio: voice-over, the game's own music (ducked under the voice)
and every sound the fight made (events.json from tools/trailer/render.js),
pitched down when it happened in bullet-time. Writes <dir>/mix.wav.

    python tools/trailer/mix.py [dir=X:/KODE/beastwars-trailer] [events=events.json]
"""
import json, os, subprocess, sys
import numpy as np

DIR = sys.argv[1] if len(sys.argv) > 1 else 'X:/KODE/beastwars-trailer'
EVENTS = sys.argv[2] if len(sys.argv) > 2 else 'events.json'
# re-rendered ranges: events_A-B.json replaces the base log's events in [A, B)
PATCHES = sys.argv[3:]
REPO = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..')
SND = os.path.join(REPO, 'client', 'sounds')
FFMPEG = os.environ.get('FFMPEG', 'C:/Users/dagth/AppData/Local/com.debpalash.omnivoice-studio/tools/ffmpeg.exe')
SR = 48000

def load(path):
    raw = subprocess.run([FFMPEG, '-v', 'error', '-i', path, '-f', 'f32le', '-ac', '2', '-ar', str(SR), '-'], capture_output=True, check=True).stdout
    return np.frombuffer(raw, dtype=np.float32).reshape(-1, 2).copy()

def pitch(x, f):
    """resample: f < 1 is slower and lower"""
    if abs(f - 1) < 1e-3: return x
    n = int(len(x) / f)
    src = np.arange(n) * f
    return np.stack([np.interp(src, np.arange(len(x)), x[:, c]) for c in range(2)], axis=1).astype(np.float32)

def add(bus, x, t, gain=1.0):
    i = int(t * SR)
    if i >= len(bus): return
    n = min(len(x), len(bus) - i)
    bus[i:i + n] += x[:n] * gain

tl = json.load(open(os.path.join(DIR, 'timeline.json')))
N = int((tl['duration'] + 0.5) * SR)
vo_bus, sfx_bus, mus_bus = (np.zeros((N, 2), np.float32) for _ in range(3))

# ---- voice-over
voiced = np.zeros(N, np.float32)
# (a list of {id, start}, or a map id -> start: the optimization video's)
vo_list = tl['vo'] if isinstance(tl['vo'], list) else [{'id': k, 'start': s} for k, s in tl['vo'].items()]
for v in vo_list:
    x = load(os.path.join(DIR, 'vo', v['id'] + '.wav'))
    add(vo_bus, x, v['start'])
    i = int(v['start'] * SR)
    voiced[i:i + len(x)] = 1

# ---- music: one of the game's tracks (MUSIC, default the battle track),
# looped with a crossfade when it's shorter than the video, at MUSIC_GAIN,
# ducked under the voice
def looped(x, n, fade=int(2.0 * SR)):
    if len(x) >= n: return x[:n]
    out = np.zeros((n, 2), np.float32)
    ramp = np.linspace(0, 1, fade, dtype=np.float32)[:, None]
    pos = 0
    while pos < n:
        seg = x.copy()
        if pos: seg[:fade] *= ramp  # fade in over the last loop's fade-out
        if pos + len(seg) < n: seg[-fade:] *= ramp[::-1]
        m = min(len(seg), n - pos)
        out[pos:pos + m] += seg[:m]
        pos += len(seg) - fade
    return out
music = looped(load(os.path.join(SND, 'music', os.environ.get('MUSIC', 'battle1') + '.mp3')), N) * float(os.environ.get('MUSIC_GAIN', '1'))
K = int(0.25 * SR)  # smooth the gate: a moving average (cumulative sums)
cs = np.concatenate([[0], np.cumsum(voiced, dtype=np.float64)])
idx = np.arange(N)
duck = ((cs[np.minimum(idx + K // 2, N)] - cs[np.maximum(idx - K // 2, 0)]) / K).astype(np.float32)
env = 0.62 - 0.42 * np.clip(duck * 1.6, 0, 1)
fin, fout = int(0.6 * SR), int(2.5 * SR)
env[:fin] *= np.linspace(0, 1, fin)
env[N - fout:] *= np.linspace(1, 0, fout)
mus_bus[:len(music)] = music * env[:len(music), None]

# ---- sound effects
FILES = {
    'rocket_fire': 'sfx/rocket_0.mp3', 'plasma': 'sfx/plasma_0.mp3', 'plasma_hit': 'sfx/plasma_1.mp3', 'lg_start': 'sfx/lgstrike_0.mp3',
    'rail': 'sfx/rail_0.mp3', 'shotgun': 'sfx/shotgun_0.mp3', 'gib': 'sfx/gib_0.mp3', 'explode': 'sfx/explode_0.mp3',
    'slam': 'sfx/explode_1.mp3', 'freeze': 'sfx/rail_1.mp3', 'whoosh': 'sfx/rocket_1.mp3', 'tick': 'sfx/mg_0.mp3',
    'ding': 'sfx/plasma_0.mp3', 'kill': 'sfx/explode_0.mp3', 'fight': 'announcer/fight.mp3', 'medal': 'sfx/rail_0.mp3',
}
# extra treatment per cue: (pitch, gain, max length s)
CUE = {'slam': (0.62, 1.6, None), 'freeze': (0.75, 1.0, None), 'whoosh': (1.35, 0.9, None), 'tick': (1.6, 0.45, 0.06),
       'ding': (1.9, 0.6, 0.4), 'kill': (0.5, 1.2, None), 'fight': (1.0, 1.3, None), 'medal': (1.7, 0.5, None)}
cache = {}
events = json.load(open(os.path.join(DIR, EVENTS)))
import re
for pf in PATCHES:
    m = re.search(r'events_([\d.]+)-([\d.]+)\.json$', pf)
    lo, hi = float(m.group(1)), float(m.group(2))
    events = [e for e in events if not lo <= e['t'] < hi] + json.load(open(os.path.join(DIR, pf)))
    print(f'patched {lo}-{hi} from {pf}')
last = {}
used = 0
for e in sorted(events, key=lambda e: e['t']):
    name = e['name']
    if name not in FILES: continue
    if e['t'] - last.get(name, -9) < 0.06: continue  # (a burst of the same sound: once)
    last[name] = e['t']
    p, g, cut = CUE.get(name, (1.0, 1.0, None))
    p *= max(0.45, e.get('ts', 1) ** 0.3)  # bullet-time: slower and lower
    key = (name, round(p, 2))
    if key not in cache:
        x = load(os.path.join(SND, FILES[name]))
        if cut: x = x[:int(cut * SR)]
        cache[key] = pitch(x, p)
    add(sfx_bus, cache[key], e['t'], g * e.get('gain', 1) * (0.5 if name not in CUE else 0.8))
    used += 1
print(f'{used} sound events mixed')

def write(path, x):
    pcm = np.clip(x, -1, 1).astype('<f4').tobytes()
    subprocess.run([FFMPEG, '-v', 'error', '-y', '-f', 'f32le', '-ac', '2', '-ar', str(SR), '-i', '-', path], input=pcm, check=True)

# the fight steps back while the host talks (cues stay: they're cut to her words)
sfx_bus *= (1 - 0.62 * np.clip(duck * 1.6, 0, 1))[:, None]
for name, bus in [('bus_vo.wav', vo_bus), ('bus_sfx.wav', sfx_bus), ('bus_music.wav', mus_bus)]:
    write(os.path.join(DIR, name), bus)
# voice: cleaned up and compressed; effects limited; all together loudness-normalised
fc = ('[0]highpass=f=90,acompressor=threshold=-20dB:ratio=3.5:attack=4:release=140:makeup=4dB,aecho=0.8:0.6:24:0.10[v];'
      '[1]acompressor=threshold=-14dB:ratio=4:attack=2:release=80,volume=0.45[s];[2]volume=1.0[m];'
      '[v][s][m]amix=inputs=3:normalize=0,alimiter=limit=0.9,loudnorm=I=-14:TP=-1.5:LRA=11')
subprocess.run([FFMPEG, '-v', 'error', '-y', '-i', os.path.join(DIR, 'bus_vo.wav'), '-i', os.path.join(DIR, 'bus_sfx.wav'), '-i', os.path.join(DIR, 'bus_music.wav'),
                '-filter_complex', fc, '-ar', str(SR), os.path.join(DIR, 'mix.wav')], check=True)
print('wrote', os.path.join(DIR, 'mix.wav'))
