// Frame timer for the physics loop. The main thread asks "wake me at
// absolute time T"; we wait off the main thread and reply.
//
// OS sleep granularity varies (Windows defaults to 15.6 ms ticks), which
// would make 125 fps impossible. So we learn how much sleeps overshoot and
// only sleep for the part of the wait that's safely longer than that,
// spinning for the remainder — like Q3's own Com_Frame busy-wait.

const sab = typeof SharedArrayBuffer !== 'undefined' && self.crossOriginIsolated
  ? new Int32Array(new SharedArrayBuffer(4)) : null;
const now = () => performance.timeOrigin + performance.now();

let overshoot = 16; // pessimistic until measured
let pending = null;
let timer = null;

function sleepSync(ms) {
  const t0 = now();
  Atomics.wait(sab, 0, 0, ms);
  const over = now() - t0 - ms;
  // track recent worst-case overshoot, decaying slowly
  overshoot = Math.max(over, overshoot * 0.98);
}

function run() {
  timer = null;
  const due = pending;
  if (due == null) return;
  let rem = due - now();
  if (sab) {
    // probe occasionally with a short sleep so we notice when the OS
    // timer resolution improves
    if (rem > overshoot + 1) sleepSync(rem - overshoot - 1);
    else if (rem > 2 && Math.random() < 0.02) sleepSync(0.5);
  } else if (rem > 20) {
    timer = setTimeout(run, rem - 18);
    return;
  }
  while (now() < due) { /* spin */ }
  pending = null;
  postMessage(0);
}

onmessage = (e) => {
  pending = e.data;
  if (!timer) run();
};
