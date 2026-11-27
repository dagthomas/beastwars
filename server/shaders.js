// Quake 3 shader scripts and texture colours for the map converter
// (server/bsp.js): what each shader looks like (its image's average colour),
// whether it glows, blends, fogs or animates, read from the pk3s' scripts/
// *.shader files and images.

import { averageColor, decodeImage } from './images.js';
import { WAVE_FUNCS } from '../shared/q3wave.js';

const SURF_NOLIGHTMAP = 0x400, SURF_NONSOLID = 0x4000;
const CONTENTS_TRANSLUCENT = 0x20000000; // surfaceparm trans

// pak0's add-blended beams, for maps compiled without their surface flags
const PAK0_ADDITIVE = /^(textures\/sfx\/(beam|lavabeam)\w*|models\/mapobjects\/spotlamp\/beam)$/;
// base-game translucent shaders we can't read scripts for (pak0 isn't bundled)
const TRANSLUCENT_NAME = /tele(p|port)|portal|energy|transparency|glass|clear_calm/;

// ------------------------------------------------------------ colours

function hashColor(name) {
  let h = 2166136261;
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 16777619);
  const kw = [
    [/lava|fire|flame/, [0.95, 0.4, 0.1]], [/slime/, [0.3, 0.8, 0.2]], [/water|liquid/, [0.2, 0.45, 0.7]],
    [/wood|crate/, [0.55, 0.36, 0.2]], [/metal|steel|grate|pipe|tech/, [0.45, 0.47, 0.5]],
    [/light|lamp/, [1, 0.95, 0.8]], [/sand|dirt/, [0.75, 0.62, 0.42]], [/grass|moss/, [0.35, 0.55, 0.25]],
    [/brick|stone|rock|wall/, [0.55, 0.5, 0.45]], [/blood/, [0.5, 0.05, 0.05]],
  ];
  for (const [re, c] of kw) if (re.test(name)) return c;
  const t = ((h >>> 0) % 1000) / 1000;
  return [0.45 + 0.2 * t, 0.42 + 0.15 * ((h >>> 10) % 7) / 7, 0.38 + 0.2 * ((h >>> 16) % 5) / 5];
}

// ------------------------------------------------------------ stages

const num = (tokens, i) => parseFloat(tokens[i]);
// a wave (func base amp phase freq) starting at tokens[i], or null
function waveAt(tokens, i) {
  const w = { func: (tokens[i] || '').toLowerCase(), base: num(tokens, i + 1), amp: num(tokens, i + 2), phase: num(tokens, i + 3), freq: num(tokens, i + 4) };
  return WAVE_FUNCS.includes(w.func) && [w.base, w.amp, w.phase, w.freq].every(Number.isFinite) ? w : null;
}

// tcMod <kind> ...: the stage's texture motion (tokens[i] is "tcMod")
const TC_MODS = new Map([
  ['scale', (st, tokens, i) => {
    const sc = [num(tokens, i + 2), num(tokens, i + 3)];
    if (sc.every((v) => Number.isFinite(v) && v !== 0)) st.scale = [(st.scale?.[0] ?? 1) * sc[0], (st.scale?.[1] ?? 1) * sc[1]];
  }],
  ['scroll', (st, tokens, i) => {
    // in the stage's scaled coordinates: a scale before it slows it down
    const sc = [num(tokens, i + 2), num(tokens, i + 3)];
    if (!st.scroll && sc.every(Number.isFinite) && (sc[0] || sc[1])) { st.scroll = [sc[0] / (st.scale?.[0] ?? 1), sc[1] / (st.scale?.[1] ?? 1)]; st.anim = true; }
  }],
  ['rotate', (st, tokens, i) => {
    if (!st.rotate && num(tokens, i + 2)) { st.rotate = num(tokens, i + 2); st.anim = true; }
  }],
  ['stretch', (st, tokens, i) => {
    const w = waveAt(tokens, i + 2);
    if (w && !st.stretch) { st.stretch = w; st.anim = true; }
  }],
  ['turb', (st, tokens, i) => {
    // tcMod turb <base> <amp> <phase> <freq>
    const tb = { amp: num(tokens, i + 3), phase: num(tokens, i + 4), freq: num(tokens, i + 5) };
    if (!st.turb && [tb.amp, tb.phase, tb.freq].every(Number.isFinite) && tb.amp && tb.freq) { st.turb = tb; st.anim = true; }
  }],
]);

// the stage keywords (lower case), each (st, tokens, i, tl, next)
const STAGE_KEYS = new Map([
  ['map', (st, tokens, i, tl, next) => { if (next) st.map = tokens[i + 1]; }],
  ['clampmap', (st, tokens, i, tl, next) => { if (next) st.map = tokens[i + 1]; }],
  ['animmap', (st, tokens, i) => {
    const frames = [];
    for (let k = i + 2; k < tokens.length && /\.(tga|jpe?g)$/i.test(tokens[k]); k++) frames.push(tokens[k]);
    if (frames.length && !st.map) st.map = frames[0];
    if (num(tokens, i + 1) > 0 && frames.length > 1) { st.animMap = { freq: num(tokens, i + 1), frames }; st.anim = true; }
  }],
  ['blendfunc', (st, tokens, i, tl, next) => {
    const dst = (tokens[i + 2] || '').toLowerCase();
    st.add = next === 'add' || (next.startsWith('gl_') && dst === 'gl_one');
  }],
  ['rgbgen', genWave],
  ['alphagen', genWave],
  ['tcmod', (st, tokens, i, tl, next) => TC_MODS.get(next)?.(st, tokens, i)],
]);
// rgbGen / alphaGen wave ...
function genWave(st, tokens, i, tl, next) {
  if (next !== 'wave') return;
  const w = waveAt(tokens, i + 2);
  if (w) { st[tl === 'rgbgen' ? 'rgbWave' : 'alphaWave'] = w; st.anim = true; }
}

// One keyword inside a shader stage: how the stage blends and what makes it
// move (rgbGen / alphaGen wave, tcMod scroll / rotate / stretch / turb / scale,
// animMap). Fills st; st.anim marks a stage that animates.
function stageToken(st, tl, tokens, i) {
  STAGE_KEYS.get(tl)?.(st, tokens, i, tl, (tokens[i + 1] || '').toLowerCase());
}

// ------------------------------------------------------------ scripts

// fogparms ( r g b ) distance
function fogParmsAt(tokens, i) {
  const nums = [];
  for (let k = i + 1; k < tokens.length && nums.length < 4; k++) {
    const v = parseFloat(tokens[k].replace(/[()]/g, ''));
    if (Number.isFinite(v)) nums.push(v);
  }
  return nums.length === 4 ? { color: nums.slice(0, 3), dist: nums[3] } : null;
}

// shader-level keywords (lower case), each (sh, name, tokens, i, firstStage):
// firstStage is true inside the shader's first stage
const SHADER_KEYS = new Map([
  ['q3map_surfacelight', (sh, name, tokens, i) => { if (Number(tokens[i + 1]) > 0) sh.surfaceLights.add(name); }],
  ['q3map_lightimage', (sh, name, tokens, i) => { if (tokens[i + 1]) sh.lightImages.set(name, tokens[i + 1]); }],
  ['q3map_lightrgb', (sh, name, tokens, i) => {
    const rgb = [1, 2, 3].map((k) => parseFloat(tokens[i + k]));
    if (rgb.every(Number.isFinite)) sh.lightRGB.set(name, rgb);
  }],
  ['polygonoffset', (sh, name) => { sh.decals.add(name); }],
  ['deformvertexes', (sh, name, tokens, i) => {
    if (/^autosprite2?$/i.test(tokens[i + 1] || '')) sh.autoSprites.set(name, /2$/.test(tokens[i + 1]) ? 2 : 1);
  }],
  ['surfaceparm', (sh, name, tokens, i) => {
    if (/^nolightmap$/i.test(tokens[i + 1] || '')) sh.noLightmap.add(name);
    if (/^trans$/i.test(tokens[i + 1] || '')) sh.translucent.add(name);
  }],
  ['fogparms', (sh, name, tokens, i) => {
    const fp = fogParmsAt(tokens, i);
    if (fp) sh.fogParms.set(name, fp);
  }],
  ['blendfunc', (sh, name, tokens, i, firstStage) => { if (firstStage) sh.translucent.add(name); }],
]);

// the image a shader's script names first (a stage's map, else its editor image)
function scriptImage(tl, tokens, i) {
  if ((tl === 'map' || tl === 'clampmap' || tl === 'qer_editorimage') && tokens[i + 1] && !tokens[i + 1].startsWith('$')) return tokens[i + 1];
  if (tl === 'animmap' && tokens[i + 2]) return tokens[i + 2];
  return null;
}

// a finished "name { ... }" block: first one of a name wins
function closeShader(sh, name, first, stages) {
  if (first && !sh.scriptMaps.has(name)) sh.scriptMaps.set(name, first);
  if (!sh.stageLists.has(name) && stages.some((st) => st.anim)) sh.stageLists.set(name, stages);
  if (!sh.allStages.has(name)) sh.allStages.set(name, stages);
}

// one .shader file (comments stripped): its top-level "name { ... }" blocks
function parseShaderText(sh, text) {
  let depth = 0, name = null, first = null, stage = 0, stages = [];
  const tokens = text.match(/\{|\}|[^\s{}]+/g) || [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === '{') { depth++; if (depth === 2) { stage++; stages.push({}); } continue; }
    if (t === '}') {
      depth--;
      if (depth === 0 && name) { closeShader(sh, name, first, stages); name = null; first = null; }
      continue;
    }
    if (depth === 0) { name = t.toLowerCase(); first = null; stage = 0; stages = []; continue; }
    const tl = t.toLowerCase();
    if (depth === 2 && name && stages.length) stageToken(stages[stages.length - 1], tl, tokens, i);
    if (!first) first = scriptImage(tl, tokens, i);
    if (name) SHADER_KEYS.get(tl)?.(sh, name, tokens, i, depth === 2 && stage === 1);
  }
}

// Every pk3's shader scripts, by lower-case shader name.
function parseShaderScripts(paks) {
  const sh = {
    scriptMaps: new Map(), // shader -> the image its script names first
    surfaceLights: new Set(), // shaders that emit light (q3map_surfacelight)
    lightImages: new Map(), // shader -> the image its light is coloured by (q3map_lightimage)
    lightRGB: new Map(), // shader -> explicit light colour (q3map_lightRGB)
    translucent: new Set(), // blended / surfaceparm trans shaders
    fogParms: new Map(), // shader -> { color: [r,g,b], dist }
    decals: new Set(), // polygonOffset shaders (decals lying on walls)
    stageLists: new Map(), // shader -> its stages, when one animates (see resolve.anim)
    allStages: new Map(), // shader -> its stages (every scripted shader)
    noLightmap: new Set(), // surfaceparm nolightmap
    autoSprites: new Map(), // shader -> 1 (deformVertexes autosprite) or 2 (autosprite2)
  };
  for (const pak of paks) {
    for (const f of pak.list('scripts/', '.shader')) parseShaderText(sh, pak.read(f).toString('latin1').replace(/\/\/[^\n]*/g, ''));
  }
  return sh;
}

// ------------------------------------------------------------ images

// path -> the image's average colour (.tga, else .jpg, from the first pk3 that has it), or null
function imageReader(paks) {
  return (path) => {
    const base = path.replace(/\.(tga|jpg|jpeg)$/i, '');
    for (const ext of ['.tga', '.jpg']) {
      for (const pak of paks) {
        if (pak.has(base + ext)) {
          const c = averageColor(pak.read(base + ext), base + ext);
          if (c) return c;
        }
      }
    }
    return null;
  };
}

// decoded images (top row first), for glow masks and effect gradients
function pixelReader(paks) {
  const pixCache = new Map();
  return (path) => {
    const base = path.toLowerCase().replace(/\.(tga|jpg|jpeg)$/i, '');
    if (pixCache.has(base)) return pixCache.get(base);
    let img = null;
    for (const ext of ['.tga', '.jpg']) {
      for (const pak of paks) if (!img && pak.has(base + ext)) img = decodeImage(pak.read(base + ext), base + ext);
    }
    pixCache.set(base, img);
    return img;
  };
}

// fn(key) cached by key, called with a shader name in any case
function byShader(fn) {
  const cache = new Map();
  return (shaderName) => {
    const key = shaderName.toLowerCase();
    if (cache.has(key)) return cache.get(key);
    const v = fn(key);
    cache.set(key, v);
    return v;
  };
}

// ------------------------------------------------------------ animation

const lum = (c) => (c ? 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2] : null);
const realWave = (w) => !!w && w.amp !== 0 && w.freq !== 0;
const waveOf = (st) => (realWave(st.rgbWave) ? st.rgbWave : realWave(st.alphaWave) ? st.alphaWave : null);
const moves = (st) => !!st && !!(st.scroll || st.rotate || realWave(st.stretch) || st.turb);

// the first animMap stage's frames as brightness (0..1 of the brightest), or null
function animMapFrames(list, readImage) {
  const fs = list.find((st) => st.animMap);
  if (!fs) return null;
  const l = fs.animMap.frames.map((f) => lum(readImage(f)));
  const m = Math.max(0, ...l.filter((v) => v != null));
  return m > 0 ? { src: fs, frames: { freq: fs.animMap.freq, lum: l.map((v) => +((v ?? m) / m).toFixed(3)) } } : null;
}

// How a shader's stages (lightmap stages left out) animate, or null (see resolve.anim)
function shaderAnim(list, readImage) {
  if (!list.length) return null;
  // (a jump pad's ring stage, which strobes and stretches, wins over its plain glow layer)
  const ws = list.find((st) => st.add && waveOf(st) && moves(st)) || list.find((st) => st.add && waveOf(st)) || list.find(waveOf);
  let frames = null, src = ws;
  if (!ws) {
    const am = animMapFrames(list, readImage);
    if (am) { frames = am.frames; src = am.src; }
  }
  const tc = moves(src) ? src : list.find(moves);
  const w = ws ? waveOf(ws) : null;
  if (!(w || frames || tc)) return null;
  return {
    wave: w, frames, additive: !!src?.add, whole: !!src && list.indexOf(src) === 0,
    image: src ? src.map || src.animMap?.frames[0] || null : null,
    scroll: tc?.scroll || null, rotate: tc?.rotate || 0, stretch: realWave(tc?.stretch) ? tc.stretch : null, turb: tc?.turb || null,
  };
}

// ------------------------------------------------------------ effects

// An image blurred to N x N, sampled bilinear and wrapping: (s, t) -> [r, g, b] 0..1
function blurredSampler(img, N = 16) {
  const grid = new Float32Array(N * N * 3), cnt = new Float32Array(N * N);
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const g = Math.floor((y * N) / img.height) * N + Math.floor((x * N) / img.width), o = (y * img.width + x) * 4;
      for (let k = 0; k < 3; k++) grid[g * 3 + k] += img.data[o + k] / 255;
      cnt[g]++;
    }
  }
  for (let g = 0; g < N * N; g++) for (let k = 0; k < 3; k++) grid[g * 3 + k] /= Math.max(1, cnt[g]);
  const wrap = (i) => ((i % N) + N) % N;
  return (s, t) => {
    const x = s * N - 0.5, y = t * N - 0.5, x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    const out = [0, 0, 0];
    for (const [dx, dy, w] of [[0, 0, (1 - fx) * (1 - fy)], [1, 0, fx * (1 - fy)], [0, 1, (1 - fx) * fy], [1, 1, fx * fy]]) {
      const g = wrap(y0 + dy) * N + wrap(x0 + dx);
      for (let k = 0; k < 3; k++) out[k] += grid[g * 3 + k] * w;
    }
    return out;
  };
}

// A glow mask's bright parts as bands along one texture axis: { axis, bands },
// or null when they aren't (too little or too much lit, or no clear rows / columns)
function maskBands(mask) {
  const { width: w, height: h, data } = mask;
  const lum = new Float32Array(w * h);
  let max = 0;
  for (let i = 0; i < w * h; i++) { lum[i] = 0.3 * data[i * 4] + 0.59 * data[i * 4 + 1] + 0.11 * data[i * 4 + 2]; max = Math.max(max, lum[i]); }
  if (max < 25) return null;
  const rows = new Float32Array(h), cols = new Float32Array(w);
  let lit = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) if (lum[y * w + x] > max * 0.3) { rows[y]++; cols[x]++; lit++; }
  }
  const cover = lit / (w * h);
  if (cover > 0.8 || cover < 0.01) return null;
  // how much of the light lies in rows (columns) that are mostly lit
  const score = (line, n, len) => { let s = 0; for (let i = 0; i < n; i++) if (line[i] >= len * 0.5) s += line[i]; return s / lit; };
  const tScore = score(rows, h, w), sScore = score(cols, w, h);
  const axis = tScore >= sScore ? 1 : 0;
  if (Math.max(tScore, sScore) < 0.85) return null;
  const line = axis ? rows : cols, n = axis ? h : w, len = axis ? w : h;
  const bands = [];
  for (let i = 0; i < n; i++) {
    if (line[i] < len * 0.5) continue;
    const last = bands[bands.length - 1];
    if (last && last[1] === i / n) last[1] = (i + 1) / n;
    else bands.push([i / n, (i + 1) / n]);
  }
  return { axis, bands };
}

// the housing: the base texture's average colour outside the bands (0..1), or null
function housingColor(tex, axis, bands) {
  const inBand = (u) => bands.some(([a, b]) => u >= a && u < b);
  const c = [0, 0, 0];
  let cn = 0;
  for (let y = 0; y < tex.height; y++) {
    for (let x = 0; x < tex.width; x++) {
      if (inBand(axis ? (y + 0.5) / tex.height : (x + 0.5) / tex.width)) continue;
      const o = (y * tex.width + x) * 4;
      c[0] += tex.data[o]; c[1] += tex.data[o + 1]; c[2] += tex.data[o + 2]; cn++;
    }
  }
  return cn ? c.map((v) => v / cn / 255) : null;
}

// ------------------------------------------------------------ the resolver

// Find the image a shader uses: shader scripts first, then name.tga/.jpg.
// Returns resolve(shaderName) -> [r, g, b], with the queries below on it.
export function makeTextureResolver(paks) {
  const sh = parseShaderScripts(paks);
  const readImage = imageReader(paks);
  const resolve = byShader((key) => {
    let c = readImage(key);
    if (!c && sh.scriptMaps.has(key)) c = readImage(sh.scriptMaps.get(key));
    return c || hashColor(key);
  });
  addShaderQueries(resolve, sh, readImage);
  addEffectQueries(resolve, sh, pixelReader(paks));
  return resolve;
}

// what the scripts say about a shader: light, fog, blending, animation
function addShaderQueries(resolve, sh, readImage) {
  resolve.isLight = (shaderName) => sh.surfaceLights.has(shaderName.toLowerCase());
  // Is the shader's own image in any pk3 (by name, or the script's first
  // map)? Base-game (pak0) textures aren't: those get procedural stand-ins.
  resolve.hasImage = byShader((key) => !!(readImage(key) || (sh.scriptMaps.has(key) && readImage(sh.scriptMaps.get(key)))));
  // an image's average colour, or null when no pk3 has it
  resolve.imageColor = (path) => (path ? readImage(path) : null);
  resolve.lightImage = (shaderName) => sh.lightImages.get(shaderName.toLowerCase()) || null;
  resolve.scripted = (shaderName) => sh.allStages.has(shaderName.toLowerCase());
  // deformVertexes autosprite (1: faces the viewer) / autosprite2 (2: turns about its long axis), else 0
  resolve.autoSprite = (shaderName) => sh.autoSprites.get(shaderName.toLowerCase()) || 0;
  // the colour of the light a surfacelight shader casts, as q3map computes
  // it: q3map_lightRGB, else its q3map_lightimage, else its own texture
  resolve.lightColor = (shaderName) => {
    const key = shaderName.toLowerCase();
    if (!sh.surfaceLights.has(key)) return null;
    if (sh.lightRGB.has(key)) return sh.lightRGB.get(key);
    return (sh.lightImages.has(key) && readImage(sh.lightImages.get(key))) || resolve(key);
  };
  resolve.fogParms = (shaderName) => sh.fogParms.get(shaderName.toLowerCase());
  resolve.isDecal = (shaderName) => sh.decals.has(shaderName.toLowerCase()) || /decal|splat|blood|logo|sign/.test(shaderName.toLowerCase());
  resolve.isTranslucent = (shaderName) => sh.translucent.has(shaderName.toLowerCase()) || TRANSLUCENT_NAME.test(shaderName.toLowerCase());
  // How a shader animates, or null: the wave of its glow stage (the first
  // additive stage with a real rgbGen / alphaGen wave, else any stage's), or
  // its animMap frames' brightness, plus the texture motion (tcMod scroll /
  // rotate / stretch / turb) of that stage or of the first stage that moves.
  // whole: the wave drives the shader's first (base) stage, not an overlay.
  resolve.anim = byShader((key) => shaderAnim((sh.stageLists.get(key) || []).filter((st) => !(st.map || '').startsWith('$')), readImage));
  // the colour an animated stage adds: its own image's, else the light's
  resolve.stageColor = (shaderName, info) =>
    (info?.image && readImage(info.image)) || resolve.lightColor(shaderName) || resolve(shaderName);
}

// additive effect surfaces and banded light fixtures, from decoded images
function addEffectQueries(resolve, sh, readPixels) {
  const drawnStages = (key) => (sh.allStages.get(key) || []).filter((st) => st.map);
  const isLightmap = (st) => st.map.startsWith('$');

  // Additive effect surfaces: light beams, spotlamp cones, energy sheets.
  // Q3 draws them only as blendFunc add layers with no lightmap, so they
  // brighten whatever is behind them; drawn as ordinary surfaces they become
  // solid slabs. Known from the script (every drawn stage adds), else from
  // the flags q3map compiled in (surfaceparm trans + nolightmap + nonsolid),
  // as for pak0's textures/sfx/beam, which we have no script for.
  resolve.additive = (shader) => {
    const key = shader.name.toLowerCase();
    if (sh.allStages.has(key)) {
      const drawn = drawnStages(key);
      return drawn.length > 0 && drawn.every((st) => st.add && !isLightmap(st));
    }
    return !!((shader.contentFlags & CONTENTS_TRANSLUCENT) && (shader.surfaceFlags & SURF_NOLIGHTMAP) && (shader.surfaceFlags & SURF_NONSOLID)) ||
      PAK0_ADDITIVE.test(key);
  };
  // An additive surface's brightness at texture coordinates (s, t): its
  // image blurred to 16x16 (a smooth gradient for the low-poly look),
  // bilinear and wrapping, or null when the image isn't in any pk3.
  const sampler = byShader((key) => {
    const st = drawnStages(key)[0];
    const img = readPixels(st ? st.map : key);
    return img ? blurredSampler(img) : null;
  });
  resolve.additiveSampler = (shader) => sampler(shader.name);

  // A light fixture drawn as a base texture with a glow layer over it (a
  // lamp strip in a metal housing: base stage, $lightmap, then an additive
  // glow image, or q3map_lightimage) lights only where its glow image is
  // bright. When those bright parts are bands along one texture axis (strip
  // lights, trims), returns { axis: 0 (s) | 1 (t), bands: [[a, b], ...] in
  // 0..1, housing: [r, g, b] (the base texture outside the bands) } so only
  // the bands glow; null when the whole surface should glow.
  resolve.glowBands = byShader((key) => {
    const drawn = drawnStages(key).filter((st) => !isLightmap(st));
    const base = drawn[0];
    if (!base || base.add) return null;
    const maskPath = drawn.find((st, i) => i > 0 && st.add)?.map || sh.lightImages.get(key);
    const stem = (p) => p.toLowerCase().replace(/\.(tga|jpg|jpeg)$/i, '');
    if (!maskPath || stem(maskPath) === stem(base.map)) return null;
    const mask = readPixels(maskPath), tex = readPixels(base.map);
    if (!mask || !tex) return null;
    const mb = maskBands(mask);
    const housing = mb && housingColor(tex, mb.axis, mb.bands);
    return housing ? { axis: mb.axis, bands: mb.bands, housing } : null;
  });
}
