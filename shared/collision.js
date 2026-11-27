// Brush collision, ported from Quake 3's cm_trace.c (CM_TraceThroughBrush).
// World geometry is a list of convex brushes, each a set of planes. A swept
// axis-aligned box is traced against them exactly like Q3 does.
//
// Ported from the Quake III Arena source code, Copyright (C) 1999-2005 Id
// Software, Inc., and changed for Beastwars. GPL-2.0-or-later: see LICENSE
// and NOTICE.md.

const SURFACE_CLIP_EPSILON = 0.125;

const CONTENTS_SOLID = 1;
const CONTENTS_PLAYERCLIP = 0x10000;
const CONTENTS_BODY = 0x2000000;
export const MASK_PLAYERSOLID = CONTENTS_SOLID | CONTENTS_PLAYERCLIP | CONTENTS_BODY;
export const MASK_SHOT = CONTENTS_SOLID | CONTENTS_BODY;

function makePlane(nx, ny, nz, dist) {
  return { normal: [nx, ny, nz], dist };
}

// Axis-aligned box brush.
export function boxBrush(min, max, extra = {}) {
  return {
    min: [...min], max: [...max],
    planes: [
      makePlane(1, 0, 0, max[0]), makePlane(-1, 0, 0, -min[0]),
      makePlane(0, 1, 0, max[1]), makePlane(0, -1, 0, -min[1]),
      makePlane(0, 0, 1, max[2]), makePlane(0, 0, -1, -min[2]),
    ],
    contents: CONTENTS_SOLID,
    ...extra,
  };
}

// Wedge brush filling a box, whose top is a slope rising towards `dir`
// ('+x', '-x', '+y', '-y'). All six axial planes are kept as bevels so
// box traces behave like Q3's bevelled brushes.
export function rampBrush(min, max, dir, extra = {}) {
  const b = boxBrush(min, max, extra);
  const h = max[2] - min[2];
  let n, p; // slope normal, a point on the slope (the low edge)
  switch (dir) {
    case '+x': { const l = max[0] - min[0]; n = [-h, 0, l]; p = [min[0], 0, min[2]]; break; }
    case '-x': { const l = max[0] - min[0]; n = [h, 0, l]; p = [max[0], 0, min[2]]; break; }
    case '+y': { const l = max[1] - min[1]; n = [0, -h, l]; p = [0, min[1], min[2]]; break; }
    case '-y': { const l = max[1] - min[1]; n = [0, h, l]; p = [0, max[1], min[2]]; break; }
    default: throw new Error('bad ramp dir ' + dir);
  }
  const len = Math.hypot(n[0], n[1], n[2]);
  n = n.map((v) => v / len);
  b.planes.push(makePlane(n[0], n[1], n[2], n[0] * p[0] + n[1] * p[1] + n[2] * p[2]));
  b.ramp = dir;
  return b;
}

function newTrace() {
  return {
    fraction: 1,
    endpos: [0, 0, 0],
    normal: [0, 0, 0],
    startsolid: false,
    allsolid: false,
    contents: 0,
    entityNum: -1, // -1 = world when hit, else client id
    brush: null,
  };
}

// Trace a single brush. `mins`/`maxs` are relative box extents.
function traceBrush(tw, brush) {
  const { start, end, mins, maxs, trace } = tw;
  let enterFrac = -1;
  let leaveFrac = 1;
  let clipPlane = null;
  let getout = false;
  let startout = false;

  const planes = brush.planes;
  for (let i = 0; i < planes.length; i++) {
    const pl = planes[i];
    const n = pl.normal;
    // expand the plane by the box corner that faces into it
    const ox = n[0] < 0 ? maxs[0] : mins[0];
    const oy = n[1] < 0 ? maxs[1] : mins[1];
    const oz = n[2] < 0 ? maxs[2] : mins[2];
    const dist = pl.dist - (ox * n[0] + oy * n[1] + oz * n[2]);

    const d1 = start[0] * n[0] + start[1] * n[1] + start[2] * n[2] - dist;
    const d2 = end[0] * n[0] + end[1] * n[1] + end[2] * n[2] - dist;

    if (d2 > 0) getout = true; // endpoint is not in solid
    if (d1 > 0) startout = true;

    // completely in front of face, no intersection with the entire brush
    if (d1 > 0 && (d2 >= SURFACE_CLIP_EPSILON || d2 >= d1)) return;
    // doesn't cross the plane, the plane isn't relevant
    if (d1 <= 0 && d2 <= 0) continue;

    if (d1 > d2) { // enter
      let f = (d1 - SURFACE_CLIP_EPSILON) / (d1 - d2);
      if (f < 0) f = 0;
      if (f > enterFrac) { enterFrac = f; clipPlane = pl; }
    } else { // leave
      let f = (d1 + SURFACE_CLIP_EPSILON) / (d1 - d2);
      if (f > 1) f = 1;
      if (f < leaveFrac) leaveFrac = f;
    }
  }

  if (!startout) { // original point was inside brush
    trace.startsolid = true;
    if (!getout) {
      trace.allsolid = true;
      trace.fraction = 0;
      trace.contents = brush.contents;
      trace.brush = brush;
    }
    return;
  }

  if (enterFrac < leaveFrac) {
    if (enterFrac > -1 && enterFrac < trace.fraction) {
      if (enterFrac < 0) enterFrac = 0;
      trace.fraction = enterFrac;
      trace.normal[0] = clipPlane.normal[0];
      trace.normal[1] = clipPlane.normal[1];
      trace.normal[2] = clipPlane.normal[2];
      trace.contents = brush.contents;
      trace.brush = brush;
      trace.entityNum = -1;
    }
  }
}

// a trace's working state (one shape for every trace, so traceBrush stays
// monomorphic): the sweep, the result, and the swept bounds for broadphase
function newWork(start, end, mins, maxs, trace) {
  return { start, end, mins, maxs, trace, bx0: 0, by0: 0, bz0: 0, bx1: 0, by1: 0, bz1: 0, long: false };
}

// Traces longer than this (a line of sight, a shot) cull the world's BVH by
// the segment itself, not only by its bounds: a long diagonal's bounds
// overlap much of a big map that the line passes nowhere near.
const LONG_TRACE = 128;

// Does the sweep pass within the same 1 unit the bounds test allows of the
// box min..max? (the segment against the box grown by the trace's extents:
// what it can't reach, no brush inside it can touch - Q3 brushes carry
// their axial bevels, so a brush never reaches past its bounds)
// (min at mn[mo..mo+2], max at mx[xo..xo+2]: a brush's arrays or the packed BVH's)
function sweepHits(tw, mn, mo, mx, xo) {
  const s = tw.start, e = tw.end, mins = tw.mins, maxs = tw.maxs;
  let t0 = 0, t1 = 1;
  for (let k = 0; k < 3; k++) {
    const lo = mn[mo + k] - maxs[k] - 1, hi = mx[xo + k] - mins[k] + 1;
    const a = s[k], d = e[k] - a;
    if (d === 0) { if (a < lo || a > hi) return false; continue; }
    let ta = (lo - a) / d, tb = (hi - a) / d;
    if (ta > tb) { const x = ta; ta = tb; tb = x; }
    if (ta > t0) t0 = ta;
    if (tb < t1) t1 = tb;
    if (t0 > t1) return false;
  }
  return true;
}

// the brushes of one leaf (or one mover) that overlap the swept bounds
function traceList(tw, brushes, mask, x0, y0, z0, x1, y1, z1) {
  const trace = tw.trace;
  for (const b of brushes) {
    if (!(b.contents & mask)) continue;
    if (b.min[0] > x1 || b.max[0] < x0 || b.min[1] > y1 || b.max[1] < y0 || b.min[2] > z1 || b.max[2] < z0) continue;
    if (tw.long && !sweepHits(tw, b.min, 0, b.max, 0)) continue;
    traceBrush(tw, b);
    if (trace.allsolid) break;
  }
}

// bodies (players, corpses): box brushes refreshed to where they are now;
// whichever body cut the trace shortest is the one hit
function traceBodies(tw, bodies, passId) {
  const trace = tw.trace;
  for (const body of bodies) {
    if (body.id === passId) continue;
    const bb = body.brush || (body.brush = boxBrush(body.min, body.max, { contents: CONTENTS_BODY }));
    // refresh brush planes in case body moved
    updateBoxBrush(bb, body.min, body.max);
    const before = trace.fraction;
    const beforeSolid = trace.allsolid;
    traceBrush(tw, bb);
    if (trace.fraction < before || (trace.allsolid && !beforeSolid)) {
      trace.entityNum = body.id;
    }
    if (trace.allsolid) break;
  }
}

function setEndpos(trace, start, end) {
  if (trace.fraction === 1) {
    trace.endpos[0] = end[0]; trace.endpos[1] = end[1]; trace.endpos[2] = end[2];
  } else {
    trace.endpos[0] = start[0] + trace.fraction * (end[0] - start[0]);
    trace.endpos[1] = start[1] + trace.fraction * (end[1] - start[1]);
    trace.endpos[2] = start[2] + trace.fraction * (end[2] - start[2]);
  }
}

const ZERO = [0, 0, 0];

// Static bounding-volume hierarchy over brush bounds, so traces only test
// brushes near the swept box (maps can have tens of thousands of brushes).
function buildBVH(items) {
  const nodes = [];
  function build(list) {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const b of list) {
      for (let k = 0; k < 3; k++) {
        if (b.min[k] < min[k]) min[k] = b.min[k];
        if (b.max[k] > max[k]) max[k] = b.max[k];
      }
    }
    const node = { min, max, items: null, a: null, b: null };
    nodes.push(node);
    if (list.length <= 4) { node.items = list; return node; }
    // split along the longest axis at the median centre
    const ext = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
    const axis = ext[0] > ext[1] ? (ext[0] > ext[2] ? 0 : 2) : (ext[1] > ext[2] ? 1 : 2);
    list.sort((p, q) => (p.min[axis] + p.max[axis]) - (q.min[axis] + q.max[axis]));
    const mid = list.length >> 1;
    node.a = build(list.slice(0, mid));
    node.b = build(list.slice(mid));
    return node;
  }
  return items.length ? build(items) : null;
}

export class CollisionWorld {
  constructor(brushes) {
    this.brushes = brushes.filter((b) => !b.nonSolid);
    this.root = buildBVH([...this.brushes]);
    // the tree packed for the traces' walk: a node's bounds as 6 numbers
    // (min, max), its children's indices, a leaf's brushes; nodes in the
    // order the walk meets them
    const nodes = [];
    let depth = 0;
    (function walk(n, d) {
      if (d > depth) depth = d;
      n.ix = nodes.length;
      nodes.push(n);
      if (!n.items) { walk(n.a, d + 1); walk(n.b, d + 1); }
    })(this.root || { items: [], min: [0, 0, 0], max: [0, 0, 0] }, 0);
    this.nBox = new Float64Array(nodes.length * 6);
    this.nA = new Int32Array(nodes.length);
    this.nB = new Int32Array(nodes.length);
    this.nLeaf = nodes.map((n) => n.items);
    nodes.forEach((n, i) => {
      this.nBox.set(n.min, i * 6); this.nBox.set(n.max, i * 6 + 3);
      if (!n.items) { this.nA[i] = n.a.ix; this.nB[i] = n.b.ix; }
    });
    this.stack = new Int32Array(depth + 2); // (a walk holds at most one pending node per level)
  }

  // Trace a box from start to end against world brushes (and optionally a
  // list of extra boxes: {id, min, max} in absolute coords, for bodies).
  // `mask` selects brush contents: players collide with player clips,
  // shots and missiles don't.
  trace(start, end, mins = ZERO, maxs = ZERO, bodies = null, passId = -1, mask = MASK_PLAYERSOLID) {
    const trace = newTrace();
    const tw = newWork(start, end, mins, maxs, trace);

    // swept bounds for broadphase
    tw.bx0 = Math.min(start[0], end[0]) + mins[0] - 1;
    tw.by0 = Math.min(start[1], end[1]) + mins[1] - 1;
    tw.bz0 = Math.min(start[2], end[2]) + mins[2] - 1;
    tw.bx1 = Math.max(start[0], end[0]) + maxs[0] + 1;
    tw.by1 = Math.max(start[1], end[1]) + maxs[1] + 1;
    tw.bz1 = Math.max(start[2], end[2]) + maxs[2] + 1;
    tw.long = Math.abs(end[0] - start[0]) + Math.abs(end[1] - start[1]) + Math.abs(end[2] - start[2]) > LONG_TRACE;

    this.traceTree(tw, mask);
    if (this.movers && !trace.allsolid) this.traceMovers(tw, mask);
    if (bodies && !trace.allsolid && (mask & CONTENTS_BODY)) traceBodies(tw, bodies, passId);
    setEndpos(trace, start, end);
    return trace;
  }

  // the static brushes, through the BVH
  traceTree(tw, mask) {
    const trace = tw.trace;
    const bx0 = tw.bx0, by0 = tw.by0, bz0 = tw.bz0, bx1 = tw.bx1, by1 = tw.by1, bz1 = tw.bz1;
    const box = this.nBox, kidA = this.nA, kidB = this.nB, leaf = this.nLeaf, stack = this.stack, long = tw.long;
    let sp = 0;
    stack[sp++] = 0;
    while (sp && !trace.allsolid) {
      const i = stack[--sp], o = i * 6;
      if (box[o] > bx1 || box[o + 3] < bx0 || box[o + 1] > by1 || box[o + 4] < by0 ||
          box[o + 2] > bz1 || box[o + 5] < bz0) continue;
      if (long && !sweepHits(tw, box, o, box, o + 3)) continue;
      const items = leaf[i];
      if (items) traceList(tw, items, mask, bx0, by0, bz0, bx1, by1, bz1);
      else { stack[sp++] = kidA[i]; stack[sp++] = kidB[i]; } // (b first, then a)
    }
  }

  // gameplay movers (shared/movers.js): each one's brushes are stored in
  // its spawn pose, so trace them with the sweep moved into that space
  traceMovers(tw, mask) {
    const { start, end, trace } = tw;
    const movers = this.movers;
    const ms = this.mstart || (this.mstart = [0, 0, 0]), me = this.mend || (this.mend = [0, 0, 0]);
    for (let k = 0; k < movers.length && !trace.allsolid; k++) {
      const m = movers[k];
      if (!m.solid) continue;
      const ox = m.off[0], oy = m.off[1], oz = m.off[2];
      const x0 = tw.bx0 - ox, x1 = tw.bx1 - ox, y0 = tw.by0 - oy, y1 = tw.by1 - oy, z0 = tw.bz0 - oz, z1 = tw.bz1 - oz;
      if (m.min[0] > x1 || m.max[0] < x0 || m.min[1] > y1 || m.max[1] < y0 || m.min[2] > z1 || m.max[2] < z0) continue;
      ms[0] = start[0] - ox; ms[1] = start[1] - oy; ms[2] = start[2] - oz;
      me[0] = end[0] - ox; me[1] = end[1] - oy; me[2] = end[2] - oz;
      tw.start = ms; tw.end = me;
      traceList(tw, m.brushes, mask, x0, y0, z0, x1, y1, z1);
      tw.start = start; tw.end = end;
    }
  }

  // CM_PointContents: every content flag (solid, water, lava, slime...)
  // of the brushes the point is inside
  pointContents(p) {
    let contents = 0;
    const box = this.nBox, kidA = this.nA, kidB = this.nB, leaf = this.nLeaf, stack = this.stack;
    const px = p[0], py = p[1], pz = p[2];
    let sp = 0;
    stack[sp++] = 0;
    while (sp) {
      const i = stack[--sp], o = i * 6;
      if (px < box[o] || px > box[o + 3] || py < box[o + 1] || py > box[o + 4] || pz < box[o + 2] || pz > box[o + 5]) continue;
      const items = leaf[i];
      if (!items) { stack[sp++] = kidA[i]; stack[sp++] = kidB[i]; continue; }
      for (const b of items) {
        if (p[0] < b.min[0] || p[0] > b.max[0] || p[1] < b.min[1] || p[1] > b.max[1] || p[2] < b.min[2] || p[2] > b.max[2]) continue;
        let inside = true;
        for (const pl of b.planes) {
          if (pl.normal[0] * p[0] + pl.normal[1] * p[1] + pl.normal[2] * p[2] - pl.dist > 0) { inside = false; break; }
        }
        if (inside) contents |= b.contents;
      }
    }
    // gameplay movers at their offsets
    for (const m of this.movers || []) {
      if (!m.solid) continue;
      const x = p[0] - m.off[0], y = p[1] - m.off[1], z = p[2] - m.off[2];
      if (x < m.min[0] || x > m.max[0] || y < m.min[1] || y > m.max[1] || z < m.min[2] || z > m.max[2]) continue;
      for (const b of m.brushes) {
        let inside = true;
        for (const pl of b.planes) {
          if (pl.normal[0] * x + pl.normal[1] * y + pl.normal[2] * z - pl.dist > 0) { inside = false; break; }
        }
        if (inside) contents |= b.contents;
      }
    }
    return contents;
  }

  // trace a box against just these brushes (no BVH, no movers)
  traceBrushes(brushes, start, end, mins = ZERO, maxs = ZERO, mask = MASK_PLAYERSOLID) {
    const trace = newTrace();
    const tw = newWork(start, end, mins, maxs, trace);
    for (const b of brushes) {
      if (!(b.contents & mask)) continue;
      traceBrush(tw, b);
      if (trace.allsolid) break;
    }
    return trace;
  }
}

function updateBoxBrush(b, min, max) {
  b.min[0] = min[0]; b.min[1] = min[1]; b.min[2] = min[2];
  b.max[0] = max[0]; b.max[1] = max[1]; b.max[2] = max[2];
  b.planes[0].dist = max[0]; b.planes[1].dist = -min[0];
  b.planes[2].dist = max[1]; b.planes[3].dist = -min[1];
  b.planes[4].dist = max[2]; b.planes[5].dist = -min[2];
}
