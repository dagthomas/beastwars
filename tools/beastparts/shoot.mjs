// Screenshot client/lineup.html on the real GPU (see CLAUDE.md):
//   node tools/beastparts/shoot.mjs out.png "presets=wolf,bear&view=front" [width height]
// Starts its own server on a spare port and stops it afterwards.
import { servedGpuPage } from '../gpubrowser.js';

const [out, query = '', w = '1600', h = '700'] = process.argv.slice(2);
const { base, page, errors, close } = await servedGpuPage('lineup.html', { width: +w, height: +h });
try {
  await page.goto(`${base}/${process.env.PAGE || 'lineup.html'}?${query}`);
  try {
    await page.waitForFunction(() => window.ready, null, { timeout: 60000 });
  } catch (e) {
    console.log(`page never got ready:\n${errors.join('\n')}`);
    throw e;
  }
  await page.evaluate(() => window.settle(2.5));
  await page.waitForTimeout(400);
  await page.screenshot({ path: out });
  if (process.env.STATS) console.log(JSON.stringify(await page.evaluate(() => window.stats())));
  if (errors.length) console.log('page errors:\n' + errors.join('\n'));
} finally {
  await close();
}
