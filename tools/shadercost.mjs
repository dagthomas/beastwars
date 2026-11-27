// What each shader program costs a first visit: a bot match on the real
// GPU, then every program it holds compiled again one by one, cold (a
// define makes each source new to every cache), timed. Prints the slowest,
// the totals per kind and what drives them (point lights, size).
//   node tools/shadercost.mjs [--bots 4] [--top 40] [--json out.json]
import fs from 'node:fs';
import { botMatch, launchGpu, options, startServer, stubPointerLock } from './gpubrowser.js';

const opt = options({ bots: '4', top: '40', json: '' });
const PORT = 3200 + Math.floor(Math.random() * 600);
const server = startServer(PORT);
const browser = await launchGpu();
try {
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  await stubPointerLock(context);
  const page = await context.newPage();
  await botMatch(page, PORT, opt.bots, 8000);
  const rows = await page.evaluate(async () => {
    const r = window.__game.renderer, gl = r.getContext();
    const progs = r.info.programs.map((p) => {
      const sh = gl.getAttachedShaders(p.program) || [];
      const src = {};
      for (const s of sh) src[gl.getShaderParameter(s, gl.SHADER_TYPE) === gl.VERTEX_SHADER ? 'vs' : 'fs'] = gl.getShaderSource(s);
      return { name: p.name, key: p.cacheKey, usedTimes: p.usedTimes, ...src };
    });
    // compile them again cold, one at a time, synchronously
    const cv = document.createElement('canvas');
    const g = cv.getContext('webgl2');
    const out = [];
    let nonce = Math.random().toString(36).slice(2);
    for (const [i, p] of progs.entries()) {
      if (!p.vs || !p.fs) continue;
      const tag = (s) => s.replace(/^(#version[^\n]*\n)/, `$1#define COLD_${nonce}_${i} 1\n`);
      const t0 = performance.now();
      const vs = g.createShader(g.VERTEX_SHADER); g.shaderSource(vs, tag(p.vs)); g.compileShader(vs);
      const fs = g.createShader(g.FRAGMENT_SHADER); g.shaderSource(fs, tag(p.fs)); g.compileShader(fs);
      const pr = g.createProgram(); g.attachShader(pr, vs); g.attachShader(pr, fs); g.linkProgram(pr);
      const ok = g.getProgramParameter(pr, g.LINK_STATUS);
      const ms = performance.now() - t0;
      const num = (re) => Number((p.fs.match(re) || [])[1] || 0);
      out.push({
        i, ms: Math.round(ms), ok, name: p.name, usedTimes: p.usedTimes,
        point: num(/#define NUM_POINT_LIGHTS (\d+)/) || num(/NUM_POINT_LIGHTS (\d+)/),
        dir: num(/#define NUM_DIR_LIGHTS (\d+)/), shadows: num(/#define NUM_DIR_LIGHT_SHADOWS (\d+)/) + num(/#define NUM_POINT_LIGHT_SHADOWS (\d+)/),
        fsKB: Math.round(p.fs.length / 100) / 10, vsKB: Math.round(p.vs.length / 100) / 10,
        skin: /USE_SKINNING/.test(p.vs), inst: /USE_INSTANCING/.test(p.vs), fog: /USE_FOG/.test(p.fs), tonemap: /TONE_MAPPING/.test(p.fs),
        key: (p.key || '').slice(0, 140),
      });
      g.deleteProgram(pr); g.deleteShader(vs); g.deleteShader(fs);
    }
    return out;
  });
  rows.sort((a, b) => b.ms - a.ms);
  const total = rows.reduce((s, r) => s + r.ms, 0);
  console.log(`${rows.length} programs, ${Math.round(total)} ms compiled one after another (cold)`);
  const by = (f) => { const m = new Map(); for (const r of rows) { const k = f(r); const v = m.get(k) || { n: 0, ms: 0 }; v.n++; v.ms += r.ms; m.set(k, v); } return [...m].sort((a, b) => b[1].ms - a[1].ms); };
  console.log('\nby material type:');
  for (const [k, v] of by((r) => r.name)) console.log(`  ${String(Math.round(v.ms)).padStart(6)} ms  ${String(v.n).padStart(4)}  ${k}`);
  console.log('\nby point-light count:');
  for (const [k, v] of by((r) => r.point)) console.log(`  ${String(Math.round(v.ms)).padStart(6)} ms  ${String(v.n).padStart(4)}  ${k} point lights`);
  console.log('\nby tone mapping (screen vs bloom target):');
  for (const [k, v] of by((r) => r.tonemap)) console.log(`  ${String(Math.round(v.ms)).padStart(6)} ms  ${String(v.n).padStart(4)}  tonemap=${k}`);
  console.log(`\nslowest ${opt.top}:`);
  for (const r of rows.slice(0, Number(opt.top))) console.log(`  ${String(r.ms).padStart(5)} ms  ${r.name.padEnd(22)} pl=${r.point} fs=${r.fsKB}k skin=${+r.skin} inst=${+r.inst} used=${r.usedTimes}  ${r.key.slice(0, 90)}`);
  if (opt.json) fs.writeFileSync(opt.json, JSON.stringify(rows, null, 1));
} finally {
  await browser.close();
  server.kill();
}
