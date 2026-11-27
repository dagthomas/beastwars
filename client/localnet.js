// Same interface as Net, but talks to the solo-play Web Worker instead of a
// WebSocket server. Latency is effectively zero; clock sync still runs so
// the game code is identical.
import { Net } from './net.js';

export class LocalNet extends Net {
  connect() {
    return new Promise((resolve, reject) => {
      try {
        this.worker = new Worker(new URL('./local/worker.js', import.meta.url), { type: 'module' });
      } catch (e) { reject(e); return; }
      this.worker.onerror = (e) => { this.emit('error', { message: `Solo mode failed: ${e.message || 'worker error'}` }); reject(e); };
      this.worker.onmessage = (e) => {
        const msg = this.receive(e.data); // (a v2 snapshot: straight to onFrame)
        if (!msg) return;
        if (msg.type === 'welcome') resolve();
        this.emit(msg.type, msg);
      };
      this.pingTimer = setInterval(() => this.ping(), 1000);
    });
  }

  send(obj) {
    obj = this.outgoing(obj);
    if (obj) this.worker?.postMessage(JSON.stringify(obj));
  }
  sendBinary(buf) { this.worker?.postMessage(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)); }

  close() {
    clearInterval(this.pingTimer);
    this.worker?.terminate();
    this.worker = null;
  }
}
