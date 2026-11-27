// What the trailer's capture scripts share (render.js, capture.js, extras.js):
// their options, Playwright and the trailer page.
import fs from 'node:fs';
import path from 'node:path';
import { loadChromium } from '../gpubrowser.js';

const args = process.argv.slice(2);
export const opt = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : d; };
export const dir = opt('dir', 'X:/KODE/beastwars-trailer');
export const url = opt('url', 'http://127.0.0.1:3140');
export const W = Number(opt('w', 1920)), H = Number(opt('h', 1080)), FPS = Number(opt('fps', 30));
export const from = Number(opt('from', 0)), to = opt('to', null);
export const framesDir = path.join(dir, opt('frames', 'frames'));
// (PLAYWRIGHT_DIR: a folder whose node_modules has it)
export const chromium = loadChromium(process.cwd());

export const readJson = (name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));

// the sound events of the frames filmed, for mix.py
export const writeEvents = (events) => fs.writeFileSync(path.join(dir, `events${from || to != null ? `_${from}-${to ?? 'end'}` : ''}.json`), JSON.stringify(events));

// The trailer page (client/trailer.html, or another dev page) at W x H,
// with the timeline and the voice-over's words handed in before it boots.
// Returns its frame count and the frames [first, last) that --from / --to ask for.
export async function openTrailer(page, timeline, words, pageName = 'trailer.html') {
  await page.addInitScript(([tl, w]) => {
    Element.prototype.requestPointerLock = () => Promise.resolve();
    Document.prototype.exitPointerLock = () => {};
    window.TRAILER_TIMELINE = tl;
    window.TRAILER_WORDS = w;
  }, [timeline, words]);
  page.on('pageerror', (e) => console.log('[pageerror]', e.message));
  page.on('console', (m) => { if (m.type() === 'error') console.log('[console]', m.text().slice(0, 240)); });
  await page.goto(`${url}/${pageName}?w=${W}&h=${H}&fps=${FPS}`);
  await page.waitForFunction(() => window.trailer?.ready, null, { timeout: 120000 });
  const total = await page.evaluate(() => window.trailer.frames);
  const first = Math.round(from * FPS), last = to != null ? Math.min(total, Math.round(Number(to) * FPS)) : total;
  return { total, first, last };
}
