// Renders the trailer (client/trailer.html) frame by frame with headless
// Chromium and writes numbered JPEGs plus the sound-event log for the mix.
//
//   node tools/trailer/render.js [--dir X:/KODE/beastwars-trailer] [--url http://127.0.0.1:3140]
//        [--w 1920 --h 1080 --fps 30] [--from 0 --to 102.5] [--frames frames] [--quality 92]
//
// Needs a Beastwars server (node server/index.js) and Playwright
// (PLAYWRIGHT_DIR: a folder whose node_modules has it).
import fs from 'node:fs';
import path from 'node:path';
import { chromium, FPS, framesDir, H, openTrailer, opt, readJson, W, writeEvents } from './shared.js';

const quality = Number(opt('quality', 92));

const timeline = readJson('timeline.json');
const words = readJson('words.json');
fs.mkdirSync(framesDir, { recursive: true });

const browser = await chromium.launch({ headless: true, channel: 'chromium', args: ['--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--use-angle=d3d11'] });
const page = await browser.newPage({ viewport: { width: W, height: H } });
const { total, first, last } = await openTrailer(page, timeline, words);
console.log(`rendering frames ${first}..${last - 1} of ${total} at ${W}x${H} @ ${FPS} fps -> ${framesDir}`);
const t0 = Date.now();
let lastSection = null;
for (let i = first; i < last; i++) {
  const r = await page.evaluate((n) => window.trailer.renderFrame(n), i);
  if (r.section !== lastSection) { console.log(`  ${r.t.toFixed(2)} s  ${r.section}`); lastSection = r.section; }
  await page.screenshot({ path: path.join(framesDir, `${String(i).padStart(5, '0')}.jpg`), type: 'jpeg', quality });
  if ((i - first) % 150 === 149) {
    const el = (Date.now() - t0) / 1000, per = el / (i - first + 1);
    console.log(`  frame ${i + 1}/${last}  ${per.toFixed(2)} s/frame  eta ${Math.round(per * (last - i - 1))} s`);
  }
}
const events = await page.evaluate(() => window.trailer.events);
writeEvents(events);
console.log(`done in ${Math.round((Date.now() - t0) / 1000)} s, ${events.length} sound events`);
await browser.close();
