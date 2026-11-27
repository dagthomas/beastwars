// The rig bench (client/rig.html) on the real GPU: let the beasts run their
// lanes, ragdoll them all, and screenshot before and after:
//   node tools/beastparts/rigshot.mjs X:/screens/rig "presets=wolf,bear,frog"
import { servedGpuPage } from '../gpubrowser.js';

const [out, query = ''] = process.argv.slice(2);
const { base, page, errors, close } = await servedGpuPage('rig.html', { width: 1600, height: 900 });
try {
  await page.goto(`${base}/rig.html?${query}`);
  await page.waitForTimeout(15000);
  console.log('errors so far:', errors.join(' | ').slice(0, 1500));
  await page.screenshot({ path: `${out}_run.png` });
  await page.click('#kill');
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `${out}_dead.png` });
  if (errors.length) console.log('page errors:\n' + errors.join('\n'));
} finally {
  await close();
}
