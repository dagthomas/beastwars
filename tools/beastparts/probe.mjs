// Run a snippet in client/lineup.html on the real GPU and print its result:
//   node tools/beastparts/probe.mjs "presets=bear" "return window.stats()"
// The snippet sees `actors` through window.__actors (see lineup.html).
import { servedGpuPage } from '../gpubrowser.js';

const [query = '', body = 'return null'] = process.argv.slice(2);
const { base, page, errors, close } = await servedGpuPage('lineup.html', { width: 800, height: 500 }, true);
try {
  await page.goto(`${base}/${process.env.PAGE || 'lineup.html'}?${query}`);
  await page.waitForFunction(() => window.ready, null, { timeout: 60000 });
  await page.evaluate(() => window.settle(1));
  console.log(JSON.stringify(await page.evaluate(`(async () => { ${body} })()`), null, 1));
  if (errors.length) console.log('page errors:\n' + errors.join('\n'));
} finally {
  await close();
}
