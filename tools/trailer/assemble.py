"""Final trailer assembly: the engine capture (capture.js), with the archive
footage clip over the inspiration section and the EXTRAS frames (extras.js)
cut in at their section, the mix on top, encoded for delivery.

    python tools/trailer/assemble.py [dir=X:/KODE/beastwars-trailer]

Reads <dir>/timeline.json for the cut points and writes
<dir>/beastwars_trailer.mp4 (H.264 CRF 18, AAC 192k, faststart).
"""
import json, os, subprocess, sys

DIR = sys.argv[1] if len(sys.argv) > 1 else 'X:/KODE/beastwars-trailer'
FFMPEG = os.environ.get('FFMPEG', 'C:/Users/dagth/AppData/Local/com.debpalash.omnivoice-studio/tools/ffmpeg.exe')
tl = json.load(open(os.path.join(DIR, 'timeline.json')))
fps = tl['fps']
sec = {s['id']: s for s in tl['sections']}
total = round(tl['duration'] * fps)
f = lambda t: round(t * fps)
a0, a1 = f(sec['inspiration']['start']), f(sec['inspiration']['end'])  # archive footage
x0, x1 = f(sec['extras']['start']), f(sec['extras']['end'])  # extras frames

norm = 'scale=1920:1080,setsar=1,fps=30,format=yuv420p'
fc = (
    f'[0:v]trim=start_frame=0:end_frame={a0},setpts=PTS-STARTPTS,{norm}[p1];'
    f'[1:v]trim=end_frame={a1 - a0},setpts=PTS-STARTPTS,{norm}[p2];'
    f'[0:v]trim=start_frame={a1}:end_frame={x0},setpts=PTS-STARTPTS,{norm}[p3];'
    f'[2:v]trim=end_frame={x1 - x0},setpts=PTS-STARTPTS,{norm}[p4];'
    f'[0:v]trim=start_frame={x1}:end_frame={total},setpts=PTS-STARTPTS,{norm}[p5];'
    '[p1][p2][p3][p4][p5]concat=n=5:v=1:a=0[v]'
)
out = os.path.join(DIR, 'beastwars_trailer.mp4')
cmd = [FFMPEG, '-y', '-v', 'error',
       '-r', str(fps), '-i', os.path.join(DIR, 'trailer_final.h264'),
       '-i', os.path.join(DIR, 'archive_clip.mp4'),
       '-framerate', str(fps), '-start_number', str(x0), '-i', os.path.join(DIR, 'extras_frames', '%05d.jpg'),
       '-i', os.path.join(DIR, 'mix.wav'),
       '-filter_complex', fc, '-map', '[v]', '-map', '3:a',
       '-c:v', 'libx264', '-preset', 'slow', '-crf', '18', '-pix_fmt', 'yuv420p',
       '-c:a', 'aac', '-b:a', '192k', '-t', f"{tl['duration']}", '-movflags', '+faststart', out]
print(f'cuts: engine 0-{a0}, archive {a1 - a0} frames, engine {a1}-{x0}, extras {x0}-{x1}, engine {x1}-{total}')
subprocess.run(cmd, check=True)
print('wrote', out)
