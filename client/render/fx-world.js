// World effects for imported Quake 3 maps: glowing lamps (unlit over-bright
// surfaces + halo sprites), swirling teleporter portals, and jump pad
// indicators. Everything here is animated from WorldView.update().
import * as THREE from 'three';
import { PERF } from '../perf.js';
import { evalWave, clamp01 } from '/shared/q3wave.js';
import { animUniforms, ANIM_GLSL, worldTime } from './materials.js';
import { settings } from '../settings.js';
import { faceCross } from './bspderive.js';

// Reduce flashing (settings.reduceFlash, read live every frame): no strobes
// or flicker. Square and noise waves hold steady at their average, any other
// wave faster than 1 Hz becomes a slow, shallow breathe, and animMap frames
// faster than that hold their average brightness.
const calm = () => !!settings.reduceFlash;
function calmWave(w, t) {
  if (w.func === 'square') return w.base + w.amp * 0.5;
  if (w.func === 'noise') return w.base;
  if (Math.abs(w.freq) <= 1) return evalWave(w, t);
  const amp = Math.max(-0.25, Math.min(0.25, w.amp));
  return w.base + amp * Math.sin((t * 0.5 + w.phase) * Math.PI * 2);
}

// ------------------------------------------------------------ lamps

const haloVert = `
  attribute float size;
  attribute float anim;
  attribute vec3 color;
  uniform float uTime;
  uniform float uScale;
  varying vec3 vColor;
  varying float vAlpha;
  ${ANIM_GLSL}
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    // a lamp whose shader has a wave (or animMap) follows it; the rest are steady
    float f = anim > 0.5 ? animTexel(anim, 0.0).a : 1.0;
    vColor = color;
    vAlpha = f;
    gl_PointSize = size * uScale / max(1.0, -mv.z);
    gl_Position = projectionMatrix * mv;
  }`;
const haloFrag = `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec2 d = gl_PointCoord - 0.5;
    float r = length(d) * 2.0;
    if (r > 1.0) discard;
    float a = pow(1.0 - r, 2.2) * vAlpha;
    gl_FragColor = vec4(vColor * a * 0.2, a);
  }`;

// ------------------------------------------------------------ light fixtures

// Lamps whose image isn't in any pk3 (Q3's base_light, gothic_light, ... are
// in the retail pak0) are drawn as procedural fixtures (server/bsp.js
// fixtureOf): a metal housing with a bevelled rim and screws, lit like the
// wall around it, and a glowing lens in the lamp's colour: a prismatic grid
// panel, fluorescent tubes over a reflector, a round lens in a bezel, a
// honeycomb diffuser or glass behind an iron grille (kind: FIX
// in bsp.js). vFixUV: position in the fixture (xy, tile units) and the
// tile's size (zw, world units); vFix: housing colour (rgb), kind / 255 (a).
// Only the lens glows (it takes the lamp's wave); the housing stays below
// the bloom threshold.
const FIXTURE_GLSL = /* glsl */`
  varying vec4 vFixUV;
  varying vec4 vFix;
  const vec2 FIX_L = vec2(0.36, 0.93); // light direction for bevels, in the fixture's plane
  float fixBox(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
  vec2 fixBoxN(vec2 p, vec2 b) { vec2 q = abs(p) - b; return q.x > q.y ? vec2(sign(p.x), 0.0) : vec2(0.0, sign(p.y)); }
  // distance to the nearest hexagon edge (0 on it, 0.5 at the middle), p in cells
  float fixHex(vec2 p) {
    const vec2 s = vec2(1.0, 1.7320508);
    vec4 hc = floor(vec4(p, p - vec2(0.5, 1.0)) / s.xyxy) + 0.5;
    vec4 h4 = vec4(p - hc.xy * s, p - (hc.zw + 0.5) * s);
    vec2 q = dot(h4.xy, h4.xy) < dot(h4.zw, h4.zw) ? h4.xy : h4.zw;
    return 0.5 - max(dot(abs(q), s * 0.5), abs(q.x));
  }
  vec3 fixture(vec3 lamp) {
    float kind = floor(vFix.a * 255.0 + 0.5);
    vec2 size = max(vFixUV.zw, vec2(0.5));
    vec2 p = (fract(vFixUV.xy) - 0.5) * size;
    float px = max(length(fwidth(vFixUV.xy * size)), 1e-3); // world units per pixel
    if (size.y > size.x) { p = p.yx; size = size.yx; } // long side along x
    vec2 h = size * 0.5;
    float m = size.y;
    float fw = clamp(m * 0.13, 0.7, 4.0); // frame width
    // lens: signed distance (negative inside) and outward normal
    float dl; vec2 nl;
    vec2 lh = max(h - fw, vec2(0.3));
    if (kind == 3.0) {
      dl = length(p) - max(0.5, m * 0.5 - fw * 1.25);
      nl = normalize(p + vec2(1e-4, 0.0));
    } else {
      dl = fixBox(p, lh, fw * 0.35);
      nl = fixBoxN(p, lh);
    }
    // housing: a raised outer rim, an inner lip sloping down to the lens
    float shade = 1.0;
    float dEdge = min(h.x - abs(p.x), h.y - abs(p.y));
    vec2 nEdge = h.x - abs(p.x) < h.y - abs(p.y) ? vec2(sign(p.x), 0.0) : vec2(0.0, sign(p.y));
    shade += (1.0 - smoothstep(0.0, fw * 0.3 + px, dEdge)) * 0.4 * dot(nEdge, FIX_L);
    float lip = 1.0 - smoothstep(0.0, fw * 0.45 + px, dl);
    shade += lip * 0.45 * dot(-nl, FIX_L) - lip * 0.12;
    if (kind == 3.0) {
      // a bezel ring round the lens: up on its outer half, down on its inner
      float t = clamp(dl / (fw * 0.9), 0.0, 1.0);
      float ring = step(0.0, dl) * (1.0 - smoothstep(fw * 0.9 - px, fw * 0.9 + px, dl));
      shade += ring * (0.15 + 0.45 * (1.0 - 2.0 * t) * dot(-nl, FIX_L));
    }
    // screws in the frame's corners (where the frame is wide enough to see them)
    vec2 sc = sign(p) * (h - fw * 0.5);
    float sr = fw * 0.26;
    vec2 sq = p - sc;
    float sd = length(sq);
    if (sr > px * 0.8 && sd < sr + px && dl > fw * 0.3) {
      float inS = smoothstep(sr + px, sr - px, sd);
      float dome = 0.8 + 0.5 * dot(sq / max(sr, 1e-3), FIX_L);
      vec2 slot = vec2(0.7071, 0.7071);
      float sl = smoothstep(sr * 0.18 + px, sr * 0.18 - px * 0.5, abs(dot(sq, vec2(-slot.y, slot.x))));
      shade = mix(shade, dome * (1.0 - 0.6 * sl), inS);
      shade *= 1.0 - 0.35 * smoothstep(sr - px, sr + px * 2.0, sd) * (1.0 - smoothstep(sr + px, sr * 1.4 + px * 2.0, sd));
    }
    vec3 hous = vFix.rgb * 1.1 * max(shade, 0.2);
    // the lens
    float lens = smoothstep(px, -px, dl);
    float pat = 1.0;
    float inner = -dl; // depth into the lens
    if (kind == 2.0) {
      // fluorescent tubes over a reflector; lamp holders at their ends
      float wy = lh.y * 2.0;
      float n = wy < 5.0 ? 0.0 : wy < 16.0 ? 1.0 : wy < 40.0 ? 2.0 : 3.0;
      if (n > 0.0) {
        float pitch = wy / n;
        float yy = p.y + lh.y;
        float dy = yy - pitch * (clamp(floor(yy / pitch), 0.0, n - 1.0) + 0.5);
        float tr = pitch * 0.3;
        float cap = min(fw * 0.9, lh.x * 0.12);
        float ax = lh.x - cap - abs(p.x);
        float tube = smoothstep(tr + px, tr - px, abs(dy));
        float refl = 0.14 + 0.2 * smoothstep(tr, pitch * 0.5, abs(dy));
        float core = 0.75 + 0.45 * sqrt(max(0.0, 1.0 - (dy * dy) / (tr * tr)));
        float holder = tube * smoothstep(-px, px, -ax) * step(abs(p.x), lh.x);
        pat = mix(refl, core, tube * smoothstep(-px, px, ax));
        lens *= 1.0 - holder;
        hous = mix(hous, vFix.rgb * (0.9 + 0.3 * dot(vec2(0.0, sign(dy)), FIX_L)), holder);
      } else pat = 1.05;
    } else if (kind == 3.0) {
      // a fresnel lens: faint concentric rings, hot in the middle
      float R = max(0.5, m * 0.5 - fw * 1.25);
      float r = length(p) / R;
      float step_ = max(0.8, R / 4.0);
      float det = 1.0 - smoothstep(step_ * 0.2, step_ * 0.5, px);
      pat = (0.82 + 0.3 * (1.0 - r * r)) * (1.0 - 0.12 * det * (0.5 + 0.5 * cos(length(p) / step_ * 6.2831853)));
    } else if (kind == 4.0) {
      // honeycomb diffuser
      float cell = clamp(m / 5.0, 1.2, 5.0);
      float hd = fixHex(p / cell);
      float det = 1.0 - smoothstep(cell * 0.15, cell * 0.45, px);
      float line = 1.0 - smoothstep(0.0, 0.07 + px / cell, hd);
      pat = mix(1.0, 1.04 - 0.4 * line + 0.1 * smoothstep(0.1, 0.5, hd), det);
    } else if (kind == 5.0) {
      // glass behind an iron grille: a cross, and more upright bars along long ones
      float bw = max(fw * 0.45, 0.4);
      float nb = max(1.0, floor(lh.x / max(lh.y, 1.0) + 0.5));
      float pitch = lh.x * 2.0 / (nb + 1.0);
      float bx = abs(p.x + lh.x - pitch * clamp(floor((p.x + lh.x) / pitch + 0.5), 1.0, nb));
      float barV = smoothstep(bw + px, bw - px, bx);
      float barH = smoothstep(bw + px, bw - px, abs(p.y));
      float bar = max(barV, barH);
      float bn = barV > barH ? bx / bw : abs(p.y) / bw;
      pat = 0.85 + 0.2 * (1.0 - smoothstep(0.0, lh.y, abs(p.y))) * (1.0 - smoothstep(0.0, lh.x, abs(p.x)) * 0.5);
      lens *= 1.0 - bar;
      hous = mix(hous, vFix.rgb * (0.7 + 0.55 * sqrt(max(0.0, 1.0 - bn * bn))), bar * step(dl, 0.0));
    } else {
      // prismatic grid (panels)
      float cell = clamp(m / 6.0, 1.0, 6.0);
      vec2 q = (fract(p / cell + 0.5) - 0.5) * cell;
      float e = cell * 0.5 - max(abs(q.x), abs(q.y));
      float det = 1.0 - smoothstep(cell * 0.12, cell * 0.4, px);
      float line = 1.0 - smoothstep(0.0, cell * 0.08 + px, e);
      vec2 pn = abs(q.x) > abs(q.y) ? vec2(sign(q.x), 0.0) : vec2(0.0, sign(q.y));
      pat = mix(1.0, 1.02 - 0.32 * line + 0.1 * dot(pn, FIX_L), det);
      pat *= 0.9 + 0.15 * (1.0 - smoothstep(0.0, max(lh.x, lh.y), length(p)));
    }
    // the glass darkens a little towards its edge, and lights the lip round it
    pat *= mix(0.72, 1.0, smoothstep(0.0, fw * 0.7 + px, inner));
    hous += lamp * 0.22 * lip * step(0.0, dl);
    return mix(hous, lamp * pat, lens);
  }
`;

// Light beams without their image (pak0's sfx/beam, spotlamp cones):
// vFx = across (0..1), along (0 at the lamp .. 1), kind (1 flat beam, 2
// round beam, 3 level glow sheet), streak scale (world units across).
// Bright at the lamp and fading down, soft at its sides, faint streaks
// drifting across, dissolving where seen edge-on (so a box of four quads
// reads as a shaft of light) and near the eye.
const BEAM_GLSL = /* glsl */`
  varying vec4 vFx;
  varying vec3 vViewPos;
  uniform float uTime;
  float beamFx() {
    float kind = vFx.z;
    vec3 n = normalize(cross(dFdx(vViewPos), dFdy(vViewPos)));
    float ndv = abs(dot(n, normalize(-vViewPos)));
    float a;
    if (kind < 2.5) {
      float v = clamp(vFx.y, 0.0, 1.0);
      float fall = pow(1.0 - v, 1.6) * (0.75 + 0.25 * smoothstep(0.0, 0.1, v));
      float x = vFx.x * vFx.w;
      float st = 0.5 + 0.5 * sin(x * 0.42 + 1.7 * sin(x * 0.13 + uTime * 0.21) + uTime * 0.3);
      st = 0.7 + 0.3 * st * (0.6 + 0.4 * sin(x * 1.1 - uTime * 0.17));
      float side = kind < 1.5 ? smoothstep(0.0, 0.2, vFx.x) * smoothstep(1.0, 0.8, vFx.x) : 1.0;
      a = fall * st * side * (kind < 1.5 ? smoothstep(0.0, 0.6, ndv) : smoothstep(0.15, 0.95, ndv));
    } else {
      vec2 q = abs(vFx.xy - 0.5) * 2.0;
      a = 1.0 - smoothstep(0.25, 1.0, max(q.x, q.y));
    }
    return a * smoothstep(16.0, 80.0, -vViewPos.z);
  }
`;

// ------------------------------------------------------------ animated shaders

// The map's animated Q3 shaders (bsp.js meta.anims) as a small float texture
// (layout in materials.js animUniforms), refilled every frame from the real
// waveforms: lamps pulse, strobe and flicker each on their own wave, jump
// pads and energy strips pulse in their stage's colour, and conveyor / fan
// patterns scroll, spin and stretch.
function buildAnims(list) {
  const W = list.length + 1, H = 5;
  const data = new Float32Array(W * H * 4);
  const tex = new THREE.DataTexture(data, W, H, THREE.RGBAFormat, THREE.FloatType);
  tex.minFilter = tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  const anims = { list, data, tex, W, value: new Float32Array(W) };
  animUniforms.uAnimTex.value = tex;
  animUniforms.uAnimSize.value.set(W, H);
  updateAnims(anims, 0);
  return anims;
}

const TAU = Math.PI * 2;
function updateAnims(A, t) {
  const { list, data, W } = A;
  const still = calm();
  const set = (i, row, x, y, z, w) => { const o = (row * W + i) * 4; data[o] = x; data[o + 1] = y; data[o + 2] = z; data[o + 3] = w; };
  set(0, 0, 0, 0, 0, 1); set(0, 2, 0, 0, 0, 1);
  for (let k = 0; k < list.length; k++) {
    const a = list[k], i = k + 1;
    // the wave, clamped 0..1 as rgbGen does (animMap: the frame's brightness)
    let w = 1;
    if (a.frames) {
      const f = a.frames.lum;
      w = still && a.frames.freq > 1 ? f.reduce((x, y) => x + y, 0) / f.length : f[Math.floor(t * a.frames.freq) % f.length] ?? 1;
    } else if (a.wave) w = clamp01(still ? calmWave(a.wave, t) : evalWave(a.wave, t));
    A.value[i] = w;
    const glow = a.kind === 'glow' ? a.lo + (1 - a.lo) * w : 1;
    const c = a.color;
    set(i, 0, c ? c[0] * w : 0, c ? c[1] * w : 0, c ? c[2] * w : 0, glow);
    const sc = a.scroll;
    // Q3 turns the texture by -deg/s about its centre (tcMod rotate)
    const rot = a.rotate ? (-(a.rotate * t) % 360) * (Math.PI / 180) : 0;
    set(i, 1, sc ? sc[0] * t : 0, sc ? sc[1] * t : 0, sc ? sc[2] * t : 0, rot);
    // tcMod stretch divides the coordinates by the wave
    let st = 1;
    if (a.stretch && !(still && a.pad)) { const v = evalWave(a.stretch, t); st = 1 / (Math.abs(v) < 0.05 ? (v < 0 ? -0.05 : 0.05) : v); }
    const ctr = a.center;
    set(i, 2, ctr ? ctr[0] : 0, ctr ? ctr[1] : 0, ctr ? ctr[2] : 0, ctr ? st : 1);
    const ax = a.axis;
    // a jump pad's ring radius (world units), 0 for other stages
    set(i, 3, ax ? ax[0] : 0, ax ? ax[1] : 0, ax ? ax[2] : 1, a.pad || 0);
    const tb = a.turb;
    if (tb) set(i, 4, tb.vec[0] * tb.amp, tb.vec[1] * tb.amp, tb.vec[2] * tb.amp, (tb.phase + t * tb.freq) % 1);
    else set(i, 4, 0, 0, 0, 0);
  }
  A.tex.needsUpdate = true;
}

// the animation texture goes with its arena (the shared uniform lets go of it
// if it still points there: another arena's may have taken over)
export function disposeLamps(lamps) {
  const tex = lamps?.anims?.tex;
  if (!tex) return;
  tex.dispose();
  if (animUniforms.uAnimTex.value === tex) animUniforms.uAnimTex.value = null;
}

export function buildLamps(group, map) {
  const out = { halos: null, glowMat: null, anims: null };
  const mesh = map.mesh;
  const animList = map.anims || [];
  if (animList.length) out.anims = buildAnims(animList);
  else animUniforms.uAnimSize.value.set(1, 5);
  const sprites = map.glowSprites || [];
  if (mesh.glowPositions && mesh.glowPositions.length) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(mesh.glowPositions, 3));
    g.setAttribute('color', new THREE.BufferAttribute(mesh.glowColors, 3, true));
    // unlit and over-bright (colour > 1): the bloom pass picks these up
    const mat = new THREE.MeshBasicMaterial({ vertexColors: true, fog: false });
    mat.color.setScalar(0.95);
    const nv = mesh.glowPositions.length / 3;
    // each lamp surface brightens and dims with its own Q3 wave
    const anim = mesh.glowAnims?.length === nv;
    // lamps without their image are drawn as fixtures (FIXTURE_GLSL)
    const fix = mesh.glowFixUVs?.length === nv * 4 && mesh.glowFix?.length === nv * 4;
    if (anim) g.setAttribute('aAnim', new THREE.BufferAttribute(mesh.glowAnims, 1));
    if (fix) {
      g.setAttribute('aFixUV', new THREE.BufferAttribute(mesh.glowFixUVs, 4));
      g.setAttribute('aFix', new THREE.BufferAttribute(mesh.glowFix, 4, true));
    }
    if (anim || fix) {
      mat.onBeforeCompile = (shader) => {
        shader.uniforms.uAnimTex = animUniforms.uAnimTex;
        shader.uniforms.uAnimSize = animUniforms.uAnimSize;
        const defs = (anim ? '#define BEAST_ANIM\n' : '') + (fix ? '#define BEAST_FIX\n' : '');
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', `#include <common>\n${defs}varying float vGlowK;\n#ifdef BEAST_ANIM\nattribute float aAnim;\n${ANIM_GLSL}\n#endif\n#ifdef BEAST_FIX\nattribute vec4 aFixUV;\nattribute vec4 aFix;\nvarying vec4 vFixUV;\nvarying vec4 vFix;\n#endif`)
          .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlowK = 1.0;\n#ifdef BEAST_ANIM\nif (aAnim > 0.5) vGlowK = animTexel(aAnim, 0.0).a;\n#endif\n#ifdef BEAST_FIX\nvFixUV = aFixUV; vFix = aFix;\n#endif');
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', `#include <common>\n${defs}varying float vGlowK;\n#ifdef BEAST_FIX\n${FIXTURE_GLSL}\n#endif`)
          .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= vGlowK;\n#ifdef BEAST_FIX\nif (vFix.a > 0.5 / 255.0) diffuseColor.rgb = fixture(diffuseColor.rgb);\n#endif');
      };
      mat.customProgramCacheKey = () => `beast-glow${anim ? '-anim' : ''}${fix ? '-fix' : ''}`;
    }
    const m = new THREE.Mesh(g, mat);
    group.add(m);
    out.glowMat = mat;
  }
  if (mesh.additivePositions?.length) {
    // light beams and other add-blended effect surfaces (Q3 blendFunc add):
    // see-through, brightening what is behind them, from both sides
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(mesh.additivePositions, 3));
    g.setAttribute('color', new THREE.BufferAttribute(mesh.additiveColors, 3, true));
    const mat = new THREE.MeshBasicMaterial({
      vertexColors: true, fog: false, transparent: true, depthWrite: false,
      blending: THREE.AdditiveBlending, side: THREE.DoubleSide, forceSinglePass: true,
    });
    if (mesh.additiveFx?.length === mesh.additivePositions.length / 3 * 4) {
      // beams without their image: procedural falloff and streaks (BEAM_GLSL)
      g.setAttribute('aFx', new THREE.BufferAttribute(mesh.additiveFx, 4));
      mat.onBeforeCompile = (shader) => {
        shader.uniforms.uTime = worldTime;
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\nattribute vec4 aFx;\nvarying vec4 vFx;\nvarying vec3 vViewPos;')
          .replace('#include <project_vertex>', '#include <project_vertex>\nvFx = aFx;\nvViewPos = mvPosition.xyz;');
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\n' + BEAM_GLSL)
          .replace('#include <color_fragment>', '#include <color_fragment>\nif (vFx.z > 0.5) diffuseColor.rgb *= beamFx();');
      };
      mat.customProgramCacheKey = () => 'beast-beam-fx';
    }
    const m = new THREE.Mesh(g, mat);
    m.renderOrder = 2; // after the opaque world and the liquids
    group.add(m);
  }
  if (sprites.length) {
    const pos = new Float32Array(sprites.length * 3);
    const col = new Float32Array(sprites.length * 3);
    const size = new Float32Array(sprites.length);
    const anim = new Float32Array(sprites.length);
    const c = new THREE.Color();
    sprites.forEach(([x, y, z, r, hex, flare, , , , a], i) => {
      pos.set([x, y, z], i * 3);
      c.set(hex);
      // flares (Q3 autosprite glow quads) are brighter and as big as their quad
      const k = flare ? 3 : 1;
      col.set([c.r * k, c.g * k, c.b * k], i * 3);
      size[i] = flare ? r * 1.6 : Math.min(r, 32) * 1.4;
      anim[i] = out.anims && a ? a : 0;
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setAttribute('size', new THREE.BufferAttribute(size, 1));
    g.setAttribute('anim', new THREE.BufferAttribute(anim, 1));
    const mat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uScale: { value: 600 }, ...animUniforms },
      vertexShader: haloVert, fragmentShader: haloFrag,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const pts = new THREE.Points(g, mat);
    pts.frustumCulled = false;
    group.add(pts);
    out.halos = mat;
  }
  return out;
}

// ------------------------------------------------------------ portals

// Teleporters are opaque (nothing is seen through them: Q3's never were),
// filled with Quake 1's teleporter swirl: noise warped by noise, folded up
// into bright smoke.

let _noiseTex = null;
// 256x256 value noise, green the red shifted by (37, 17): one fetch gives
// both z slices of 3D noise (the usual Shadertoy trick)
function noiseTexture() {
  if (_noiseTex) return _noiseTex;
  const S = 256, r = new Uint8Array(S * S), data = new Uint8Array(S * S * 4);
  for (let i = 0; i < r.length; i++) r[i] = Math.random() * 256;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const o = (y * S + x) * 4;
    data[o] = r[y * S + x];
    data[o + 1] = r[((y - 17) & 255) * S + ((x - 37) & 255)];
    data[o + 3] = 255;
  }
  _noiseTex = new THREE.DataTexture(data, S, S);
  _noiseTex.wrapS = _noiseTex.wrapT = THREE.RepeatWrapping;
  _noiseTex.magFilter = _noiseTex.minFilter = THREE.LinearFilter;
  _noiseTex.needsUpdate = true;
  return _noiseTex;
}

const portalVert = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;
const portalFrag = `
  uniform float uTime;
  uniform sampler2D uNoise;
  uniform vec2 uHalf;      // the opening's half size (world units) over uv -1..1
  uniform float uSwirl;    // how much of the swirl fill shows
  varying vec2 vUv;
  float noise(vec3 x) {
    vec3 p = floor(x), f = smoothstep(0.0, 1.0, fract(x));
    vec2 uv = (p.xy + vec2(37.0, 17.0) * p.z) + f.xy;
    vec2 rg = texture2D(uNoise, (uv + 0.5) / 256.0).yx;
    return mix(rg.x, rg.y, f.z) * 2.0 - 1.0;
  }
  vec2 swirl(vec2 p) { return vec2(noise(vec3(p, 0.33)), noise(vec3(p.yx, 0.66))); }
  float vortex(vec2 p) {
    float c = 1.0;
    for (int i = 0; i < 3; i++) c += texture2D(uNoise, p + 0.02 * swirl(3.66 * p + uTime * 0.33)).x * c * c;
    return c * 0.033;
  }
  void main() {
    vec2 q = (vUv * 2.0 - 1.0) * uHalf;
    float R = max(uHalf.x, uHalf.y);
    // chunky texels, like a Quake 1 texture drawn unfiltered: the swirl is
    // worked out once per cell of a fixed world-space grid
    q = (floor(q / 2.0) + 0.5) * 2.0;
    vec3 col = vortex(q / (R * 9.0)) * vec3(0.85, 0.9, 1.0) * uSwirl;
    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

// opaque, or additive: light only (a column's glow)
function portalMaterial(half, { swirl = 1, additive = false } = {}) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: Math.random() * 10 }, uNoise: { value: noiseTexture() }, uHalf: { value: new THREE.Vector2(...half) },
      uSwirl: { value: swirl },
    },
    vertexShader: portalVert, fragmentShader: portalFrag, side: THREE.DoubleSide,
    ...(additive ? { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending } : {}),
  });
}

// Which way does a doorway portal face? Sample 16 horizontal directions and
// take the middle of the most open arc. Handles walk-through doors, portals
// set into a wall, and ones built diagonally into a corner.
function portalFacing(world, c, size) {
  // a clearly thin slab faces along its thin axis (towards the open side)
  if (size[0] > size[1] * 1.5 || size[1] > size[0] * 1.5 || !world) {
    const axis = size[0] < size[1] ? 0 : 1;
    if (!world) return axis === 0 ? [1, 0] : [0, 1];
    const d = [0, 0]; d[axis] = 1;
    const f = (sgn) => world.trace(c, [c[0] + d[0] * sgn * 300, c[1] + d[1] * sgn * 300, c[2]]).fraction;
    return f(1) >= f(-1) ? d : [-d[0], -d[1]];
  }
  const N = 16, R = 300;
  const free = [];
  for (let k = 0; k < N; k++) {
    const a = (k / N) * Math.PI * 2;
    free.push(world.trace(c, [c[0] + Math.cos(a) * R, c[1] + Math.sin(a) * R, c[2]]).fraction * R);
  }
  const max = Math.max(...free);
  const open = free.map((f) => f >= max * 0.9);
  // longest circular run of open directions
  let best = { start: 0, len: 0 };
  for (let k = 0; k < N; k++) {
    if (!open[k] || open[(k + N - 1) % N]) continue;
    let len = 0;
    while (len < N && open[(k + len) % N]) len++;
    if (len > best.len) best = { start: k, len };
  }
  if (!best.len) best = { start: free.indexOf(max), len: 1 };
  const mid = ((best.start + (best.len - 1) / 2) / N) * Math.PI * 2;
  return [Math.cos(mid), Math.sin(mid)];
}

// Every teleporter gets a portal: the map's own surface where it has one
// (an energy column on the stock pad model, or a membrane), otherwise a
// generated rectangle that fills its doorway or lies on its floor.
export function buildPortals(group, teleports, world, mesh) {
  const portals = [];
  let off = 0; // each teleporter's run of triangles in the merged surface arrays
  for (const tp of teleports || []) {
    const base = { dest: tp.dest, yaw: tp.yaw, mats: [] };
    if (tp.ptris && mesh?.portalPositions?.length) {
      const n = tp.ptris * 9;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(mesh.portalPositions.subarray(off, off + n), 3));
      g.setAttribute('uv', new THREE.BufferAttribute(mesh.portalUVs.subarray((off / 3) * 2, ((off + n) / 3) * 2), 2));
      off += n;
      const column = tp.shape === 'cylinder';
      const [mn, mx] = tp.pbox;
      const ext = [mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]];
      const center = new THREE.Vector3((mn[0] + mx[0]) / 2, (mn[1] + mx[1]) / 2, (mn[2] + mx[2]) / 2);
      const p = { ...base, kind: 'plane', center };
      if (column) {
        // the column glows with the swirl (u runs twice round it)
        const r = Math.max(ext[0], ext[1]) / 2;
        const mat = portalMaterial([Math.PI * r / 2, ext[2] / 2], { swirl: 0.6, additive: true });
        group.add(new THREE.Mesh(g, mat));
        p.kind = 'column';
        p.mats.push(mat);
      } else {
        // (the server projects it onto its two widest axes, in axis order)
        const axes = [0, 1, 2].sort((a, b) => ext[b] - ext[a]).slice(0, 2).sort();
        const mat = portalMaterial([ext[axes[0]] / 2, ext[axes[1]] / 2]);
        group.add(new THREE.Mesh(g, mat));
        p.mats.push(mat);
      }
      portals.push(p);
      if (tp.portal) continue;
    } else if (tp.portal) continue; // (a map converted before per-teleporter surfaces)
    const size = [tp.max[0] - tp.min[0], tp.max[1] - tp.min[1], tp.max[2] - tp.min[2]];
    const c = [(tp.min[0] + tp.max[0]) / 2, (tp.min[1] + tp.max[1]) / 2, (tp.min[2] + tp.max[2]) / 2];
    // a flat wide trigger is a floor pad; otherwise it's a doorway
    const flat = size[2] < Math.max(size[0], size[1]) * 0.6;
    let w, h;
    const quad = new THREE.Group();
    if (flat) {
      w = size[0]; h = size[1];
      quad.position.set(c[0], c[1], tp.min[2] + 2);
    } else {
      const n = portalFacing(world, c, size); // horizontal normal of the portal
      const wdir = [-n[1], n[0]]; // width direction along the portal plane
      w = Math.abs(wdir[0]) * size[0] + Math.abs(wdir[1]) * size[1];
      h = size[2];
      // fit to the real opening: trace to the frame on each side
      if (world) {
        const reach = (d, max) => world.trace(c, [c[0] + d[0] * max, c[1] + d[1] * max, c[2] + d[2] * max]).fraction * max;
        // just in front of the back wall if the portal is set into one
        const back = reach([-n[0], -n[1], 0], 128);
        if (back < 128 && back > 8) { c[0] -= n[0] * (back - 6); c[1] -= n[1] * (back - 6); }
        const maxW = Math.max(w, 64) * 1.6, maxH = Math.max(h, 64) * 1.6;
        const l = reach([-wdir[0], -wdir[1], 0], maxW), r = reach([wdir[0], wdir[1], 0], maxW);
        const dn = reach([0, 0, -1], maxH), up = reach([0, 0, 1], maxH);
        // re-centre on the opening, but never shrink below the trigger itself
        if (l < maxW && r < maxW && l + r >= w * 0.8) { const sh = (r - l) / 2; c[0] += wdir[0] * sh; c[1] += wdir[1] * sh; w = Math.max(w, l + r); }
        if (dn < maxH && up < maxH && dn + up >= h * 0.8) { c[2] += (up - dn) / 2; h = Math.max(h, dn + up); }
      }
      // local X = along the plane, Y = world up, Z = facing
      const X = new THREE.Vector3(wdir[0], wdir[1], 0), Y = new THREE.Vector3(0, 0, 1), Z = new THREE.Vector3(n[0], n[1], 0);
      quad.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(X, Y, Z));
      quad.position.set(c[0], c[1], c[2]);
    }
    w = Math.max(32, Math.min(w, 320)) * 0.98;
    h = Math.max(32, Math.min(h, 320)) * 0.98;
    const mat = portalMaterial([w / 2, h / 2]);
    quad.add(new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat));
    group.add(quad);
    portals.push({ ...base, kind: flat ? 'floor' : 'door', center: quad.position.clone(), mats: [mat] });
  }
  return portals;
}

// ------------------------------------------------------------ liquids

// Points on the upward-facing lava and slime surfaces of the map, sampled
// by area, for the blobs and bubbles that come out of them.
const N3 = [0, 0, 0];
export function buildLiquids(mesh) {
  if (!mesh?.mats) return null;
  const P = mesh.positions, M = mesh.mats;
  const out = { lava: [], slime: [] };
  const tris = { lava: [], slime: [] };
  for (let v = 0; v + 2 < M.length; v += 3) {
    const kind = M[v] === 1 ? 'lava' : M[v] === 2 ? 'slime' : null;
    if (!kind) continue;
    const a = v * 3;
    const [nx, ny, nz] = faceCross(P, a, N3);
    const area = Math.hypot(nx, ny, nz) / 2;
    if (area < 1 || Math.abs(nz) / (area * 2) < 0.8) continue; // only (roughly) level surfaces
    tris[kind].push([a, area]);
  }
  for (const kind of ['lava', 'slime']) {
    const list = tris[kind];
    const total = list.reduce((t, x) => t + x[1], 0);
    if (!total) continue;
    const n = Math.min(400, Math.ceil(total / 4000));
    for (let k = 0; k < n; k++) {
      let r = Math.random() * total, i = 0;
      while (r > list[i][1] && i < list.length - 1) r -= list[i++][1];
      const a = list[i][0];
      let u = Math.random(), w = Math.random();
      if (u + w > 1) { u = 1 - u; w = 1 - w; }
      out[kind].push([
        P[a] + (P[a + 3] - P[a]) * u + (P[a + 6] - P[a]) * w,
        P[a + 1] + (P[a + 4] - P[a + 1]) * u + (P[a + 7] - P[a + 1]) * w,
        P[a + 2] + (P[a + 5] - P[a + 2]) * u + (P[a + 8] - P[a + 2]) * w,
      ]);
    }
  }
  return out.lava.length || out.slime.length ? { ...out, lavaT: 0, slimeT: 0 } : null;
}

// near the camera only; how often scales with the frame budget
function nearPoint(list, camPos) {
  for (let tries = 0; tries < 6; tries++) {
    const p = list[Math.floor(Math.random() * list.length)];
    if (!camPos || Math.hypot(p[0] - camPos.x, p[1] - camPos.y, p[2] - camPos.z) < 1600) return p;
  }
  return null;
}
function updateLiquids(L, dt, effects, camPos) {
  const rate = (PERF.fast ? 0.5 : 1) * (1 - 0.6 * PERF.load);
  if (L.lava.length && (L.lavaT -= dt * rate) <= 0) {
    L.lavaT = 2.5 + Math.random() * 2.5;
    const p = nearPoint(L.lava, camPos);
    // only where there's room overhead for the arc
    const room = p && effects.world ? effects.world.trace([p[0], p[1], p[2] + 4], [p[0], p[1], p[2] + 220]).fraction : 1;
    if (p && room > 0.9) {
      // one or two blobs close together: they overlap into one molten mass
      const up = 300 + Math.random() * 200, dir = Math.random() * Math.PI * 2, out = 40 + Math.random() * 90;
      for (let k = 1 + Math.floor(Math.random() * 2); k > 0; k--) {
        effects.lavaBlobs.spawn({
          pos: [p[0] + (Math.random() - 0.5) * 10, p[1] + (Math.random() - 0.5) * 10, p[2] + 2],
          vel: [Math.cos(dir) * out + (Math.random() - 0.5) * 30, Math.sin(dir) * out + (Math.random() - 0.5) * 30, up * (0.85 + Math.random() * 0.3)],
          life: 2.2, size: 3.5 + Math.random() * 3, endSize: 1.5, color: 0xff6a18, grav: 800,
        });
      }
      effects.glow.spawn({ pos: [p[0], p[1], p[2] + 4], life: 0.25, size: 14, endSize: 2, color: 0xff7a20 });
    }
  }
  if (L.slime.length && (L.slimeT -= dt * rate) <= 0) {
    L.slimeT = 0.08 + Math.random() * 0.15;
    const p = nearPoint(L.slime, camPos);
    if (p) effects.slimeBubbles.spawn({ pos: [p[0], p[1], p[2] + 0.5], vel: [0, 0, 2], life: 0.9 + Math.random() * 0.9, size: 2 + Math.random() * 3.5, color: 0xffffff });
  }
}

// ------------------------------------------------------------ jump pads

// Particles streaming off a jump pad along its launch direction: they leave
// slowly and a little big, speed up exponentially (negative drag) and shrink
// away to nothing. pad: { center, r, velocity, color, emit }
function padParticles(effects, pad, dt) {
  const v = pad.velocity;
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  pad.emit += dt * 36 * (PERF.fast ? 0.5 : 1) * (1 - 0.5 * PERF.load);
  for (; pad.emit >= 1; pad.emit--) {
    const a = Math.random() * Math.PI * 2, rr = pad.r * Math.sqrt(Math.random()) * 0.8;
    const s = 10 + Math.random() * 6;
    effects.glow.spawn({
      pos: [pad.center.x + Math.cos(a) * rr, pad.center.y + Math.sin(a) * rr, pad.center.z + 2],
      vel: [v[0] / len * s, v[1] / len * s, v[2] / len * s],
      life: 0.8 + Math.random() * 0.25, size: 2.8, endSize: 0.2, color: pad.color, drag: -4.5,
    });
  }
}

export function buildPadIndicators(group, pads) {
  const out = [];
  for (const pad of pads || []) {
    const size = [pad.max[0] - pad.min[0], pad.max[1] - pad.min[1]];
    const r = Math.max(16, Math.min(80, Math.min(size[0], size[1]) * 0.5));
    const g = new THREE.Group();
    g.position.set((pad.min[0] + pad.max[0]) / 2, (pad.min[1] + pad.max[1]) / 2, pad.min[2] + 1.5);
    const col = new THREE.Color(0x40ffb0);
    const base = new THREE.Mesh(new THREE.RingGeometry(r * 0.85, r, 24),
      new THREE.MeshBasicMaterial({ color: col.clone().multiplyScalar(1.3), transparent: true, opacity: 0.9, side: THREE.DoubleSide, forceSinglePass: true, fog: false }));
    g.add(base);
    // arrow pointing where the pad throws you
    const v = pad.velocity;
    const hs = Math.hypot(v[0], v[1]);
    const arrow = new THREE.Group();
    if (hs > 50) {
      const shape = new THREE.Shape();
      const w = r * 0.35;
      shape.moveTo(r * 0.55, 0); shape.lineTo(-r * 0.1, w); shape.lineTo(-r * 0.1, w * 0.4);
      shape.lineTo(-r * 0.5, w * 0.4); shape.lineTo(-r * 0.5, -w * 0.4); shape.lineTo(-r * 0.1, -w * 0.4); shape.lineTo(-r * 0.1, -w);
      const am = new THREE.Mesh(new THREE.ShapeGeometry(shape),
        new THREE.MeshBasicMaterial({ color: col.clone().multiplyScalar(1.4), transparent: true, opacity: 0.85, side: THREE.DoubleSide, forceSinglePass: true, fog: false }));
      am.position.z = 0.5;
      arrow.add(am);
      arrow.rotation.z = Math.atan2(v[1], v[0]);
    } else {
      // straight up: chevrons
      for (let i = 0; i < 3; i++) {
        const ch = new THREE.Mesh(new THREE.ConeGeometry(r * 0.25, r * 0.3, 4),
          new THREE.MeshBasicMaterial({ color: col.clone().multiplyScalar(1.3), transparent: true, opacity: 0.8, fog: false }));
        ch.rotation.x = Math.PI / 2;
        ch.position.z = 10 + i * 16;
        arrow.add(ch);
      }
    }
    g.add(arrow);
    group.add(g);
    out.push({ group: g, arrow, r, upward: hs <= 50, center: g.position, velocity: v, color: 0x40ffb0, emit: 0 });
  }
  return out;
}

// ------------------------------------------------------------ light shafts

// Fake volumetric light: soft shafts fixed in the world. Each shaft is an
// open cone whose shader fades it by viewing angle (so edges dissolve like
// lit air instead of looking like geometry), along its length, and with
// slowly drifting dust. All shafts share one mesh (one draw call).
const shaftVert = `
  attribute float along;
  attribute float anim;
  attribute vec3 color;
  varying float vAlong;
  varying vec3 vColor;
  varying vec3 vNormal;
  varying vec3 vWorld;
  ${ANIM_GLSL}
  void main() {
    vAlong = along;
    // a pulsing lamp's shaft pulses with it
    vColor = anim > 0.5 ? color * animTexel(anim, 0.0).a : color;
    vec4 w = modelMatrix * vec4(position, 1.0);
    vWorld = w.xyz;
    vNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * w;
  }`;
const shaftFrag = `
  uniform float uTime;
  uniform float uIntensity;
  varying float vAlong;
  varying vec3 vColor;
  varying vec3 vNormal;
  varying vec3 vWorld;
  float h31(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float noise(vec3 p) {
    vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(h31(i), h31(i + vec3(1,0,0)), f.x), mix(h31(i + vec3(0,1,0)), h31(i + vec3(1,1,0)), f.x), f.y),
               mix(mix(h31(i + vec3(0,0,1)), h31(i + vec3(1,0,1)), f.x), mix(h31(i + vec3(0,1,1)), h31(i + vec3(1,1,1)), f.x), f.y), f.z);
  }
  void main() {
    vec3 view = normalize(cameraPosition - vWorld);
    // facing the viewer = looking through the most "air": brightest
    float nl = length(vNormal);
    float edge = nl > 1e-6 ? pow(abs(dot(vNormal / nl, view)), 1.6) : 0.0;
    float fall = pow(1.0 - vAlong, 1.7) * smoothstep(0.0, 0.08, vAlong);
    float dust = 0.7 + 0.3 * noise(vWorld * 0.03 + vec3(0.0, 0.0, uTime * 0.25)) + 0.15 * noise(vWorld * 0.11 - uTime * 0.2);
    gl_FragColor = vec4(vColor * uIntensity * edge * fall * dust, 1.0);
  }`;

// shafts: [{ pos: [x,y,z], dir: [x,y,z] (unit), len, r0, r1, color: hex, k }]
function buildShaftMesh(group, shafts, intensity) {
  if (!shafts.length) return null;
  const SEG = 12;
  const pos = [], col = [], along = [], anim = [], idx = [];
  const up = new THREE.Vector3(), dir = new THREE.Vector3(), u = new THREE.Vector3(), v = new THREE.Vector3(), c = new THREE.Color();
  for (const sh of shafts) {
    dir.set(...sh.dir).normalize();
    up.set(0, 0, 1);
    if (Math.abs(dir.dot(up)) > 0.9) up.set(1, 0, 0);
    u.crossVectors(dir, up).normalize();
    v.crossVectors(dir, u).normalize();
    c.set(sh.color).multiplyScalar(sh.k ?? 1);
    const base = pos.length / 3;
    for (let i = 0; i <= SEG; i++) {
      const a = (i / SEG) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
      for (const [rad, d, t] of [[sh.r0, 0, 0], [sh.r1, sh.len, 1]]) {
        pos.push(sh.pos[0] + dir.x * d + (u.x * ca + v.x * sa) * rad,
          sh.pos[1] + dir.y * d + (u.y * ca + v.y * sa) * rad,
          sh.pos[2] + dir.z * d + (u.z * ca + v.z * sa) * rad);
        col.push(c.r, c.g, c.b);
        along.push(t);
        anim.push(sh.anim || 0);
      }
    }
    for (let i = 0; i < SEG; i++) {
      const a0 = base + i * 2, a1 = a0 + 2;
      idx.push(a0, a0 + 1, a1, a1, a0 + 1, a1 + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('along', new THREE.Float32BufferAttribute(along, 1));
  g.setAttribute('anim', new THREE.Float32BufferAttribute(anim, 1));
  g.setIndex(idx);
  g.computeVertexNormals();
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uIntensity: { value: intensity }, ...animUniforms },
    vertexShader: shaftVert, fragmentShader: shaftFrag,
    transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true, blending: THREE.AdditiveBlending,
  });
  const mesh = new THREE.Mesh(g, mat);
  mesh.frustumCulled = false;
  group.add(mesh);
  return { mat };
}

// Lamp shafts for imported Q3 maps.
export function buildLightCones(group, sprites) {
  const list = (sprites || []).filter((s) => s[3] >= 18 && s.length >= 9).sort((a, b) => b[3] - a[3]).slice(0, 400);
  const shafts = [];
  for (const [x, y, z, r, hex, , nx, ny, nz, anim] of list) {
    // Q3 winds front faces clockwise, so the stored normal points into the
    // lamp; the light shines the other way
    const l = Math.hypot(nx, ny, nz);
    if (l < 0.3) continue;
    shafts.push({ pos: [x, y, z], dir: [-nx / l, -ny / l, -nz / l], len: Math.min(190, r * 3.4), r0: r * 0.5, r1: r * 1.6, color: hex, anim: anim || 0 });
  }
  return buildShaftMesh(group, shafts, 0.09);
}

// Torch / brazier flames (Q3 textures/sfx/flame*): the map's own flame
// quads, drawn with procedural animated fire instead of the missing animMap
// frames. UVs are the surface's texture coords: t runs top (0) to bottom (1).
const flameVert = /* glsl */`
  attribute vec2 aUv;
  varying vec2 vUv;
  varying float vSeed;
  void main() {
    vUv = aUv;
    vec4 w = modelMatrix * vec4(position, 1.0);
    // one random phase per torch (flames within 48 units share it)
    vSeed = fract(sin(dot(floor(w.xyz / 48.0), vec3(12.9898, 78.233, 37.719))) * 43758.5453);
    gl_Position = projectionMatrix * viewMatrix * w;
  }
`;
const flameFrag = /* glsl */`
  uniform float uTime;
  varying vec2 vUv;
  varying float vSeed;
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  float fbm(vec2 p) {
    float a = 0.5, s = 0.0;
    for (int i = 0; i < 4; i++) { s += a * noise(p); p = p * 2.03 + 17.0; a *= 0.5; }
    return s;
  }
  void main() {
    vec2 uv = vec2(clamp(vUv.x, 0.0, 1.0), 1.0 - clamp(vUv.y, 0.0, 1.0)); // y: 0 at the base, 1 at the tip
    float t = uTime * (1.0 + vSeed * 0.3) + vSeed * 50.0;
    // turbulence rising through the flame, stronger towards the tip
    float n = fbm(vec2(uv.x * 3.0, uv.y * 2.2 - t * 2.2));
    float n2 = fbm(vec2(uv.x * 4.5 + 3.0, uv.y * 3.5 - t * 3.2));
    float x = uv.x - 0.5 + (n - 0.5) * 0.35 * uv.y + sin(t * 3.1 + uv.y * 4.0) * 0.035 * uv.y;
    // teardrop: round and wide at the base, licking up to a point
    float width = mix(0.46, 0.06, pow(uv.y, 1.3)) * (0.9 + 0.2 * n2);
    float body = 1.0 - smoothstep(width * 0.15, width, abs(x));
    float height = 1.0 - smoothstep(0.3 + n * 0.3, 0.85, uv.y + (n2 - 0.5) * 0.18);
    float base = smoothstep(0.0, 0.12, uv.y);
    float f = clamp(body * height * base, 0.0, 1.0);
    // yellow core near the base, orange body, deep red edges and tips
    vec3 col = mix(vec3(0.7, 0.1, 0.01), vec3(1.0, 0.42, 0.04), smoothstep(0.05, 0.5, f));
    col = mix(col, vec3(1.0, 0.75, 0.3), smoothstep(0.7, 1.0, f) * (1.0 - uv.y * 1.3));
    float flick = 0.85 + 0.15 * noise(vec2(t * 6.0, vSeed * 10.0));
    gl_FragColor = vec4(col * f * 0.9 * flick, 1.0);
  }
`;
export function buildFlames(group, mesh) {
  const pos = mesh?.flamePositions;
  if (!pos || !pos.length) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  geo.setAttribute('aUv', new THREE.BufferAttribute(new Float32Array(mesh.flameUVs), 2));
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 } },
    vertexShader: flameVert, fragmentShader: flameFrag,
    transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
    blending: THREE.AdditiveBlending, fog: false,
  });
  const m = new THREE.Mesh(geo, mat);
  m.renderOrder = 4;
  m.frustumCulled = false;
  group.add(m);
  // one ember source per torch: cluster the flame vertices
  const spots = new Map();
  for (let i = 0; i < pos.length; i += 3) {
    const k = `${Math.round(pos[i] / 48)},${Math.round(pos[i + 1] / 48)},${Math.round(pos[i + 2] / 48)}`;
    const s = spots.get(k) || { x: 0, y: 0, z: 0, top: -Infinity, n: 0 };
    s.x += pos[i]; s.y += pos[i + 1]; s.z += pos[i + 2]; s.top = Math.max(s.top, pos[i + 2]); s.n++;
    spots.set(k, s);
  }
  const embers = [...spots.values()].map((s) => [s.x / s.n, s.y / s.n, s.top - 4]);
  return { mat, embers };
}

export function updateWorldFx(fx, dt, time, effects, camPos) {
  if (fx.flames) {
    fx.flames.mat.uniforms.uTime.value = time;
    if (effects && camPos) {
      for (const e of fx.flames.embers) {
        if (Math.random() > dt * 2.5) continue;
        if (Math.abs(e[0] - camPos.x) + Math.abs(e[1] - camPos.y) > 2500) continue;
        effects.glow.spawn({ pos: [e[0] + (Math.random() - 0.5) * 6, e[1] + (Math.random() - 0.5) * 6, e[2]], vel: [(Math.random() - 0.5) * 12, (Math.random() - 0.5) * 12, 40 + Math.random() * 40], life: 0.7 + Math.random() * 0.6, size: 0.9, endSize: 0, color: Math.random() < 0.5 ? 0xffa030 : 0xff6010, drag: 0.6 });
      }
    }
  }
  if (fx.cones) fx.cones.mat.uniforms.uTime.value = time;
  for (const f of fx.fog || []) {
    f.mat.uniforms.uTime.value = time;
    const inside = camPos && camPos.x > f.min[0] && camPos.x < f.max[0] && camPos.y > f.min[1] && camPos.y < f.max[1] &&
      camPos.z > f.min[2] && camPos.z < f.max[2];
    // outside: march from the front faces; inside: from the camera, using back faces
    const side = inside ? THREE.BackSide : THREE.FrontSide;
    if (f.mat.side !== side) { f.mat.side = side; f.mat.depthTest = !inside; f.mat.needsUpdate = true; }
    f.mat.uniforms.uInside.value = inside ? 1 : 0;
  }

  if (fx.lamps?.anims) updateAnims(fx.lamps.anims, time);
  if (fx.lamps?.halos) fx.lamps.halos.uniforms.uTime.value = time;
  // (lamps without a wave in their shader stay steady)
  for (const p of fx.portals || []) for (const m of p.mats) m.uniforms.uTime.value += dt;
  if (fx.liquids && effects) updateLiquids(fx.liquids, dt, effects, camPos);
  for (const pad of fx.pads || []) {
    if (effects) padParticles(effects, pad, dt);
    if (pad.upward) pad.arrow.position.z = (time * 20) % 16;
    else pad.arrow.scale.setScalar(1 + Math.sin(time * 5) * 0.08);
  }
}
