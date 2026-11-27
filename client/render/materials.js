// Procedural, animated surface materials, computed in world space on the
// GPU (no texture files). A per-vertex material id picks the pattern:
//   0 generic   1 lava    2 slime/acid  3 water   4 grate   5 metal
//   6 wood      7 brick   8 tile        9 stone  10 sand   11 snow
//  12 ice      13 crate  14 rock   15 smooth 16 blocks  17 trim
//  18 support  19 brushed 20 skin  21 plate  22 team
// The Q3 families (server/bsp.js classifyMaterial picks them by shader name):
//   rock     natural rock, earth, concrete: seamless lumps and hairline cracks
//   smooth   arches and curved patches: clean, 3D noise only, so the facets
//            of a tessellated curve never show a seam (and it is smooth-shaded)
//   blocks   gothic_block / gothic_wall: Q3's ashlar (blocks9, blocks11b,
//            killblock): courses of mixed heights, big blocks with columns of
//            small ones, embossed edges, grime streaks, a few cracks; on
//            floors (largeblockfloor, largerblock) the same at half size
//   trim     gothic_trim, borders, steps: horizontal bands, lips, grooves and
//            rows of rivets
//   support  base_support, metalsupport4, pillars: riveted vertical plates
//   brushed  rust / steel / iron: brushed streaks, rust blotches and pits
//   skin     Q3's skin / flesh / pulpy walls: bulges crossed by veins
//   plate    diamond (tread) plate floors, st_floor1 / eq2_floor
//   metal    tech panels (st_grpan, base_wall): chamfered riveted plates
//   team     CTF / team panels: metal panels whose seams glow in team colour
// Patterns stay subtle on solid surfaces so the flat low-poly look reads
// through; liquids are animated and self-lit.
//
// Relief (steep parallax occlusion mapping): each solid pattern also has a
// height field (mortar, grout, cracks, plank gaps, grate holes, rivets).
// Up close, the view ray is marched down into it in the face's own plane
// and the pattern is drawn where the ray lands, so bricks and flagstones
// stand proud of their joints with no extra geometry; the crevices are
// shaded by depth and the slopes lit from above. It fades out with
// distance and costs nothing there (and can be switched off).
import * as THREE from 'three';

export const MAT = { generic: 0, lava: 1, slime: 2, water: 3, grate: 4, metal: 5, wood: 6, brick: 7, tile: 8, stone: 9, sand: 10, snow: 11, ice: 12, crate: 13, rock: 14,
  smooth: 15, blocks: 16, trim: 17, support: 18, brushed: 19, skin: 20, plate: 21, team: 22 };
// added to a material id on curved patch triangles (server/bsp.js MAT_CURVED):
// smooth-shaded, the pattern projected along the curve
const MAT_CURVED = 128;

const shared = { uTime: { value: 0 }, uRelief: { value: 1 }, uPicmip: { value: 0 }, uFullbright: { value: 0 } };
export function updateMaterials(time) { shared.uTime.value = time; }
// the clock the world materials animate by (seconds), for other shaders
export const worldTime = shared.uTime;
export function setRelief(on) { shared.uRelief.value = on ? 1 : 0; }
// Quake 3's r_picmip, 0..10: surface detail blends away towards each face's
// plain colour; at 10 solid surfaces are flat colour and the pattern maths
// (and relief) is skipped entirely. Liquids keep their animation.
export function setPicmip(v) { shared.uPicmip.value = Math.max(0, Math.min(10, Number(v) || 0)); }
// Quake 3's r_fullbright: world surfaces drop the baked lightmap for their
// texture's colour at one neutral light (the aFull vertex colours the map
// converter stores). Dynamic lights, glows and effects stay. Live: a uniform.
export function setFullbright(on) { shared.uFullbright.value = on ? 1 : 0; }
export function fullbrightOn() { return shared.uFullbright.value > 0.5; }

// Animated Q3 shaders (render/fx-world.js fills the table every frame): one
// texel column per anim (index 0 = still), five rows:
//   0  rgb: additive overlay colour x wave   a: lamp glow factor
//   1  xyz: scroll offset (world units)       a: rotation (radians)
//   2  xyz: texture centre                    a: stretch scale
//   3  xyz: rotation axis (surface normal)     a: jump pad ring radius (0: none)
//   4  xyz: turbulence vector                 a: turbulence phase (0..1)
// Vertices carry the index in a float attribute (aAnim / anim).
export const animUniforms = { uAnimTex: { value: null }, uAnimSize: { value: new THREE.Vector2(1, 5) } };
export const ANIM_GLSL = /* glsl */`
  uniform sampler2D uAnimTex;
  uniform vec2 uAnimSize;
  vec4 animTexel(float i, float row) { return texture2D(uAnimTex, vec2((i + 0.5) / uAnimSize.x, (row + 0.5) / uAnimSize.y)); }
`;
// where a surface's pattern is sampled: tcMod stretch / rotate about the
// texture centre, then scroll and turb (all in the surface's own plane)
const ANIM_MOVE = /* glsl */`
  vec3 animMove(float i, vec3 p) {
    vec4 r1 = animTexel(i, 1.0), r2 = animTexel(i, 2.0), r3 = animTexel(i, 3.0), r4 = animTexel(i, 4.0);
    vec3 d = (p - r2.xyz) * r2.w;
    if (r1.w != 0.0) {
      vec3 k = r3.xyz;
      float c = cos(r1.w), s = sin(r1.w);
      d = d * c + cross(k, d) * s + k * dot(k, d) * (1.0 - c);
    }
    return r2.xyz + d + r1.xyz + r4.xyz * sin((dot(p, vec3(1.0 / 1024.0)) + r4.w) * 6.2831853);
  }
`;

// A jump pad's pulsing stage (server/bsp.js padAnimOf): rings round the pad
// texture's centre instead of the whole surface flashing. vAnimPad: offset
// from the centre in ring radii (xyz), the stage's tcMod stretch scale (w:
// the rings breathe with it). A soft glow in the middle, a bright outer ring
// and a fainter inner one, all inside the pad's own tile.
const PAD_GLSL = /* glsl */`
  float padRing() {
    float q0 = length(vAnimPad.xyz);
    float q = q0 * abs(vAnimPad.w);
    float px = max(fwidth(q), 1e-3);
    float outer = 0.85 * smoothstep(0.07 + px, 0.0, abs(q - 0.8));
    float innerR = smoothstep(0.04 + px, 0.0, abs(q - 0.5)) * 0.45;
    float disc = 0.22 * (1.0 - smoothstep(0.0, 0.9, q));
    return (outer + innerR + disc) * (1.0 - smoothstep(0.95, 1.05, q0));
  }
`;

const GLSL = /* glsl */`
  varying float vMat;
  varying vec3 vWPos;
  varying vec3 vWN;   // smoothed world-space normal (curved patches)
  varying vec4 vFace; // per surface: pattern origin (xy) and fit scale (zw), see world.js
  uniform float uTime;
  uniform float uRelief;
  uniform float uPicmip;
  uniform float uMover;

  float h21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  float h31(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float vnoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(h21(i), h21(i + vec2(1, 0)), u.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), u.x), u.y);
  }
  float fbm(vec2 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + 17.1; a *= 0.5; } return s; }
  // cellular: x = distance to nearest cell point, y = to the second nearest, z = cell id
  vec3 cells(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    float d1 = 8.0, d2 = 8.0, id = 0.0;
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(x, y);
      vec2 o = vec2(h21(i + g), h21(i + g + 7.7));
      float d = length(g + o - f);
      if (d < d1) { d2 = d1; d1 = d; id = h21(i + g + 3.3); } else if (d < d2) d2 = d;
    }
    return vec3(d1, d2, id);
  }
  // project world position onto the plane of the (flat) face
  vec2 faceUV(vec3 wp, vec3 n) {
    // floors and ceilings in xy; walls along their own horizontal direction
    // and up (so slanted walls aren't stretched)
    if (abs(n.z) >= 0.7) return wp.xy;
    vec2 t = normalize(vec2(-n.y, n.x) + 1e-6);
    return vec2(dot(wp.xy, t), wp.z);
  }
  // animated caustics (the classic iterated-sine water caustic): bright,
  // wandering lines of focused light, 0..1
  float causticLines(vec2 p, float t) {
    vec2 i = p;
    float c = 1.0;
    for (int n = 0; n < 4; n++) {
      float tt = t * (1.0 - 3.5 / float(n + 1));
      i = p + vec2(cos(tt - i.x) + sin(tt + i.y), sin(tt - i.y) + cos(tt + i.x));
      c += 1.0 / length(vec2(p.x / (sin(i.x + tt) / 0.005), p.y / (cos(i.y + tt) / 0.005)));
    }
    c = 1.17 - pow(c / 4.0, 1.4);
    return clamp(pow(abs(c), 8.0), 0.0, 1.0);
  }
  float grid(vec2 uv, vec2 size, float line) {
    vec2 g = abs(fract(uv / size) - 0.5) * size;
    return smoothstep(line * 0.5, line, min(g.x, g.y));
  }

  // ---- relief: height fields (1 = the surface, 0 = the bottom of a joint)
  float reliefDepth(int m) {
    if (m == 7) return 1.8;   // brick (small courses)
    if (m == 9) return 4.5;   // stone
    if (m == 8) return 2.0;   // tile
    if (m == 13) return 2.6;  // crate
    if (m == 6) return 1.6;   // wood
    if (m == 4) return 7.0;   // grate: deep holes
    if (m == 5) return 1.3;   // metal seams, rivets
    if (m == 14) return 3.0;  // rock: soft lumps and veins
    if (m == 16) return 3.2;  // blocks: bevelled joints
    if (m == 17) return 2.4;  // trim: grooves and studs
    if (m == 18) return 2.6;  // support: ribs
    if (m == 20) return 2.8;  // skin: bulges and veins
    if (m == 21) return 1.4;  // plate: raised diamonds
    if (m == 22) return 1.3;  // team panels (as metal)
    if (m == 19) return 0.8;  // brushed / pitted metal: shallow pits
    return 0.0;               // smooth and the rest: flat
  }
  float vnoise3(vec3 p) {
    vec3 i = floor(p), f = fract(p);
    vec3 u = f * f * (3.0 - 2.0 * f);
    float a = mix(mix(h31(i), h31(i + vec3(1, 0, 0)), u.x), mix(h31(i + vec3(0, 1, 0)), h31(i + vec3(1, 1, 0)), u.x), u.y);
    float b = mix(mix(h31(i + vec3(0, 0, 1)), h31(i + vec3(1, 0, 1)), u.x), mix(h31(i + vec3(0, 1, 1)), h31(i + vec3(1, 1, 1)), u.x), u.y);
    return mix(a, b, u.z);
  }
  // pattern scale for this pixel (set per face in surfacePattern): floors lay
  // the gothic blocks out at half size, as Q3's largeblockfloor / largerblock
  // floors are
  float gScale = 1.0;
  // Q3's baked emboss: a block's face catches the light along its top and
  // left edges and falls into shade along its bottom and right ones.
  // c: position in the block (xy) and its size (zw); +1 lit .. -1 shaded
  float emboss(vec4 c, float w) {
    float hi = max(1.0 - smoothstep(0.0, w, c.w - c.y), 1.0 - smoothstep(0.0, w, c.x));
    float lo = max(1.0 - smoothstep(0.0, w, c.y), 1.0 - smoothstep(0.0, w, c.z - c.x));
    return hi - lo;
  }
  // Q3 gothic ashlar (blocks9, blocks11b, blocks18c, killblock): courses of
  // four heights repeating every 256 units, big blocks of a different width
  // in each course, staggered afresh every 256; some big blocks carry a
  // column of small stacked blocks at one end, some are split in two.
  // Returns the block's local frame (position xy, size zw); id: block id.
  vec4 ashlarCell(vec2 uv, out vec2 id) {
    vec2 q = uv / gScale;
    float per = floor(q.y / 256.0);
    float v = q.y - per * 256.0;
    float y0 = 192.0, h = 64.0, W = 112.0, off = 72.0;
    if (v < 48.0) { y0 = 0.0; h = 48.0; W = 96.0; off = 0.0; }
    else if (v < 144.0) { y0 = 48.0; h = 96.0; W = 128.0; off = 40.0; }
    else if (v < 192.0) { y0 = 144.0; h = 48.0; W = 80.0; off = 20.0; }
    float course = per * 256.0 + y0;
    off += floor(h21(vec2(course, 1.7)) * 4.0) * W * 0.25;
    float bx = floor((q.x + off) / W);
    float x = q.x + off - bx * W, y = v - y0;
    id = vec2(bx, course);
    float r = h21(id + 0.71);
    if (h >= 64.0) {
      if (r < 0.32) {
        // a column of small blocks at the block's right end
        float cw = 24.0;
        if (x > W - cw) {
          float ph = h / (h >= 96.0 ? 3.0 : 2.0);
          float k = floor(y / ph);
          x -= W - cw; W = cw; y -= k * ph; h = ph;
          id += vec2(0.5, k + 0.3);
        } else W -= cw;
      } else if (r < 0.5) {
        float hh = h * 0.5;
        if (y >= hh) { y -= hh; id.y += 0.5; }
        h = hh;
      }
    }
    return vec4(x, y, W, h) * gScale;
  }
  float blocksH(vec2 uv, out float tone, out vec4 cell) {
    vec2 id;
    cell = ashlarCell(uv, id);
    float d = min(min(cell.x, cell.z - cell.x), min(cell.y, cell.w - cell.y));
    // small chips along the edges (kept modest so the bevel stays crisp)
    float chip = (vnoise(uv * 0.3 + id * 7.0) - 0.5) * 1.4 + (vnoise(uv * 1.1) - 0.5) * 0.5;
    tone = h21(id + 0.37);
    return smoothstep(0.4, 1.0 + 1.6 * gScale, d + chip * gScale) * (0.9 + 0.1 * vnoise(uv * 0.06 + id * 3.1));
  }
  // trim (gothic_trim, km_arena1tower, baseboards, st_trim): a 32-unit band
  // repeated up the face: rounded lips top and bottom,
  // a groove inside each, a row of rivets along each groove and a butt joint
  // every 64 along it
  float trimH(vec2 uv) {
    float f = fract(uv.y / 32.0) * 32.0;
    float lip = smoothstep(0.2, 2.2, min(f, 32.0 - f));
    float grooves = (1.0 - smoothstep(0.0, 0.9, abs(f - 5.0))) + (1.0 - smoothstep(0.0, 0.9, abs(f - 27.0)));
    float fx = mod(uv.x, 64.0);
    float joint = 1.0 - smoothstep(0.4, 1.3, min(fx, 64.0 - fx));
    float stud = smoothstep(1.9, 0.9, length(vec2(mod(uv.x, 12.0) - 6.0, min(f, 32.0 - f) - 9.0)));
    return clamp((0.82 + 0.18 * stud) * lip - 0.45 * grooves - 0.5 * joint * step(6.0, f) * step(f, 26.0), 0.0, 1.0);
  }
  // supports (metalsupport4*, base_support): vertical riveted plates 32
  // wide and 128 tall, a column of rivets beside every seam
  float supportH(vec2 uv) {
    float sx = mod(uv.x, 32.0), sy = mod(uv.y, 128.0);
    float ex = min(sx, 32.0 - sx);
    float plate = smoothstep(0.4, 1.8, min(ex, min(sy, 128.0 - sy)));
    float rivet = smoothstep(1.9, 0.9, length(vec2(ex - 4.5, mod(sy, 12.0) - 6.0)));
    return plate * (0.86 + 0.14 * rivet);
  }
  // skin: soft bulges crossed by two sizes of wandering veins; y = vein amount
  vec2 skinHV(vec2 uv) {
    vec2 p = uv / 48.0;
    vec2 w = vec2(vnoise(p * 0.8 + 2.0), vnoise(p * 0.8 + 6.0)) - 0.5;
    float v1 = abs(vnoise(p * 1.3 + w * 1.5) * 2.0 - 1.0);
    float v2 = abs(vnoise(p * 3.1 - w * 2.0 + 4.0) * 2.0 - 1.0);
    float veins = min(1.0, (1.0 - smoothstep(0.0, 0.09, v1)) + (1.0 - smoothstep(0.0, 0.06, v2)) * 0.6);
    float bulge = vnoise(p * 2.0 + w);
    return vec2(clamp(0.3 + 0.5 * bulge + 0.3 * veins, 0.0, 1.0), veins);
  }
  // diamond (tread) plate, st_floor1 / eq2_floor: narrow raised lugs on an
  // 8-unit grid, each turned 90 degrees from its neighbours
  float plateH(vec2 uv) {
    vec2 c = floor(uv / 8.0), f = fract(uv / 8.0) - 0.5;
    float o = mod(c.x + c.y, 2.0) < 1.0 ? 1.0 : -1.0;
    vec2 r = vec2(f.x + o * f.y, f.x - o * f.y) * 0.7071;
    return 0.3 + 0.7 * smoothstep(0.31, 0.2, length(r * vec2(1.0, 3.6)));
  }
  // tech panels (storm3dm5 st_grpan / st_hpan, base_wall): plates on a
  // 64-unit grid (some split into two 64 x 32), with chamfered corners, a dark
  // gap and a bevel up to the face, a rivet in each corner and, on a few,
  // a vent of slots. Local frame like ashlarCell; pid: the panel's hash.
  vec4 panelCell(vec2 uv, out float pid) {
    vec2 c = floor(uv / 64.0);
    vec4 cell = vec4(uv - c * 64.0, 64.0, 64.0);
    pid = h21(c + 5.5);
    if (pid > 0.55 && pid < 0.8) {
      float k = step(32.0, cell.y);
      cell.y -= k * 32.0; cell.w = 32.0;
      pid = 0.5 * h21(c + k + 9.1);
    }
    return cell;
  }
  float panelD(vec4 c) {
    float a = min(c.x, c.z - c.x), b = min(c.y, c.w - c.y);
    return min(min(a, b), (a + b - 4.0) * 0.7071);
  }
  float panelVent(vec4 c, float pid) {
    return step(0.86, pid) * step(abs(c.x - 32.0), 15.0) * step(abs(c.y - 32.0), 10.0)
      * (1.0 - smoothstep(0.35, 0.5, abs(fract(c.y / 4.0) - 0.5) * 2.0));
  }
  float panelH(vec2 uv) {
    float pid;
    vec4 c = panelCell(uv, pid);
    float d = panelD(c);
    float rim = smoothstep(0.4, 1.3, d) * (0.75 + 0.25 * smoothstep(1.3, 3.5, d));
    float rivet = smoothstep(2.3, 1.0, length(vec2(min(c.x, c.z - c.x), min(c.y, c.w - c.y)) - 6.5));
    return rim * (0.86 + 0.14 * rivet) - panelVent(c, pid) * 0.6;
  }
  // bricks (streetbricks, mrc_brick): Q3's are long and low, 32 x 8
  // (eight courses to 64), running bond, thin sunken mortar
  float brickH(vec2 uv, out float tone, out vec4 cell) {
    vec2 b = uv / vec2(32.0, 8.0);
    b.x += step(1.0, mod(floor(b.y), 2.0)) * 0.5;
    vec2 id = floor(b);
    cell = vec4(fract(b) * vec2(32.0, 8.0), 32.0, 8.0);
    float d = min(min(cell.x, 32.0 - cell.x), min(cell.y, 8.0 - cell.y));
    tone = h21(id);
    return smoothstep(0.3, 1.4, d + (vnoise(uv * 0.9 + id) - 0.5) * 0.5) * (0.9 + 0.1 * tone);
  }
  // pitted metal (pitted_rust, pewter, zinc, iron): about a third of the cells
  // of a 7-unit grid hold a shallow round pit (1 = the sheet, 0 = a pit floor)
  float pitsH(vec2 uv) {
    vec3 c = cells(uv / 7.0);
    return 1.0 - 0.8 * smoothstep(0.22, 0.08, c.x) * step(0.62, c.z);
  }
  float woodH(vec2 uv) {
    float f = fract(uv.y / 16.0);
    return smoothstep(0.25, 1.3, min(f, 1.0 - f) * 16.0);
  }
  // natural rock: domain-warped lumps crossed by a few thin, wandering veins.
  // No cells or grid, so it reads as one continuous (seamless) surface.
  float rockH(vec2 uv) {
    vec2 p = uv / vec2(100.0, 70.0); // a little stretched along the strata
    vec2 w = (vec2(vnoise(p * 0.6 + 3.1), vnoise(p * 0.6 + 8.4)) - 0.5) * 2.0;
    float f = vnoise(p + w) * 0.5 + vnoise(p * 2.1 + w * 1.5) * 0.28 + vnoise(p * 4.7 - w) * 0.14 + vnoise(p * 11.0) * 0.08;
    // hairline cracks: where a warped noise crosses its midline, broken up
    // into separate runs by a second noise so they never close into rings
    float r = abs(vnoise(p * vec2(2.2, 1.3) + w * 1.8 + 5.2) * 2.0 - 1.0);
    float crack = (1.0 - smoothstep(0.0, 0.05, r)) * smoothstep(0.5, 0.75, vnoise(p * 1.4 + 11.0));
    return clamp(0.1 + 1.05 * f - crack * 0.6, 0.0, 1.0);
  }
  // the height of material m at uv, plus what its colour reuses there:
  // tone and cell (brick, blocks), the vein (skin: x), the cells (stone)
  float reliefFull(int m, vec2 uv, out float tone, out vec4 cell, out vec3 extra) {
    tone = 0.0; cell = vec4(0.0); extra = vec3(0.0);
    if (m == 14) return rockH(uv);
    if (m == 16) return blocksH(uv, tone, cell);
    if (m == 17) return trimH(uv);
    if (m == 18) return supportH(uv);
    if (m == 20) { vec2 hv = skinHV(uv); extra.x = hv.y; return hv.x; }
    if (m == 21) return plateH(uv);
    if (m == 7) return brickH(uv, tone, cell);
    if (m == 9) {
      vec3 c = cells(uv / 40.0);
      extra = c;
      return smoothstep(0.02, 0.16, c.y - c.x) * (0.84 + 0.16 * c.z) * (1.0 - c.x * 0.22);
    }
    if (m == 8) {
      vec2 g = abs(fract(uv / 32.0) - 0.5) * 32.0;
      return smoothstep(0.3, 1.7, min(g.x, g.y));
    }
    if (m == 6) return woodH(uv);
    if (m == 13) return woodH(uv) * 0.75 + (1.0 - grid(uv + 8.0, vec2(64.0), 4.0)) * 0.25;
    if (m == 4) {
      float hx = smoothstep(0.3, 0.4, fract(uv.x / 8.0)), hy = smoothstep(0.3, 0.4, fract(uv.y / 32.0));
      return 1.0 - hx * hy;
    }
    if (m == 5 || m == 22) return panelH(uv);
    if (m == 19) return pitsH(uv);
    return 1.0;
  }

  // ---- relief: march the view ray into the height field of material m at
  // pattern coordinate uv (world units, already anchored and fitted), laid in
  // the plane spanned by tu (u) and tv (v) whose outward normal is tn; fit:
  // the per-surface module fit (vFace.zw). uv moves to where the ray lands;
  // h, tone, cell, extra: the height there and what the colour reuses.
  // One call of reliefFull, in one loop: the march, the height where it
  // landed and its two neighbours for the slope. Windows' shader compiler (FXC, under ANGLE) inlines
  // the whole height library at every call site, and a loop nested in a loop
  // costs it dearly: six call sites, one in the march, took 16+ s to compile
  // on a first visit; the march nested in a loop over a curved patch's two
  // projections 7 s.
  // Returns the relief shading factor.
  float reliefMarch(int m, inout vec2 uv, vec3 tu, vec3 tv, vec3 tn, vec2 fit,
                    out float h, out float tone, out vec4 cell, out vec3 extra) {
    float relief = 1.0;
    float D = uRelief * (1.0 - uMover) * reliefDepth(m) * (1.0 - smoothstep(4.0, 7.0, uPicmip));
    float camDist = length(cameraPosition - vWPos);
    bool march = D > 0.0 && camDist < 1100.0;
    vec3 V = normalize(cameraPosition - vWPos);
    float vn = max(dot(V, tn), 0.12);
    float fade = 1.0 - smoothstep(650.0, 1100.0, camDist);
    D *= fade;
    // fewer layers looking straight at it, more at grazing angles
    float layers = mix(m == 9 || m == 14 || m == 20 || m == 19 ? 14.0 : 22.0, 6.0, vn);
    float step1 = 1.0 / layers;
    vec2 dUV = vec2(dot(V, tu), dot(V, tv)) / vn * D * step1 * fit;
    vec2 cur = uv, prevUV = uv, q = uv;
    float depth = 0.0, prevDepth = 0.0, mapD = 0.0, prevMap = 0.0;
    float hx = 0.0, hy = 0.0;
    h = 1.0; tone = 0.0; cell = vec4(0.0); extra = vec3(0.0);
    float e = 0.8, steps = 0.0;
    int phase = march ? 0 : 1; // 0: marching, 1: the height where it landed, 2 and 3: its neighbours
    for (int i = 0; i < 26; i++) {
      float tn1; vec4 cl1; vec3 ex1;
      float hh = reliefFull(m, q, tn1, cl1, ex1);
      if (phase == 0) {
        mapD = 1.0 - hh;
        if (i == 0) prevMap = mapD;
        if (steps >= layers || depth >= mapD) {
          // refine between the last two layers
          float after = mapD - depth, before = prevMap - prevDepth;
          uv = mix(cur, prevUV, clamp(after / (after - before - 1e-5), 0.0, 1.0));
          phase = 1; q = uv;
        } else {
          prevUV = cur; prevMap = mapD; prevDepth = depth;
          cur -= dUV; depth += step1; steps += 1.0;
          q = cur;
        }
      } else if (phase == 1) {
        h = hh; tone = tn1; cell = cl1; extra = ex1;
        if (!march) break;
        phase = 2; q = uv + vec2(e, 0.0);
      }
      else if (phase == 2) { hx = hh; phase = 3; q = uv + vec2(0.0, e); }
      else { hy = hh; break; }
    }
    if (march) {
      // shade: joints darker with depth, slopes lit from above
      float dx = hx - h, dy = hy - h;
      vec3 bn = normalize(tn - (tu * dx + tv * dy) / e * D * 0.6);
      vec3 L = normalize(vec3(0.35, 0.25, 0.9));
      float lit = (0.78 + 0.4 * max(dot(bn, L), 0.0)) / (0.78 + 0.4 * max(dot(tn, L), 0.0));
      // edge wear: the rims of bevels, ribs and studs catch the light (worn
      // bright), recesses stay dark (the 0.6 + 0.4 h term above)
      float wear = clamp(length(vec2(dx, dy)) / e * D * 0.35, 0.0, 1.0) * smoothstep(0.45, 0.9, h);
      relief = mix(1.0, (0.6 + 0.4 * h) * lit * (1.0 + 0.22 * wear), fade);
    }
    return relief;
  }

  // The colour of material m at pattern coordinate uv (where the relief ray
  // landed), from its height h and what reliefFull handed back there (tone,
  // cell, extra); px: world units per pixel (from the caller, where
  // derivatives are safe); relief: the shading factor from reliefMarch.
  // The see-through liquid mesh (BEAST_LIQUID) holds only lava, slime and
  // water (world.js), so its program leaves the solid patterns out.
  // Returns the shaded colour.
  vec3 patternAt(int m, vec3 col, vec2 uv, float px, float h, float tone, vec4 cell, vec3 extra, float relief, out vec3 emit) {
    emit = vec3(0.0);
    float t = uTime;
    // (px: how many world units one pixel covers: fine detail fades out
    // before it aliases into shimmering/flicker in the distance)
    vec3 baseCol = col;
    if (m == 1) {                 // lava: flowing crust, bright cracks, veins of heat
      vec2 flow = uv * 0.012 + vec2(t * 0.06, t * 0.035);
      float f = fbm(flow + fbm(flow * 2.0 + t * 0.09) * 1.5);
      vec3 c = cells(uv * 0.02 + vec2(t * 0.04, t * 0.01));
      float crack = smoothstep(0.12, 0.0, c.y - c.x);
      // caustic veins of molten rock wandering under the crust
      float vein = causticLines(uv * 0.018 + vec2(t * 0.05, 0.0), t * 0.35 + 23.0) * smoothstep(1.2, 0.2, px);
      float heat = clamp(f * 1.4 - 0.25 + crack * 0.8 + vein * 0.9, 0.0, 1.0);
      heat *= 0.9 + 0.1 * sin(t * 2.3 + f * 6.0); // it breathes
      vec3 hot = mix(vec3(0.9, 0.18, 0.02), vec3(1.0, 0.75, 0.2), heat);
      col = mix(vec3(0.12, 0.04, 0.02), hot, smoothstep(0.25, 0.7, heat));
      emit = hot * smoothstep(0.3, 0.9, heat) * 1.4 + vec3(1.0, 0.55, 0.12) * vein * 0.9;
    } else if (m == 2) {          // acid / slime: bubbling green cells
      vec3 c = cells(uv * 0.03 + vec2(0.0, t * 0.05));
      float bub = smoothstep(0.35, 0.05, c.x) * (0.5 + 0.5 * sin(t * 3.0 + c.z * 40.0));
      float f = fbm(uv * 0.02 + t * 0.08);
      vec3 base = mix(vec3(0.15, 0.45, 0.05), vec3(0.45, 0.95, 0.2), f);
      float sheen = causticLines(uv * 0.015 + vec2(0.0, t * 0.03), t * 0.25 + 7.0) * smoothstep(1.2, 0.2, px);
      col = base + bub * 0.35 + sheen * 0.25;
      emit = vec3(0.25, 0.7, 0.1) * (0.25 + bub * 0.8 + f * 0.3 + sheen * 0.8);
    } else if (m == 3) {          // water: moving caustic ripples
      vec2 p = uv * 0.02;
      float w = 0.0;
      for (int i = 0; i < 3; i++) {
        float fi = float(i);
        w += sin(dot(p, vec2(cos(fi * 2.1), sin(fi * 2.1))) * 9.0 + t * (1.2 + fi * 0.4));
      }
      vec3 c = cells(p * 3.0 + t * 0.15);
      float caustic = pow(smoothstep(0.5, 0.0, c.y - c.x), 3.0);
      // light focused by the ripples: bright wandering caustic lines
      float lines = causticLines(uv * 0.02, t * 0.5 + 11.0) * smoothstep(1.2, 0.2, px);
      col = mix(vec3(0.08, 0.28, 0.45), vec3(0.3, 0.6, 0.8), 0.5 + 0.15 * w) + caustic * 0.2 + lines * 0.55;
      emit = vec3(0.05, 0.15, 0.22) + caustic * 0.12 + vec3(0.35, 0.6, 0.7) * lines * 0.5;
#ifndef BEAST_LIQUID
    } else if (m == 4) {          // grate: bars with dark gaps
      float bars = step(0.35, fract(uv.x / 8.0)) * step(0.35, fract(uv.y / 32.0));
      col *= mix(0.95, 0.35, bars);
    } else if (m == 5 || m == 22) { // metal (tech panels) / team panels: chamfered plates, rivets, vents
      float pid;
      vec4 c = panelCell(uv, pid);
      float d = panelD(c);
      float gap = smoothstep(0.4, 1.3, d);              // 0 in the dark gap between plates
      float bevel = 1.0 - smoothstep(1.3, 3.5, d);      // the sloped rim round each plate
      float rivet = smoothstep(2.3, 1.0, length(vec2(min(c.x, c.z - c.x), min(c.y, c.w - c.y)) - 6.5));
      float vent = panelVent(c, pid);
      float brush = vnoise(vec2(uv.x * 0.8, uv.y * 0.02));
      float mottle = vnoise(uv * 0.05 + pid * 9.0);
      float lit = emboss(c, 3.5) * bevel;
      float foot = 1.0 - smoothstep(0.0, 14.0, c.y);    // grime settles along each plate's foot
      col *= mix(0.4, (0.9 + 0.12 * pid + 0.08 * (mottle - 0.5) - 0.05 * brush) * (1.0 + 0.2 * lit) * (1.0 - 0.08 * foot) * (1.0 - vent * 0.5), gap)
        + rivet * 0.12;
      // team panels: the seams glow, steady, in the panel's own (team) colour
      // (a shader that pulses them does so through its own stage animation)
      if (m == 22) emit = baseCol * (1.0 - gap) * 0.7 * 0.92;
    } else if (m == 6 || m == 13) { // wood planks with grain
      float plank = floor(uv.y / 16.0);
      float grain = vnoise(vec2(uv.x * 0.05, uv.y * 0.9 + plank * 13.0));
      // long dark grain lines and the odd knot, faded out before they alias
      float lines = smoothstep(0.62, 0.8, vnoise(vec2(uv.x * 0.012 + plank * 5.0, uv.y * 1.6))) * smoothstep(1.4, 0.4, px);
      float knot = smoothstep(0.85, 1.0, 1.0 - length((fract(uv / vec2(96.0, 16.0)) - vec2(h21(vec2(plank, 9.0)), 0.5)) * vec2(9.0, 2.2))) * step(0.6, h21(vec2(plank, 4.0)));
      float gap = smoothstep(0.0, 1.2, abs(fract(uv.y / 16.0) - 0.0) * 16.0) * smoothstep(0.0, 1.2, (1.0 - fract(uv.y / 16.0)) * 16.0);
      col *= (0.8 + 0.16 * grain + h21(vec2(plank, 3.0)) * 0.12) * (1.0 - 0.18 * lines) * (1.0 - 0.3 * knot) * mix(0.55, 1.0, gap);
      if (m == 13) col *= mix(0.75, 1.0, grid(uv + 8.0, vec2(64.0), 4.0));
    } else if (m == 7) {          // brick: small Q3 courses, embossed, sunken mortar
      vec4 c = cell; // (brickH, from the relief pass)
      float lit = emboss(c, 1.4) * smoothstep(0.3, 0.8, h);
      col *= mix(0.62, (0.82 + 0.26 * tone) * (1.0 + 0.16 * lit) * (0.95 + 0.08 * vnoise(uv * 0.3)), h);
    } else if (m == 8) {          // tiles: thin grout, per-tile tone, mottled dirt
      vec2 tid = floor(uv / 32.0);
      vec4 c = vec4(uv - tid * 32.0, 32.0, 32.0);
      float g = grid(uv, vec2(32.0), 1.1);
      float dirt = vnoise(uv * 0.02 + 5.0) * 0.6 + vnoise(uv * 0.09) * 0.4;
      col *= mix(0.6, (0.9 + 0.12 * h21(tid)) * (1.0 + 0.1 * emboss(c, 2.0)) * (0.92 + 0.14 * dirt), g);
    } else if (m == 9) {          // stone: irregular cells with dark cracks
      vec3 c = extra; // (cells, from the relief pass)
      float crack = smoothstep(0.02, 0.1, c.y - c.x);
      col *= mix(0.7, 0.9 + c.z * 0.15, crack) * (0.95 + vnoise(uv * 0.1) * 0.08);
    } else if (m == 14) {         // rock: lumps, veins, faint strata, mottled tone
      float warp = vnoise(uv * 0.008 + 1.7);
      float strata = vnoise(vec2(uv.x * 0.003, uv.y * 0.028 + warp * 2.5));
      float mottle = fbm(uv * 0.005 + 9.3);
      // fine grit and small pits, faded out before they alias
      float fine = smoothstep(1.2, 0.3, px);
      float grain = (vnoise(uv * 0.35) * 0.6 + vnoise(uv * 0.09 + 4.0) * 0.4) * fine;
      float pit = smoothstep(0.78, 0.9, vnoise(uv * 0.12 + 21.0)) * fine;
      col *= (0.72 + 0.34 * h) * (0.93 + 0.12 * strata) * (0.93 + 0.12 * mottle) * (0.95 + 0.1 * grain) * (1.0 - 0.12 * pit);
      col *= mix(vec3(0.97, 0.99, 1.03), vec3(1.03, 1.0, 0.95), mottle); // subtle cool/warm drift
    } else if (m == 15) {         // smooth: clean plaster-like stone in 3D world-space
      // noise (continuous across the facets of a curve), faint large variation
      vec3 q = vWPos;
      float fine = smoothstep(1.2, 0.3, px);
      col *= 0.95 + 0.06 * vnoise3(q / 420.0) + 0.03 * vnoise3(q / 90.0 + 7.0) + 0.02 * vnoise3(q / 7.0 + 3.0) * fine;
    } else if (m == 16) {         // blocks: Q3 gothic ashlar, embossed, grimy, streaked, a few cracks
      vec4 c = cell; // (blocksH, from the relief pass)
      float fine = smoothstep(1.2, 0.3, px);
      float lit = emboss(c, 1.0 + 2.5 * gScale) * smoothstep(0.3, 0.8, h);
      // grime runs down from each block's top edge in streaks (walls only)
      // and settles along its foot
      float streak = smoothstep(0.5, 0.85, vnoise(vec2(uv.x * 0.11, uv.y * 0.006 + tone * 7.0)));
      float drip = streak * (1.0 - smoothstep(0.0, c.w * 0.9, c.w - c.y)) * step(0.75, gScale);
      float foot = 1.0 - smoothstep(0.0, 9.0 * gScale, c.y);
      // a hairline crack across some blocks
      float cr = abs(vnoise(uv * 0.045 + tone * 31.0) * 2.0 - 1.0);
      float crack = (1.0 - smoothstep(0.0, 0.035, cr)) * step(0.66, tone) * fine;
      float face = (0.8 + 0.3 * tone) * (0.92 + 0.14 * vnoise(uv * 0.07 + tone * 5.0)) * (0.96 + 0.08 * vnoise(uv * 0.45) * fine);
      col *= mix(0.45, face * (1.0 + 0.22 * lit) * (1.0 - 0.16 * drip - 0.1 * foot - 0.35 * crack), h);
      col = mix(col, col * vec3(1.08, 0.95, 0.85), drip * 0.5); // the streaks carry a little rust
    } else if (m == 17) {         // trim: lit top lip, shaded bottom one, riveted face, butt joints
      float f = fract(uv.y / 32.0) * 32.0;
      float lit = (1.0 - smoothstep(0.0, 3.0, 32.0 - f)) - (1.0 - smoothstep(0.0, 3.0, f));
      float seg = h21(floor(uv / vec2(64.0, 32.0)) + 1.3);
      col *= (0.66 + 0.4 * h) * (1.0 + 0.18 * lit) * (0.95 + 0.08 * seg) * (0.96 + 0.06 * vnoise(vec2(uv.x * 0.4, uv.y * 0.05)));
    } else if (m == 18) {         // support: riveted vertical plates, embossed seams, streaks
      vec4 c = vec4(mod(uv, vec2(32.0, 128.0)), 32.0, 128.0);
      float stone = h21(floor(uv / vec2(32.0, 128.0)) + 2.2);
      float streak = vnoise(vec2(uv.x * 0.15, uv.y * 0.01));
      col *= (0.6 + 0.42 * h) * (1.0 + 0.18 * emboss(c, 2.5)) * (0.93 + 0.1 * stone) * (0.94 + 0.1 * streak);
    } else if (m == 19) {         // brushed / pitted / rusted metal (pitted_rust, pewter, zinc, iron)
      float fine = smoothstep(1.2, 0.3, px);
      float streak = vnoise(vec2(uv.x * 0.02, uv.y * 1.2)) * 0.6 + vnoise(vec2(uv.x * 0.05, uv.y * 3.0)) * 0.4;
      float rusty = clamp((baseCol.r - baseCol.b) * 3.0, 0.0, 1.0); // rust-coloured textures rust more
      float mottle = fbm(uv * 0.025 + 3.7);
      float blot = smoothstep(0.42, 0.72, fbm(uv * 0.012));
      // the pits read from mid range (a dark freckle), the relief dents them up close
      float pit = (1.0 - h) * smoothstep(1.6, 0.5, px);
      // rust runs down the sheet in vertical streaks
      float run = smoothstep(0.55, 0.85, vnoise(vec2(uv.x * 0.09, uv.y * 0.008 + 2.0))) * rusty;
      col *= (0.88 + 0.16 * mix(0.5, streak, fine)) * (0.86 + 0.26 * mottle) * (1.0 - blot * mix(0.16, 0.34, rusty)) * (1.0 - pit * mix(0.15, 0.3, rusty)) * (1.0 - 0.14 * run);
      col = mix(col, col * vec3(1.16, 0.9, 0.7), (blot + run * 0.6) * mix(0.25, 0.7, rusty));
    } else if (m == 20) {         // skin: bulges and darker, redder veins
      vec2 hv = vec2(h, extra.x);
      col *= 0.82 + 0.28 * hv.x;
      col = mix(col, col * vec3(0.7, 0.32, 0.3), hv.y * 0.55);
    } else if (m == 21) {         // diamond (tread) plate: worn bright lugs, mottled steel
      float wear = vnoise(uv * 0.03 + 3.0);
      col *= (0.78 + 0.3 * h * (0.75 + 0.5 * wear)) * (0.95 + 0.06 * vnoise(vec2(uv.x * 0.6, uv.y * 0.03))) * (0.93 + 0.1 * vnoise(uv * 0.011));
    } else if (m == 10) {         // sand: fine grain and soft dunes
      col *= 0.92 + vnoise(uv * 0.35) * 0.06 + fbm(uv * 0.004) * 0.08;
    } else if (m == 11) {         // snow: sparkle
      float sp = step(0.985, h31(floor(vWPos * 0.5)));
      col *= 0.95 + fbm(uv * 0.01) * 0.08;
      emit = vec3(sp * 0.6 * (0.5 + 0.5 * sin(t * 4.0 + vWPos.x)));
    } else if (m == 12) {         // ice: streaks and a cold sheen
      float s = vnoise(vec2(uv.x * 0.02 + uv.y * 0.01, uv.y * 0.3));
      col *= 0.9 + s * 0.2;
      emit = vec3(0.05, 0.1, 0.14) * (0.5 + s);
#endif
    } else {                      // generic: gentle noise so nothing is flat
      col *= 0.94 + vnoise(uv * 0.05) * 0.1;
    }
    if (m >= 4) {
      // solid surfaces: blend back to the plain colour as detail gets sub-pixel
      float lod = max(smoothstep(1.5, 6.0, px), uPicmip / 10.0);
      col = mix(col, baseCol * 0.93, lod);
      col *= relief;
    }
    return col;
  }

  // a world-axis projection for curved surfaces (k: 0 x, 1 y, 2 z), with the
  // same conventions as faceUV: floors in xy, walls along the wall and up
  vec2 axisUV(int k, vec3 N, out vec3 tu, out vec3 tv, out vec3 tn) {
    if (k == 2) { tu = vec3(1.0, 0.0, 0.0); tv = vec3(0.0, 1.0, 0.0); tn = vec3(0.0, 0.0, N.z < 0.0 ? -1.0 : 1.0); return vWPos.xy; }
    tv = vec3(0.0, 0.0, 1.0);
    if (k == 0) { tu = vec3(0.0, 1.0, 0.0); tn = vec3(N.x < 0.0 ? -1.0 : 1.0, 0.0, 0.0); return vWPos.yz; }
    tu = vec3(1.0, 0.0, 0.0); tn = vec3(0.0, N.y < 0.0 ? -1.0 : 1.0, 0.0); return vWPos.xz;
  }

  // returns (colour multiplier, emissive)
  void surfacePattern(inout vec3 col, out vec3 emit) {
    emit = vec3(0.0);
    // the material id; +128 flags a curved patch (server/bsp.js MAT_CURVED)
    float mf = vMat;
    bool curved = mf > 127.5;
    if (curved) mf -= 128.0;
    int m = int(mf + 0.5);
    if (m >= 4 && uPicmip >= 9.99) { col *= 0.93; return; } // r_picmip 10: flat colour, nothing computed
    vec3 baseCol = col;
    // up to two projections of the pattern (A, and B dithered in by blend)
    vec2 uvA, uvB = vec2(0.0), fit = vec2(1.0);
    vec3 tuA, tvA, tnA, tuB = vec3(1.0, 0.0, 0.0), tvB = vec3(0.0, 0.0, 1.0), tnB = vec3(0.0, 1.0, 0.0);
    float pxA, pxB, gA, gB = 1.0, blend = 0.0;
    if (curved) {
      // Curved patches: a facet-by-facet layout would jump at every facet
      // edge, so the pattern is projected in world space along the smoothed
      // normal (continuous across the facets): onto the plane of its
      // strongest axis; in a narrow band where the next axis is close, a
      // dithered share of the pixels (up to half, at the middle) takes that
      // one instead, so the change of projection is no hard seam. Each pixel
      // evaluates the pattern once: the library is inlined once, not twice
      // (FXC under ANGLE compiles the world shader in 2.4 s instead of 3.6)
      vec3 N = vWN;
      float nl = length(N);
      N = nl > 1e-6 ? N / nl : vec3(0.0, 0.0, 1.0);
      vec3 a = abs(N);
      int k1 = a.z >= a.x && a.z >= a.y ? 2 : (a.x >= a.y ? 0 : 1);
      float a1 = k1 == 2 ? a.z : (k1 == 0 ? a.x : a.y);
      int k2 = k1 == 2 ? (a.x >= a.y ? 0 : 1) : (k1 == 0 ? (a.z >= a.y ? 2 : 1) : (a.z >= a.x ? 2 : 0));
      float a2 = k2 == 2 ? a.z : (k2 == 0 ? a.x : a.y);
      blend = 0.5 * smoothstep(0.36, 0.5, a2 / max(a1 + a2, 1e-6));
      uvA = axisUV(k1, N, tuA, tvA, tnA);
      uvB = axisUV(k2, N, tuB, tvB, tnB);
      gA = m == 16 && k1 == 2 ? 0.5 : 1.0;
      gB = m == 16 && k2 == 2 ? 0.5 : 1.0;
    } else {
      // flat face normal from screen derivatives; can be a zero vector on
      // degenerate pixel quads, and normalize(0) is NaN -> black flicker
      vec3 cn = cross(dFdx(vWPos), dFdy(vWPos));
      float cl = length(cn);
      vec3 n = cl > 1e-12 ? cn / cl : vec3(0.0, 0.0, 1.0);
      // anchored at the surface's corner and scaled so whole pattern modules
      // fit across it: grid lines meet the edges instead of breaking there
      uvA = (faceUV(vWPos, n) - vFace.xy) * vFace.zw;
      fit = vFace.zw;
      gA = m == 16 && abs(n.z) >= 0.7 ? 0.5 : 1.0;
      // the face projection's frame (same axes faceUV uses)
      if (abs(n.z) >= 0.7) { tuA = vec3(1.0, 0.0, 0.0); tvA = vec3(0.0, 1.0, 0.0); tnA = vec3(0.0, 0.0, sign(n.z)); }
      else { vec2 t2 = normalize(vec2(-n.y, n.x) + 1e-6); tuA = vec3(t2, 0.0); tvA = vec3(0.0, 0.0, 1.0); tnA = normalize(vec3(n.xy, 0.0) + 1e-6); }
    }
    // (derivatives out here, before any branching on the pattern)
    pxA = length(fwidth(uvA));
    pxB = length(fwidth(uvB));
    if (blend <= 0.01) blend = 0.0;
#ifdef BEAST_LIQUID
    // (lava, slime and water: flat, no relief, never curved)
    gScale = gA;
    col = patternAt(m, baseCol, uvA, pxA, 1.0, 0.0, vec4(0.0), vec3(0.0), 1.0, emit);
#else
    // a curved patch's second projection, on a share (blend) of the pixels
    // (interleaved gradient noise: an even, fine dither)
    if (blend > 0.0 && fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) < blend) {
      uvA = uvB; tuA = tuB; tvA = tvB; tnA = tnB; pxA = pxB; gA = gB;
    }
    gScale = gA;
    float h, tone;
    vec4 cell;
    vec3 extra;
    float relief = reliefMarch(m, uvA, tuA, tvA, tnA, fit, h, tone, cell, extra);
    col = patternAt(m, baseCol, uvA, pxA, h, tone, cell, extra, relief, emit);
#endif
    // grime: a second, larger world-space stage multiplied over the Q3
    // families (Q3's "blendFunc filter" dirt layer), so walls wear unevenly.
    // World space, so it runs on across faces (and curves).
    if ((m >= 14 && m != 15) || m == 5) {
      float g = vnoise3(vWPos / 150.0) * 0.65 + vnoise3(vWPos / 37.0 + 11.0) * 0.35;
      col *= 1.0 - 0.2 * smoothstep(0.5, 0.85, g) * (1.0 - uPicmip / 10.0);
    }
    // never let a NaN/Inf escape: bloom would smear it into black blocks
    if (any(isnan(col)) || any(isinf(col))) col = baseCol;
    if (any(isnan(emit)) || any(isinf(emit))) emit = vec3(0.0);
    col = clamp(col, 0.0, 4.0);
    emit = clamp(emit, 0.0, 4.0);
  }
`;

// A MeshLambertMaterial (flat shaded, vertex colours) with the patterns
// injected. Geometry needs a float attribute `aMat`. `liquid`: the see-through
// version for lava, slime and water (drawn from both sides, so the surface
// shows from underneath too).
// `mover`: for brush models that move by their mesh matrix (render/movers.js):
// the pattern is laid out on the untransformed position so it rides along,
// and there's no relief (it needs the real view ray). A uniform, not its own
// shader: the same program as the world's (a few seconds less to compile).
export function makeWorldMaterial({ liquid = false, mover = false } = {}) {
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  if (liquid) {
    mat.transparent = true;
    mat.depthWrite = false;
    mat.side = THREE.DoubleSide;
    // (one pass, both faces: three draws a transparent double-sided material
    // twice otherwise, back faces then front, with a second program)
    mat.forceSinglePass = true;
    mat.defines = { BEAST_LIQUID: 1 };
  }
  const uMover = { value: mover ? 1 : 0 };
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uMover = uMover;
    shader.uniforms.uTime = shared.uTime;
    shader.uniforms.uRelief = shared.uRelief;
    shader.uniforms.uPicmip = shared.uPicmip;
    shader.uniforms.uFullbright = shared.uFullbright;
    shader.uniforms.uAnimTex = animUniforms.uAnimTex;
    shader.uniforms.uAnimSize = animUniforms.uAnimSize;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aMat;\nattribute vec4 aFace;\nattribute float aAnim;\nattribute vec3 aFull;\nuniform float uFullbright;\nuniform float uMover;\nvarying float vMat;\nvarying vec3 vWPos;\nvarying vec3 vWN;\nvarying vec4 vFace;\nvarying vec3 vSN;\nvarying vec3 vAnimEmit;\nvarying vec4 vAnimPad;\n' + ANIM_GLSL + ANIM_MOVE)
      // animated Q3 stages: the pattern moves with the stage's tcMods and
      // the stage's pulsing colour is added on top (unlit, as Q3 adds it)
      // r_fullbright: the unlit colour (geometry without one reads aFull as -1)
      .replace('#include <color_vertex>', '#include <color_vertex>\nif (uFullbright > 0.5 && aFull.r >= 0.0) vColor.rgb = aFull;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvMat = aMat;\nvWPos = uMover > 0.5 ? transformed : (modelMatrix * vec4(transformed, 1.0)).xyz;\nvAnimEmit = vec3(0.0);\nvAnimPad = vec4(0.0);\nif (aAnim > 0.5) { vAnimEmit = animTexel(aAnim, 0.0).rgb; vec4 r3 = animTexel(aAnim, 3.0); if (r3.w > 0.0) { vec4 r2 = animTexel(aAnim, 2.0); vAnimPad = vec4((vWPos - r2.xyz) / r3.w, r2.w); } else vWPos = animMove(aAnim, vWPos); }\nvFace = aFace.z > 0.0 ? aFace : vec4(0.0, 0.0, 1.0, 1.0);\nvSN = normalMatrix * normal;\nvWN = mat3(modelMatrix) * normal;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\n' + GLSL + '\nvarying vec3 vSN;\nvarying vec3 vAnimEmit;\nvarying vec4 vAnimPad;\n' + PAD_GLSL)
      // the world is flat shaded, except curved patches (flagged +128) and
      // `smooth` surfaces: they take the smoothed vertex normals world.js gives them
      .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nif ((abs(vMat - 15.0) < 0.5 || vMat > 127.5) && dot(vSN, vSN) > 1e-8) normal = normalize(vSN) * faceDirection;')
      .replace('#include <color_fragment>', '#include <color_fragment>\nvec3 procEmit;\nsurfacePattern(diffuseColor.rgb, procEmit);\n#ifdef BEAST_LIQUID\ndiffuseColor.a = vMat < 1.5 ? 0.9 : vMat < 2.5 ? 0.72 : 0.5; // lava, slime, water\n#endif')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += procEmit + (vAnimPad.w != 0.0 ? vAnimEmit * padRing() : vAnimEmit);');
  };
  // geometry without animated stages (built-in maps, liquids, movers) reads
  // aAnim as 0, not whatever another program left in that attribute slot
  mat.defaultAttributeValues = { aAnim: [0], aFull: [-1, -1, -1] };
  mat.customProgramCacheKey = () => (liquid ? 'beast-world-liquid' : 'beast-world-mat');
  return mat;
}
