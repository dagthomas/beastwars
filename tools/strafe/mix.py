"""Audio for the strafe-jumping explainer: the narration at its timeline
starts, the game's menu music very quiet underneath (fading out at the end),
and the page's sound cues (the rocket jump's explosion), loudness-normalised.

    python tools/strafe/mix.py [dir=X:/KODE/beastwars-strafe]

Writes <dir>/mix.wav. Needs ffmpeg ($FFMPEG)."""
import json, os, subprocess, sys

DIR = sys.argv[1] if len(sys.argv) > 1 else 'X:/KODE/beastwars-strafe'
FFMPEG = os.environ.get('FFMPEG', 'ffmpeg')
SOUNDS = os.path.join(os.path.dirname(__file__), '../../client/sounds')
tl = json.load(open(os.path.join(DIR, 'timeline.json')))
events = json.load(open(os.path.join(DIR, 'events.json'))) if os.path.exists(os.path.join(DIR, 'events.json')) else []
dur = tl['duration']
inputs, filters, labels = [], [], []
for i, (vid, start) in enumerate(sorted(tl['vo'].items())):
    inputs += ['-i', os.path.join(DIR, 'vo', vid + '.wav')]
    ms = int(start * 1000)
    filters.append(f'[{i}:a]aresample=48000,pan=stereo|c0=c0|c1=c0,adelay={ms}|{ms}[v{i}]')
    labels.append(f'[v{i}]')
n = len(inputs) // 2
vo_mix = ''.join(labels) + f'amix=inputs={n}:normalize=0,highpass=f=80,acompressor=threshold=-20dB:ratio=3:attack=5:release=150:makeup=3dB[vo]'
inputs += ['-stream_loop', '-1', '-i', os.path.join(SOUNDS, 'music/menu.mp3')]
m = n
music = f'[{m}:a]aresample=48000,atrim=0:{dur},volume=0.075,afade=t=in:d=2,afade=t=out:st={dur - 4}:d=4[mus]'
sfx_labels = []
sfx_files = {'explode': 'sfx/explode_0.mp3'}
k = m + 1
for e in events:
    f = sfx_files.get(e['name'])
    if not f:
        continue
    inputs += ['-i', os.path.join(SOUNDS, f)]
    ms = int(e['t'] * 1000)
    filters.append(f'[{k}:a]aresample=48000,volume={0.35 * e.get("gain", 1):.3f},adelay={ms}|{ms}[s{k}]')
    sfx_labels.append(f'[s{k}]')
    k += 1
parts = ['[vo]', '[mus]'] + sfx_labels
graph = ';'.join(filters + [vo_mix, music] + [''.join(parts) + f'amix=inputs={len(parts)}:normalize=0:duration=longest,atrim=0:{dur},loudnorm=I=-15:TP=-1.5:LRA=11[out]'])
subprocess.run([FFMPEG, '-v', 'error', '-y', *inputs, '-filter_complex', graph, '-map', '[out]', '-ar', '48000', os.path.join(DIR, 'mix.wav')], check=True)
print('wrote', os.path.join(DIR, 'mix.wav'))
