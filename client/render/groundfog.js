// Interactive ground fog: a 2D fluid simulation on the GPU whose density is
// the height of the fog. Each step advects velocity+density along the pressure-corrected
// velocity, stirs it with fbm noise and keeps injecting density; players
// moving through push the fog aside and clear a hole around their legs,
// explosions blow it away. The divergence of the velocity is then removed
// with Jacobi pressure iterations. The fog is drawn by raymarching the
// density as a height field inside the volume box, lit from above with the
// light marched back through the fog for soft self-shadowing.
import * as THREE from 'three';

const MAX_EMIT = 16;
const PRESSURE_ITER = 14;
const STEP = 1 / 60;

const quadVert = /* glsl */`
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const common = /* glsl */`
  uniform vec2 uRes;
  float noise(vec3 p) {
    vec3 ip = floor(p);
    p -= ip;
    vec3 s = vec3(7.0, 157.0, 113.0);
    vec4 h = vec4(0.0, s.yz, s.y + s.z) + dot(ip, s);
    p = p * p * (3.0 - 2.0 * p);
    h = mix(fract(sin(h) * 43758.5), fract(sin(h + s.x) * 43758.5), p.x);
    h.xy = mix(h.xz, h.yw, p.y);
    return mix(h.x, h.y, p.z);
  }
  vec2 fbm(vec3 p) {
    vec2 acc = vec2(0.0);
    float amp = 0.5;
    for (int i = 0; i < 5; i++) {
      acc += vec2(noise(p), noise(p + vec3(0.0, 0.0, 10.0))) * amp;
      p = p * 2.0 + vec3(100.0);
      amp *= 0.5;
    }
    return acc;
  }
`;

// advection + noise + injection + emitters
const advectFrag = /* glsl */`
  ${common}
  uniform sampler2D uVel;
  uniform sampler2D uPre;
  uniform float uTime;
  uniform float uFeed;
  uniform vec4 uEmit[${MAX_EMIT}];   // cell x, cell y, radius (cells), clear strength
  uniform vec4 uEmitV[${MAX_EMIT}];  // velocity (cells/step) x, y, radial push, 0
  varying vec2 vUv;
  vec3 sampleMinusGradient(vec2 c) {
    vec3 veld = texture2D(uVel, c / uRes).xyz;
    float l = texture2D(uPre, (c + vec2(-1.0, 0.0)) / uRes).x;
    float r = texture2D(uPre, (c + vec2(1.0, 0.0)) / uRes).x;
    float b = texture2D(uPre, (c + vec2(0.0, -1.0)) / uRes).x;
    float t = texture2D(uPre, (c + vec2(0.0, 1.0)) / uRes).x;
    return vec3(veld.xy - vec2(r - l, t - b) * 0.5, veld.z);
  }
  void main() {
    vec2 fc = gl_FragCoord.xy;
    vec2 vel = sampleMinusGradient(fc).xy;
    vec3 veld = sampleMinusGradient(fc - 0.95 * vel);
    float dens = veld.z;
    vel = veld.xy;
    vec2 uv = (2.0 * fc - uRes) / uRes.y;
    // small swirls, and slow large-scale injection of new fog
    vec2 dn = fbm(vec3(uv * 40.0, uTime * 0.5 + 30.0)) - 0.5;
    vel += dn * 0.2;
    dens += length(dn) * 0.01 * uFeed;
    vec2 inj = fbm(vec3(uv * 1.5, uTime * 0.1 + 30.0)) - 0.5;
    vel += inj * 0.1;
    dens += max(length(inj) * 0.04, 0.0) * uFeed;
    for (int i = 0; i < ${MAX_EMIT}; i++) {
      vec4 e = uEmit[i];
      if (e.z <= 0.0) continue;
      vec2 d = fc - e.xy;
      float dist = length(d);
      if (dist < e.z) {
        float k = (e.z - dist) / e.z;
        dens = max(0.0, dens - k * 0.15 * e.w);
        vel += uEmitV[i].xy * 5.0 * k;
        vel += (dist > 0.001 ? d / dist : vec2(0.0)) * uEmitV[i].z * k;
      }
    }
    dens = min(1.0, dens) * 0.99;
    // walls of the volume: no flow through the edges
    vec2 edge = min(fc, uRes - fc);
    vel *= smoothstep(0.0, 3.0, min(edge.x, edge.y));
    vel = clamp(vel, vec2(-8.0), vec2(8.0));
    gl_FragColor = vec4(vel, dens, 1.0);
  }
`;

const divFrag = /* glsl */`
  uniform vec2 uRes;
  uniform sampler2D uVel;
  void main() {
    vec2 c = gl_FragCoord.xy;
    float l = texture2D(uVel, (c + vec2(-1.0, 0.0)) / uRes).x;
    float r = texture2D(uVel, (c + vec2(1.0, 0.0)) / uRes).x;
    float b = texture2D(uVel, (c + vec2(0.0, -1.0)) / uRes).y;
    float t = texture2D(uVel, (c + vec2(0.0, 1.0)) / uRes).y;
    gl_FragColor = vec4((r - l + t - b) * 0.5, 0.0, 0.0, 1.0);
  }
`;

const pressureFrag = /* glsl */`
  uniform vec2 uRes;
  uniform sampler2D uPre;
  uniform sampler2D uDiv;
  void main() {
    vec2 c = gl_FragCoord.xy;
    float l = texture2D(uPre, (c + vec2(-1.0, 0.0)) / uRes).x;
    float r = texture2D(uPre, (c + vec2(1.0, 0.0)) / uRes).x;
    float b = texture2D(uPre, (c + vec2(0.0, -1.0)) / uRes).x;
    float t = texture2D(uPre, (c + vec2(0.0, 1.0)) / uRes).x;
    float d = texture2D(uDiv, c / uRes).x;
    gl_FragColor = vec4((l + r + b + t - d) * 0.25, 0.0, 0.0, 1.0);
  }
`;

// raymarch the density as a height field inside the box
const fogVert = /* glsl */`
  varying vec3 vWorld;
  void main() {
    vec4 w = modelMatrix * vec4(position, 1.0);
    vWorld = w.xyz;
    gl_Position = projectionMatrix * viewMatrix * w;
  }
`;
const fogFrag = /* glsl */`
  uniform sampler2D uField;
  uniform vec3 uMin;
  uniform vec3 uMax;
  uniform vec3 uColor;
  uniform vec3 uLightDir;
  uniform vec3 uLightCol;
  uniform vec3 uAmbient;
  uniform float uDensity;
  uniform float uInside;
  varying vec3 vWorld;
  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
  float fogTop(vec2 xy) {
    vec2 uv = (xy - uMin.xy) / (uMax.xy - uMin.xy);
    if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return uMin.z - 1.0;
    return uMin.z + texture2D(uField, uv).z * (uMax.z - uMin.z);
  }
  void main() {
    vec3 ro = cameraPosition;
    vec3 rd = normalize(vWorld - ro);
    // slab test against the box (robust for axis-parallel rays)
    vec3 inv = 1.0 / (sign(rd) * max(abs(rd), vec3(1e-6)) + vec3(equal(rd, vec3(0.0))) * 1e-6);
    vec3 t0 = (uMin - ro) * inv, t1 = (uMax - ro) * inv;
    vec3 tmin = min(t0, t1), tmax = max(t0, t1);
    float tn = max(max(tmin.x, tmin.y), max(tmin.z, 0.0));
    float tf = min(min(tmax.x, tmax.y), tmax.z);
    if (!(tf > tn)) discard;
    const int STEPS = 40;
    float dt = (tf - tn) / float(STEPS);
    float t = tn + dt * hash12(gl_FragCoord.xy); // jitter against banding
    float T = 1.0;
    vec3 acc = vec3(0.0);
    float H = uMax.z - uMin.z;
    float soft = max(4.0, H * 0.12);
    vec3 shadowStep = uLightDir * (H / 8.0) / max(0.25, uLightDir.z);
    for (int i = 0; i < STEPS; i++) {
      vec3 p = ro + rd * t;
      float top = fogTop(p.xy);
      float inside = clamp((top - p.z) / soft, 0.0, 1.0);
      if (inside > 0.001) {
        // light: how much fog lies between here and the light
        float sh = 0.0;
        vec3 s = p;
        for (int j = 0; j < 6; j++) {
          s += shadowStep;
          if (s.z > uMax.z) break;
          sh += clamp((fogTop(s.xy) - s.z) / soft, 0.0, 1.0);
        }
        float lit = exp(-sh * 0.45);
        float sd = inside * uDensity * dt;
        vec3 col = uColor * (uAmbient + uLightCol * lit);
        acc += T * col * (1.0 - exp(-sd));
        T *= exp(-sd);
        if (T < 0.02) break;
      }
      t += dt;
    }
    if (any(isnan(acc)) || isnan(T)) discard;
    gl_FragColor = vec4(clamp(acc, 0.0, 4.0), clamp(1.0 - T, 0.0, 1.0));
  }
`;

export class GroundFog {
  // v: {min, max, color: [r,g,b] 0..1, dist}, and optionally (ambience.js's
  // thin layers over liquids): feed (new fog injected, 1), init (starting
  // blanket as a fraction of the height, 0.75), steps (raymarch, 40),
  // ambient ([r,g,b] unshadowed light)
  constructor(group, v) {
    this.min = v.min;
    this.max = v.max;
    const sx = v.max[0] - v.min[0], sy = v.max[1] - v.min[1];
    // about 8 units per cell, at most 128 on the long side
    const long = Math.max(sx, sy);
    const n = Math.max(32, Math.min(128, Math.round(long / 8)));
    this.nx = Math.max(16, Math.round(n * sx / long));
    this.ny = Math.max(16, Math.round(n * sy / long));
    this.cell = [sx / this.nx, sy / this.ny];
    const rt = () => new THREE.WebGLRenderTarget(this.nx, this.ny, {
      type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
      wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping,
    });
    this.vel = [rt(), rt()];
    this.pre = [rt(), rt()];
    this.div = rt();
    this.initialized = false;
    this.acc = 0;
    this.time = Math.random() * 100;
    this.emit = [];
    this.init = v.init ?? 0.75;

    const res = new THREE.Vector2(this.nx, this.ny);
    const emit = Array.from({ length: MAX_EMIT }, () => new THREE.Vector4());
    const emitV = Array.from({ length: MAX_EMIT }, () => new THREE.Vector4());
    this.advect = new THREE.ShaderMaterial({
      uniforms: {
        uRes: { value: res }, uVel: { value: null }, uPre: { value: null }, uTime: { value: 0 }, uFeed: { value: v.feed ?? 1 },
        uEmit: { value: emit }, uEmitV: { value: emitV },
      },
      vertexShader: quadVert, fragmentShader: advectFrag, depthTest: false, depthWrite: false,
    });
    this.divMat = new THREE.ShaderMaterial({ uniforms: { uRes: { value: res }, uVel: { value: null } }, vertexShader: quadVert, fragmentShader: divFrag, depthTest: false, depthWrite: false });
    this.preMat = new THREE.ShaderMaterial({ uniforms: { uRes: { value: res }, uPre: { value: null }, uDiv: { value: null } }, vertexShader: quadVert, fragmentShader: pressureFrag, depthTest: false, depthWrite: false });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.advect);
    this.quad.frustumCulled = false;
    this.simScene = new THREE.Scene();
    this.simScene.add(this.quad);
    this.simCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    const color = new THREE.Color(v.color[0], v.color[1], v.color[2]);
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        uField: { value: this.vel[0].texture },
        uMin: { value: new THREE.Vector3(...v.min) }, uMax: { value: new THREE.Vector3(...v.max) },
        uColor: { value: color },
        uLightDir: { value: new THREE.Vector3(0.3, 0.2, 1).normalize() },
        uLightCol: { value: new THREE.Color(0.95, 0.9, 0.82) },
        uAmbient: { value: v.ambient ? new THREE.Color(...v.ambient) : new THREE.Color(0.28, 0.3, 0.36) },
        uDensity: { value: 4.0 / Math.max(24, v.dist || 120) },
        uInside: { value: 0 },
      },
      vertexShader: fogVert, fragmentShader: v.steps ? fogFrag.replace('STEPS = 40', `STEPS = ${v.steps}`) : fogFrag,
      transparent: true, depthWrite: false,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    });
    const size = [sx, sy, v.max[2] - v.min[2]];
    this.box = new THREE.Mesh(new THREE.BoxGeometry(size[0], size[1], size[2]), this.mat);
    this.box.position.set((v.min[0] + v.max[0]) / 2, (v.min[1] + v.max[1]) / 2, (v.min[2] + v.max[2]) / 2);
    this.box.renderOrder = 5;
    group.add(this.box);
  }

  // things moving through the fog this frame: [{o, v}] in world units
  setEmitters(list) { this.emit = list; }

  blast(pos, radius) {
    this.blasts = this.blasts || [];
    this.blasts.push({ o: pos, r: radius, t: 0.25 });
  }

  pass(renderer, mat, target) {
    this.quad.material = mat;
    renderer.setRenderTarget(target);
    renderer.render(this.simScene, this.simCam);
  }

  step(renderer) {
    const u = this.advect.uniforms;
    // emitters in cell coordinates
    const e = u.uEmit.value, ev = u.uEmitV.value;
    let k = 0;
    const toCell = (o) => [(o[0] - this.min[0]) / this.cell[0], (o[1] - this.min[1]) / this.cell[1]];
    const nearZ = (o) => o[2] > this.min[2] - 40 && o[2] < this.max[2] + 60;
    for (const m of this.emit) {
      if (k >= MAX_EMIT) break;
      if (!nearZ(m.o)) continue;
      const c = toCell(m.o);
      if (c[0] < -4 || c[1] < -4 || c[0] > this.nx + 4 || c[1] > this.ny + 4) continue;
      e[k].set(c[0], c[1], 22 / this.cell[0], 1);
      ev[k].set(m.v[0] * STEP / this.cell[0] * 0.35, m.v[1] * STEP / this.cell[1] * 0.35, 0, 0);
      k++;
    }
    for (const b of this.blasts || []) {
      if (k >= MAX_EMIT) break;
      if (!nearZ(b.o)) continue;
      const c = toCell(b.o);
      e[k].set(c[0], c[1], b.r / this.cell[0], 3);
      ev[k].set(0, 0, 1.5, 0);
      k++;
    }
    for (; k < MAX_EMIT; k++) e[k].set(0, 0, 0, 0);

    u.uVel.value = this.vel[0].texture;
    u.uPre.value = this.pre[0].texture;
    u.uTime.value = this.time;
    this.pass(renderer, this.advect, this.vel[1]);
    this.vel.reverse();
    this.divMat.uniforms.uVel.value = this.vel[0].texture;
    this.pass(renderer, this.divMat, this.div);
    this.preMat.uniforms.uDiv.value = this.div.texture;
    for (let i = 0; i < PRESSURE_ITER; i++) {
      this.preMat.uniforms.uPre.value = this.pre[0].texture;
      this.pass(renderer, this.preMat, this.pre[1]);
      this.pre.reverse();
    }
  }

  update(renderer, dt, camPos, visible = true) {
    // don't simulate (or draw) fog nobody can see: too far, or out of the PVS
    const far = camPos && (Math.max(this.min[0] - camPos.x, 0, camPos.x - this.max[0]) +
      Math.max(this.min[1] - camPos.y, 0, camPos.y - this.max[1]) > 3000);
    this.box.visible = visible;
    if (renderer && !far && visible) {
      const prevTarget = renderer.getRenderTarget();
      const prevClear = renderer.getClearColor(new THREE.Color());
      const prevAlpha = renderer.getClearAlpha();
      if (!this.initialized) {
        // start with a settled blanket of fog rather than nothing
        renderer.setClearColor(new THREE.Color(0, 0, this.init), 1);
        for (const t of this.vel) { renderer.setRenderTarget(t); renderer.clear(true, false, false); }
        renderer.setClearColor(new THREE.Color(0, 0, 0), 1);
        for (const t of this.pre) { renderer.setRenderTarget(t); renderer.clear(true, false, false); }
        this.initialized = true;
      }
      this.acc = Math.min(this.acc + dt, STEP * 2);
      while (this.acc >= STEP) {
        this.acc -= STEP;
        this.time += STEP;
        this.step(renderer);
        if (this.blasts) {
          for (const b of this.blasts) b.t -= STEP;
          this.blasts = this.blasts.filter((b) => b.t > 0);
        }
      }
      renderer.setRenderTarget(prevTarget);
      renderer.setClearColor(prevClear, prevAlpha);
    }
    this.mat.uniforms.uField.value = this.vel[0].texture;
    const inside = camPos && camPos.x > this.min[0] && camPos.x < this.max[0] && camPos.y > this.min[1] && camPos.y < this.max[1] &&
      camPos.z > this.min[2] && camPos.z < this.max[2];
    // outside: march from the front faces; inside: from the camera, using back faces
    const side = inside ? THREE.BackSide : THREE.FrontSide;
    if (this.mat.side !== side) { this.mat.side = side; this.mat.depthTest = !inside; this.mat.needsUpdate = true; }
  }

  dispose() {
    for (const t of [...this.vel, ...this.pre, this.div]) t.dispose();
    this.box.geometry.dispose();
  }
}
