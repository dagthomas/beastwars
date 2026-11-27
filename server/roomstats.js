// Tick timing for server rooms (debug metric, read over /debug/stats when
// BEASTWARS_STATS=1): the interval between tick starts (the room's timer
// is 16 ms; anything much later means the thread is overloaded) and the
// time a tick takes. Collected per window, reset each time it's read.

const LATE_MS = 20;

export function instrumentRoom(room) {
  const orig = room.tick;
  const s = { intervals: [], durations: [], snaps: [], last: 0 };
  room.tickStats = s;
  // the snapshot part of a tick (building and encoding what each client gets)
  const snap = room.sendSnapshots;
  room.sendSnapshots = function sendSnapshots(t) {
    const t0 = performance.now();
    snap.call(this, t);
    s.snaps.push(performance.now() - t0);
    if (s.snaps.length > 10000) s.snaps.splice(0, 5000);
  };
  room.tick = function tick() {
    const t0 = performance.now();
    if (s.last) s.intervals.push(t0 - s.last);
    s.last = t0;
    orig.call(this);
    s.durations.push(performance.now() - t0);
    // (a window that's never read stays bounded)
    if (s.intervals.length > 20000) { s.intervals.splice(0, 10000); s.durations.splice(0, 10000); }
  };
  return room;
}

const pct = (sorted, q) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : 0);
const r2 = (v) => Math.round(v * 100) / 100;

// summary of the window since the last read, then a fresh window
export function takeTickStats(room) {
  const s = room.tickStats;
  if (!s) return null;
  const iv = s.intervals.sort((a, b) => a - b), du = s.durations.sort((a, b) => a - b), sn = s.snaps.sort((a, b) => a - b);
  const out = {
    code: room.code, mode: room.settings.mode, map: room.settings.map,
    humans: room.humans().length, bots: room.bots.size,
    ticks: iv.length,
    interval: { p50: r2(pct(iv, 0.5)), p99: r2(pct(iv, 0.99)), max: r2(iv[iv.length - 1] || 0), over20: iv.filter((v) => v > LATE_MS).length },
    duration: { p50: r2(pct(du, 0.5)), p99: r2(pct(du, 0.99)), max: r2(du[du.length - 1] || 0), total: r2(du.reduce((a, b) => a + b, 0)) },
    snapshot: { n: sn.length, p50: r2(pct(sn, 0.5)), p99: r2(pct(sn, 0.99)), total: r2(sn.reduce((a, b) => a + b, 0)) },
    // protocol v2: binary snapshots sent (bytes, players in them, full ones) and skipped by the half rate
    v2: room.netStats ? { ...room.netStats } : null,
  };
  if (room.netStats) room.netStats = { sent: 0, bytes: 0, ents: 0, full: 0, halved: 0 };
  s.intervals = []; s.durations = []; s.snaps = [];
  return out;
}

// CPU time of the calling thread (Node 23.9+), else null
export function threadCpu() {
  try { if (typeof process.threadCpuUsage === 'function') { const u = process.threadCpuUsage(); return (u.user + u.system) / 1000; } } catch { /* n/a */ }
  return null;
}
