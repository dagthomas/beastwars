// Navigation graph for bots: a stand-in for Quake 3's AAS. Q3 bots route
// over areas and "reachabilities" compiled offline into .aas files; our
// maps have none, so an equivalent graph is built at runtime by flood-
// filling walkable floor from the spawns and items with player-sized box
// traces. Links mirror Q3's travel types: walk, step/jump up (TRAVEL_JUMP),
// walk off ledge (TRAVEL_WALKOFFLEDGE), jump pads (TRAVEL_JUMPPAD) and
// teleporters (TRAVEL_TELEPORT). Travel times are in seconds, used both for
// routing (A*) and for goal choice, like AAS_AreaTravelTimeToGoalArea.
//
// Building is incremental (step(budgetMs)) so a big map never stalls the
// server tick; bots fall back to direct steering until it's done.

import { boxesOverlap } from './game.js';
import { moverDefs } from './movers.js';

const CELL = 48;          // grid spacing between nodes
const STEP = 18;          // STEPSIZE
const JUMP_UP = 64;       // highest ledge a jump reaches at 125 fps (apex plus pmove's in-air step up)
const MAX_DROP = 320;     // highest ledge a bot will walk off
const MAX_NODES = 24000;
const RUN = 320;          // walking speed for travel times
const MINS = [-15, -15, -24];
const MAXS = [15, 15, 32];
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

const LINK_WALK = 0;
export const LINK_JUMP = 1;
const LINK_DROP = 2;
const LINK_PAD = 3;
const LINK_TELE = 4;
export const LINK_PLAT = 5; // ride a func_plat up (TRAVEL_ELEVATOR); the far node's platFrom is the plat

const cache = new WeakMap(); // map object -> NavGraph

export function getNav(map, world) {
  let nav = cache.get(map);
  if (!nav) { nav = new NavGraph(map, world); cache.set(map, nav); }
  return nav;
}

class MinHeap {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.k.length; }
  push(key, val) {
    const k = this.k, v = this.v;
    let i = k.length;
    k.push(key); v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p]; v[i] = v[p]; i = p;
    }
    k[i] = key; v[i] = val;
  }
  pop() {
    const k = this.k, v = this.v;
    const top = v[0];
    const lk = k.pop(), lv = v.pop();
    if (k.length) {
      let i = 0;
      const n = k.length;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && k[c + 1] < k[c]) c++;
        if (k[c] >= lk) break;
        k[i] = k[c]; v[i] = v[c]; i = c;
      }
      k[i] = lk; v[i] = lv;
    }
    return top;
  }
}

class NavGraph {
  constructor(map, world) {
    this.map = map;
    this.world = world;
    this.nodes = [];          // {id, o: [x,y,z] player origin standing there, links: []}
    this.cells = new Map();   // "ix,iy" -> [node ids]
    this.queue = [];          // nodes still to expand
    this.ready = false;
    this.seeded = false;
  }

  // ---------------------------------------------------------------- build
  key(ix, iy) { return `${ix},${iy}`; }

  // put a player on the floor below p: returns the standing origin or null
  dropToFloor(p, maxDrop = MAX_DROP) {
    const w = this.world;
    const start = [p[0], p[1], p[2]];
    if (w.trace(start, start, MINS, MAXS).startsolid) return null;
    const tr = w.trace(start, [p[0], p[1], p[2] - maxDrop], MINS, MAXS);
    if (tr.fraction === 1 || tr.startsolid || tr.normal[2] < 0.7) return null;
    return [tr.endpos[0], tr.endpos[1], tr.endpos[2]];
  }

  inHurt(o) {
    const hurts = this.map.hurts;
    if (!hurts || !hurts.length) return false;
    const mn = [o[0] + MINS[0], o[1] + MINS[1], o[2] + MINS[2]], mx = [o[0] + MAXS[0], o[1] + MAXS[1], o[2] + MAXS[2]];
    return hurts.some((h) => boxesOverlap(mn, mx, h.min, h.max));
  }

  // find or create the node for a standing origin
  nodeAt(o, create = true) {
    const ix = Math.round(o[0] / CELL), iy = Math.round(o[1] / CELL);
    const k = this.key(ix, iy);
    let list = this.cells.get(k);
    if (list) for (const id of list) if (Math.abs(this.nodes[id].o[2] - o[2]) < 24) return this.nodes[id];
    if (!create || this.nodes.length >= MAX_NODES) return null;
    // nodes sit on their grid point when that is standable, else where found
    const snapped = [ix * CELL, iy * CELL, o[2] + STEP];
    const f = this.dropToFloor(snapped, STEP * 2 + 8);
    const pos = f && Math.abs(f[2] - o[2]) < 24 && this.world.trace(o, f, MINS, MAXS).fraction === 1 ? f : [o[0], o[1], o[2]];
    const node = { id: this.nodes.length, o: pos, ix, iy, links: [] };
    this.nodes.push(node);
    if (!list) { list = []; this.cells.set(k, list); }
    list.push(node.id);
    this.queue.push(node.id);
    return node;
  }

  link(a, b, type, cost) {
    if (!a || !b || a === b) return;
    const ex = a.links.find((l) => l.to === b.id);
    if (ex) { if (cost < ex.cost) { ex.cost = cost; ex.type = type; } return; }
    a.links.push({ to: b.id, type, cost });
  }

  seed() {
    this.seeded = true;
    const pts = [...this.map.spawns.map((s) => s.origin), ...(this.map.items || []).map((i) => i.origin)];
    for (const p of pts) {
      const f = this.dropToFloor([p[0], p[1], p[2] + 8], 128);
      if (f) this.nodeAt(f);
    }
  }

  // try the 8 neighbours of a node
  expand(n) {
    const w = this.world, o = n.o;
    for (const [dx, dy] of DIRS) {
      const tx = (n.ix + dx) * CELL, ty = (n.iy + dy) * CELL;
      const hd = Math.hypot(tx - o[0], ty - o[1]);
      // walk / step up: move across at step height
      let type = LINK_WALK;
      let up = [o[0], o[1], o[2] + STEP];
      let tr = w.trace(up, [tx, ty, up[2]], MINS, MAXS);
      if (tr.fraction < 1 || tr.startsolid) {
        // jump up onto a ledge
        up = [o[0], o[1], o[2] + JUMP_UP + 1];
        if (w.trace(o, up, MINS, MAXS).fraction < 1) continue;
        tr = w.trace(up, [tx, ty, up[2]], MINS, MAXS);
        if (tr.fraction < 1 || tr.startsolid) continue;
        type = LINK_JUMP;
      }
      const f = this.dropToFloor([tx, ty, up[2]], up[2] - o[2] + MAX_DROP);
      if (!f || this.inHurt(f)) continue;
      const dz = f[2] - o[2];
      if (dz > JUMP_UP) continue;
      if (dz > STEP) type = LINK_JUMP;
      const m = this.nodeAt(f);
      if (!m) continue;
      // links only go outward; the neighbour's own expansion finds the way back
      if (dz < -STEP) this.link(n, m, LINK_DROP, hd / RUN + Math.sqrt(2 * -dz / 800) * 0.5);
      else this.link(n, m, type, hd / RUN + (type === LINK_JUMP ? 0.3 : 0));
    }
    this.specialLinks(n);
  }

  // jump pads and teleporters under this node
  specialLinks(n) {
    const o = n.o;
    const mn = [o[0] + MINS[0], o[1] + MINS[1], o[2] + MINS[2]], mx = [o[0] + MAXS[0], o[1] + MAXS[1], o[2] + MAXS[2]];
    for (const pad of this.map.jumppads || []) {
      if (!boxesOverlap(mn, mx, pad.min, pad.max)) continue;
      if (!pad.navLanding) pad.navLanding = this.padLanding(pad) || 'none';
      if (pad.navLanding === 'none') continue;
      const m = this.nodeAt(pad.navLanding.o);
      if (m) this.link(n, m, LINK_PAD, pad.navLanding.t);
    }
    for (const tp of this.map.teleports || []) {
      if (!boxesOverlap(mn, mx, tp.min, tp.max)) continue;
      const f = this.dropToFloor([tp.dest[0], tp.dest[1], tp.dest[2] + 8], 256);
      const m = f && this.nodeAt(f);
      if (m) this.link(n, m, LINK_TELE, 0.1);
    }
    // plats (the graph is built with them down): standing on one, ride it
    // up and step off at the top
    for (const d of this.world.ridesPlats ? moverDefs(this.map) : []) {
      if (d.kind !== 'plat' || d.keys.targetname) continue;
      const p1 = d.pos1;
      if (o[0] < d.min[0] + p1[0] || o[0] > d.max[0] + p1[0] || o[1] < d.min[1] + p1[1] || o[1] > d.max[1] + p1[1]) continue;
      if (Math.abs(o[2] + MINS[2] - (d.max[2] + p1[2])) > 2) continue;
      if (!d.navExits) d.navExits = this.platExits(d);
      for (const e of d.navExits) {
        const m = this.nodeAt(e);
        if (!m) continue;
        m.platFrom = d.i;
        // the ride (it starts 50 ms after it's touched), then the step off
        this.link(n, m, LINK_PLAT, (d.dur + 50) / 1000 + 0.5 + Math.hypot(e[0] - o[0], e[1] - o[1]) / RUN);
      }
    }
  }

  // standing spots just off a plat's edges when it is up
  platExits(d) {
    const top = d.max[2] + d.pos2[2];
    const c = [(d.min[0] + d.max[0]) / 2 + d.pos2[0], (d.min[1] + d.max[1]) / 2 + d.pos2[1]];
    const out = [];
    for (const [dx, dy] of DIRS) {
      // out past the edge in this direction, the first spot to stand on
      for (let gap = 20; gap <= 96; gap += 16) {
        const x = c[0] + dx * ((d.max[0] - d.min[0]) / 2 + gap), y = c[1] + dy * ((d.max[1] - d.min[1]) / 2 + gap);
        const f = this.dropToFloor([x, y, top + 24 + STEP], STEP * 2 + 8);
        if (!f || Math.abs(f[2] - (top + 24)) > STEP || this.inHurt(f)) continue;
        // reachable from the plat's top without a wall in between
        if (this.world.trace([c[0], c[1], top + 24 + STEP], [f[0], f[1], top + 24 + STEP], MINS, MAXS).fraction < 1) break;
        out.push(f);
        break;
      }
    }
    return out;
  }

  // fly the jump pad arc (AAS_ClientMovementHitBBox-ish) to find the landing
  padLanding(pad) {
    const w = this.world;
    const c = [(pad.min[0] + pad.max[0]) / 2, (pad.min[1] + pad.max[1]) / 2, pad.min[2] + 26];
    const v = [...pad.velocity];
    if (!pad.aimed && Math.hypot(v[0], v[1]) < 1) return null;
    let p = c, t = 0;
    const dt = 0.05;
    for (let i = 0; i < 200; i++) {
      const np = [p[0] + v[0] * dt, p[1] + v[1] * dt, p[2] + v[2] * dt - 400 * dt * dt];
      v[2] -= 800 * dt;
      t += dt;
      const tr = w.trace(p, np, MINS, MAXS);
      if (tr.startsolid) return null;
      if (tr.fraction < 1) {
        if (tr.normal[2] >= 0.7) return { o: [...tr.endpos], t };
        // hit a wall: slide down it
        v[0] = v[1] = 0;
        p = tr.endpos;
        continue;
      }
      p = np;
    }
    return null;
  }

  // incremental build: returns true when finished
  step(budgetMs = 4) {
    if (this.ready) return true;
    const t0 = performance.now();
    if (!this.seeded) this.seed();
    while (this.queue.length) {
      this.expand(this.nodes[this.queue.pop()]);
      if (performance.now() - t0 > budgetMs) return false;
    }
    this.ready = true;
    this.finish();
    return true;
  }

  finish() {
    // item/spawn anchors for goal lookups
    for (const it of this.map.items || []) it.navNode = this.nearest(it.origin, 96)?.id ?? -1;
  }

  // ---------------------------------------------------------------- queries
  // nearest node to a point (AAS_PointAreaNum + BotReachabilityArea)
  nearest(p, maxDist = 160, needVisible = true) {
    const ix = Math.round(p[0] / CELL), iy = Math.round(p[1] / CELL);
    let best = null, bd = Infinity;
    const r = Math.ceil(maxDist / CELL);
    for (let ring = 0; ring <= r; ring++) {
      for (let x = ix - ring; x <= ix + ring; x++) {
        for (let y = iy - ring; y <= iy + ring; y++) {
          if (Math.max(Math.abs(x - ix), Math.abs(y - iy)) !== ring) continue;
          const list = this.cells.get(this.key(x, y));
          if (!list) continue;
          for (const id of list) {
            const o = this.nodes[id].o;
            const d = Math.hypot(o[0] - p[0], o[1] - p[1], (o[2] - p[2]) * 2.5);
            if (d < bd && d <= maxDist) {
              if (needVisible && this.world.trace([p[0], p[1], p[2] + 8], [o[0], o[1], o[2] + 8]).fraction < 1) continue;
              bd = d; best = this.nodes[id];
            }
          }
        }
      }
      if (best && ring * CELL > bd) break;
    }
    return best;
  }

  // Dijkstra from a node: travel time to every node (for goal selection)
  travelTimes(from, maxTime = 30) {
    const dist = new Float32Array(this.nodes.length).fill(Infinity);
    const h = new MinHeap();
    dist[from.id] = 0;
    h.push(0, from.id);
    while (h.size) {
      const id = h.pop();
      const d = dist[id];
      if (d > maxTime) break;
      for (const l of this.nodes[id].links) {
        const nd = d + l.cost;
        if (nd < dist[l.to]) { dist[l.to] = nd; h.push(nd, l.to); }
      }
    }
    return dist;
  }

  // A* route: list of {node, type} steps from `from` to `to`
  route(from, to) {
    if (!from || !to) return null;
    if (from === to) return [{ node: to, type: LINK_WALK }];
    const N = this.nodes.length;
    const g = new Float32Array(N).fill(Infinity);
    const prev = new Int32Array(N).fill(-1);
    const via = new Uint8Array(N);
    const h = new MinHeap();
    const heur = (n) => Math.hypot(n.o[0] - to.o[0], n.o[1] - to.o[1]) / (RUN * 2.5); // pads make it fast; stay admissible-ish
    g[from.id] = 0;
    h.push(heur(from), from.id);
    let expanded = 0;
    while (h.size) {
      const key = h.k[0];
      const id = h.pop();
      if (id === to.id) break;
      const d = g[id];
      // a stale entry (the node was reached cheaper since it was queued): it
      // has nothing to add, and must not count toward the search's limit
      if (key > (d + heur(this.nodes[id])) * (1 + 1e-6) + 1e-6) continue;
      if (++expanded > 20000) return null;
      for (const l of this.nodes[id].links) {
        const nd = d + l.cost;
        if (nd < g[l.to]) {
          g[l.to] = nd; prev[l.to] = id; via[l.to] = l.type;
          h.push(nd + heur(this.nodes[l.to]), l.to);
        }
      }
    }
    if (prev[to.id] < 0) return null;
    const path = [];
    for (let id = to.id; id !== from.id; id = prev[id]) path.push({ node: this.nodes[id], type: via[id] });
    return path.reverse();
  }
}
