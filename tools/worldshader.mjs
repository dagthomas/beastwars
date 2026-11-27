// How long the world material's shader takes to compile cold on this
// GPU's driver (ANGLE on Windows: D3D's FXC compiler, which unrolls and
// inlines), as written and with source edits to try. Real GPU (CLAUDE.md).
//   node tools/worldshader.mjs [--runs 2]
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { gotoRetry, launchGpu, options, startServer } from './gpubrowser.js';

const opt = options({ runs: '1' });
const PORT = 3200 + Math.floor(Math.random() * 600);
const server = startServer(PORT);
const browser = await launchGpu();
// [name, (fragment source) => edited source]
const VARIANTS = [
  ['as shipped', (s) => s],
];
try {
  const page = await browser.newPage();
  await gotoRetry(page, `http://127.0.0.1:${PORT}/mapview.html`, { waitUntil: 'domcontentloaded' });
  // (the client's own module: its path as a string, so tools don't resolve it here)
  const src = await page.evaluate(async (materialsJs) => {
    const THREE = await import('three');
    const { makeWorldMaterial } = await import(materialsJs);
    const r = new THREE.WebGLRenderer({ canvas: document.createElement('canvas') });
    const scene = new THREE.Scene();
    scene.add(new THREE.AmbientLight(0xffffff, 1));
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1], 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute([1, 1, 1, 1, 1, 1, 1, 1, 1], 3));
    g.setAttribute('aMat', new THREE.Float32BufferAttribute([0, 0, 0], 1));
    g.setAttribute('aFace', new THREE.Float32BufferAttribute(new Array(12).fill(0), 4));
    scene.add(new THREE.Mesh(g, makeWorldMaterial()));
    const cam = new THREE.PerspectiveCamera();
    r.compile(scene, cam);
    const gl = r.getContext();
    const p = r.info.programs.find((x) => /beast-world/.test(x.cacheKey));
    const out = {};
    for (const s of gl.getAttachedShaders(p.program)) out[gl.getShaderParameter(s, gl.SHADER_TYPE) === gl.VERTEX_SHADER ? 'vs' : 'fs'] = gl.getShaderSource(s);
    return out;
  }, '/render/materials.js');
  const VAR = process.env.VARIANTS ? (await import(pathToFileURL(path.resolve(process.env.VARIANTS)).href)).default : VARIANTS;
  for (let run = 0; run < Number(opt.runs); run++) {
    for (const [name, edit] of VAR) {
      const fs2 = edit(src.fs);
      const res = await page.evaluate(([vs, fs]) => {
        const g = document.createElement('canvas').getContext('webgl2');
        const nonce = '#define COLD_' + Math.random().toString(36).slice(2) + ' 1\n';
        const tag = (s) => s.replace(/^(#version[^\n]*\n)/, `$1${nonce}`);
        const t0 = performance.now();
        const a = g.createShader(g.VERTEX_SHADER); g.shaderSource(a, tag(vs)); g.compileShader(a);
        const b = g.createShader(g.FRAGMENT_SHADER); g.shaderSource(b, tag(fs)); g.compileShader(b);
        const p = g.createProgram(); g.attachShader(p, a); g.attachShader(p, b); g.linkProgram(p);
        const ok = g.getProgramParameter(p, g.LINK_STATUS);
        return { ms: Math.round(performance.now() - t0), ok, log: ok ? '' : (g.getShaderInfoLog(b) || g.getProgramInfoLog(p) || '').slice(0, 400) };
      }, [src.vs, fs2]);
      console.log(`${String(res.ms).padStart(7)} ms  ${res.ok ? 'ok ' : 'ERR'} ${name}${res.log ? '  ' + res.log : ''}`);
    }
  }
} finally {
  await browser.close();
  server.kill();
}
