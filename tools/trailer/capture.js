// Fast trailer capture: renders client/trailer.html inside the page and
// encodes it there (WebCodecs), instead of a screenshot per frame.
//
// render.js steps one frame per round trip and screenshots it (the GPU
// read-back, JPEG encode and base64 transfer of every 1080p frame cost
// ~1 s). Here the frame loop runs in the page: each frame the engine canvas
// (with its CSS filter) and the overlay canvas are composited onto one
// canvas, wrapped in a VideoFrame and fed to a VideoEncoder (H.264, high
// bitrate: an intermediate for ffmpeg's final encode). Encoded chunks
// stream to Node in batches and are written as a raw Annex B .h264 file.
// Headless Chromium has no hardware video encoder; the software one runs on
// its own threads, alongside the rendering.
//
//   node tools/trailer/capture.js [--dir X:/KODE/beastwars-trailer] [--url http://127.0.0.1:3140]
//        [--w 1920 --h 1080 --fps 30] [--from 0 --to 102.5] [--out trailer.h264] [--mbps 40] [--page trailer.html]
//
// Writes <dir>/<out> and <dir>/events.json (the sound events for mix.py),
// like render.js. Needs a Beastwars server and Playwright (PLAYWRIGHT_DIR).
import fs from 'node:fs';
import path from 'node:path';
import { gpuLaunchOptions } from '../gpubrowser.js';
import { chromium, dir, FPS, H, openTrailer, opt, readJson, W, writeEvents } from './shared.js';

const out = path.join(dir, opt('out', 'trailer.h264'));
const mbps = Number(opt('mbps', 40));
const pageName = opt('page', 'trailer.html'); // the dev page to film (e.g. strafe.html)

const timeline = readJson('timeline.json');
const words = readJson('words.json');

// the full Chromium build with the hardware GPU (the headless shell renders in software)
const browser = await chromium.launch(gpuLaunchOptions(['--enable-gpu-rasterization']));
const page = await browser.newPage({ viewport: { width: W, height: H } });
const fd = fs.openSync(out, 'w');
let bytes = 0;
await page.exposeFunction('__trailerChunks', (b64list) => {
  for (const b64 of b64list) { const buf = Buffer.from(b64, 'base64'); fs.writeSync(fd, buf); bytes += buf.length; }
});
const t0 = Date.now();
await page.exposeFunction('__trailerLog', (s) => console.log(s));

const { total, first, last } = await openTrailer(page, timeline, words, pageName);
console.log(`capturing frames ${first}..${last - 1} of ${total} at ${W}x${H} @ ${FPS} fps, H.264 ${mbps} Mb/s -> ${out}`);

const result = await page.evaluate(async ({ first, last, W, H, FPS, mbps }) => {
  const gl = document.getElementById('c'), ov = document.getElementById('ov');
  const comp = new OffscreenCanvas(W, H);
  const cx = comp.getContext('2d', { alpha: false });
  const pending = [];
  let failed = null;
  const enc = new VideoEncoder({
    output: (chunk) => {
      const buf = new Uint8Array(chunk.byteLength);
      chunk.copyTo(buf);
      let s = '';
      for (let k = 0; k < buf.length; k += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(k, k + 0x8000));
      pending.push(btoa(s));
    },
    error: (e) => { failed = e.message; },
  });
  enc.configure({ codec: 'avc1.640034', width: W, height: H, bitrate: mbps * 1e6, framerate: FPS, bitrateMode: 'variable', latencyMode: 'quality', avc: { format: 'annexb' } });
  const flush = async () => { if (pending.length) await window.__trailerChunks(pending.splice(0)); };
  let lastSection = null;
  const tStart = performance.now();
  for (let i = first; i < last; i++) {
    if (failed) break;
    const r = await window.trailer.renderFrame(i);
    if (r.section !== lastSection) { await window.__trailerLog(`  ${r.t.toFixed(2)} s  ${r.section}`); lastSection = r.section; }
    // the engine canvas (with whatever CSS filter the section gave it), then the overlays
    cx.filter = gl.style.filter || 'none';
    cx.drawImage(gl, 0, 0, W, H);
    cx.filter = 'none';
    cx.drawImage(ov, 0, 0, W, H);
    const frame = new VideoFrame(comp, { timestamp: Math.round(((i - first) * 1e6) / FPS), duration: Math.round(1e6 / FPS) });
    enc.encode(frame, { keyFrame: (i - first) % (FPS * 2) === 0 });
    frame.close();
    // keep the encoder's queue short, and hand finished chunks to Node
    while (enc.encodeQueueSize > 6) await new Promise((res) => setTimeout(res, 2));
    if (pending.length >= 8) await flush();
    if ((i - first) % 150 === 149) {
      const per = (performance.now() - tStart) / 1000 / (i - first + 1);
      await window.__trailerLog(`  frame ${i + 1}/${last}  ${per.toFixed(3)} s/frame  eta ${Math.round(per * (last - i - 1))} s`);
    }
  }
  await enc.flush();
  await flush();
  enc.close();
  return { failed, events: window.trailer.events };
}, { first, last, W, H, FPS, mbps });

fs.closeSync(fd);
if (result.failed) console.log('encoder error:', result.failed);
writeEvents(result.events);
console.log(`done in ${Math.round((Date.now() - t0) / 1000)} s: ${(bytes / 1e6).toFixed(1)} MB, ${result.events.length} sound events`);
await browser.close();
