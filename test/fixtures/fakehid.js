// A simulated Logitech mouse speaking HID++ 2.0, shaped like a G Pro
// Wireless (the device the musin/struks protocol code was verified on), for
// tests without hardware: node:test drives client/mouse/* against it, and
// the browser check injects it as navigator.hid (the "export" keywords are
// stripped there, so keep this file free of imports).
//
//   makeFakeMouse({ receiver, productId, lighting, onboard })  -> HIDDevice-like
//   makeFakeHid({ granted: [devices], offer: [devices] })       -> navigator.hid-like

export function makeFakeMouse(opts = {}) {
  const receiver = !!opts.receiver;
  const SHORT = 0x10, LONG = 0x11;
  const SIZE = { [SHORT]: 6, [LONG]: 19 };
  // feature id -> index
  const FEATURES = [0x0000, 0x0001, 0x0003, 0x0005, 0x1004, 0x2201, 0x8060];
  if (opts.onboard !== false) FEATURES.push(0x8100);
  if (opts.lighting !== false) FEATURES.push(0x8070);
  const idx = (id) => FEATURES.indexOf(id);
  const NAME = opts.name || 'PRO Wireless Gaming Mouse';
  const SECTOR = 255;
  const state = {
    dpi: 800, defaultDpi: 800, interval: 1, mode: 1, current: 0,
    zones: [{ loc: 0x0001, effect: 1, color: [0, 0, 0] }, { loc: 0x0002, effect: 1, color: [0, 0, 0] }],
    log: [],
  };

  function crc(data) {
    let c = 0xffff;
    for (const b of data) { c ^= b << 8; for (let i = 0; i < 8; i++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff; }
    return c;
  }
  function profileSector(name, dpis, rateMs) {
    const raw = new Uint8Array(SECTOR).fill(0xff);
    const v = new DataView(raw.buffer);
    raw[0] = rateMs; raw[1] = 1; raw[2] = 0;
    dpis.forEach((d, i) => v.setUint16(3 + i * 2, d, true));
    raw[0x11] = 0;
    raw.set([0xff, 0x7a, 0x1a], 0x0d);
    for (let i = 0; i < 5; i++) raw.set([0x80, 0x01, 0, 1 << i], 0x20 + i * 4);
    for (let i = 0; i < 16; i++) v.setUint16(0xa0 + i * 2, i < name.length ? name.charCodeAt(i) : 0, true);
    v.setUint16(SECTOR - 2, crc(raw.subarray(0, SECTOR - 2)), false);
    return raw;
  }
  const sectors = new Map();
  const dir = new Uint8Array(SECTOR).fill(0xff);
  [[1, 1], [2, 1], [3, 0]].forEach(([sec, en], i) => dir.set([0, sec, en, 0], i * 4));
  sectors.set(0, dir);
  sectors.set(1, profileSector('ARENA', [400, 800, 1600, 3200, 6400], 1));
  sectors.set(2, profileSector('DESKTOP', [1200, 2400, 0, 0, 0], 2));
  sectors.set(3, profileSector('', [800, 0, 0, 0, 0], 8));

  const target = new EventTarget();
  const device = {
    vendorId: 0x046d,
    productId: opts.productId ?? (receiver ? 0xc539 : 0xc088),
    productName: receiver ? 'USB Receiver' : NAME,
    opened: false,
    collections: [{ usagePage: 0xff00, usage: 1, outputReports: [{ reportId: SHORT }, { reportId: LONG }], inputReports: [{ reportId: SHORT }, { reportId: LONG }] }],
    state,
    async open() { this.opened = true; },
    async close() { this.opened = false; },
    addEventListener: (...a) => target.addEventListener(...a),
    removeEventListener: (...a) => target.removeEventListener(...a),
    async sendReport(reportId, data) {
      if (!this.opened) throw new Error('device not open');
      const req = new Uint8Array(data);
      state.log.push([reportId, ...req]);
      const reply = answer(reportId, req);
      if (!reply) return;
      (typeof setImmediate === 'function' ? setImmediate : queueMicrotask)(() => {
        const ev = new Event('inputreport');
        ev.reportId = reply.reportId;
        const buf = new Uint8Array(SIZE[reply.reportId]);
        buf.set(reply.bytes.slice(0, buf.length));
        ev.data = new DataView(buf.buffer);
        ev.device = device;
        target.dispatchEvent(ev);
      });
    },
  };

  function answer(reportId, req) {
    const [devIdx, feat, fnsw] = req;
    const fn = fnsw >> 4;
    const p = req.slice(3);
    const ok = (params) => ({ reportId: LONG, bytes: [devIdx, feat, fnsw, ...params] });
    const err = (code) => ({ reportId: LONG, bytes: [devIdx, 0xff, feat, fnsw, code] });
    const err1 = (code) => ({ reportId: SHORT, bytes: [devIdx, 0x8f, feat, fnsw, code] });
    if (receiver) {
      if (devIdx === 0xff) return err1(0x01); // the receiver speaks HID++ 1.0
      if (devIdx !== 1) return err1(0x08); // empty pairing slots
    }
    switch (feat) {
      case 0: // IRoot
        if (fn === 0) { const id = (p[0] << 8) | p[1]; const i = idx(id); return ok(i < 0 ? [0, 0, 0] : [i, 0, 0]); }
        if (fn === 1) return ok([4, 2, p[2]]);
        return err(0x07);
      case 1: // IFeatureSet
        if (fn === 0) return ok([FEATURES.length - 1]);
        if (fn === 1) { const id = FEATURES[p[0]]; return id === undefined ? err(0x02) : ok([id >> 8, id & 0xff, 0, 0]); }
        return err(0x07);
      case 2: // Device information
        if (fn === 0) return ok([1, 0xde, 0xad, 0xbe, 0xef, 0, 0, 0x40, 0x79, 0xc0, 0x88, 0, 0]);
        if (fn === 1) return ok([0, 0x52, 0x51, 0x52, 0x22, 0x01, 0x00, 0x17, 1]);
        return err(0x07);
      case 3: // Device name
        if (fn === 0) return ok([NAME.length]);
        if (fn === 1) return ok([...NAME.slice(p[0], p[0] + 16)].map((c) => c.charCodeAt(0)));
        if (fn === 2) return ok([3]);
        return err(0x07);
      case 4: // Unified battery
        if (fn === 1) return ok([76, 0b0100, 0]);
        return err(0x07);
      case 5: // Adjustable DPI
        if (fn === 1) return ok([0, 0x00, 0x64, 0xe0, 0x32, 0x64, 0x00, 0, 0]);
        if (fn === 2) return ok([0, state.dpi >> 8, state.dpi & 0xff, state.defaultDpi >> 8, state.defaultDpi & 0xff]);
        if (fn === 3) { state.dpi = (p[1] << 8) | p[2]; return ok([0, 0, 0, 0, 0]); } // (zeros, like the real one)
        return err(0x07);
      case 6: // Report rate
        if (fn === 0) return ok([0x8b]); // 1, 2, 4, 8 ms
        if (fn === 1) return ok([state.interval]);
        if (fn === 2) { state.interval = p[0]; return ok([]); }
        return err(0x07);
      case 7: // Onboard profiles
        if (fn === 0) return ok([1, 3, 1, 5, 3, 8, 16, 0, SECTOR, 1, 0]);
        if (fn === 1) { state.mode = p[0]; return ok([]); }
        if (fn === 2) return ok([state.mode]);
        if (fn === 3) {
          const slot = p[1] - 1;
          if (state.mode !== 1 || p[1] === 0 || dir[slot * 4 + 2] === 0) return err(0x02);
          state.current = slot;
          const prof = sectors.get(dir[slot * 4 + 1]);
          state.dpi = new DataView(prof.buffer).getUint16(3 + prof[1] * 2, true);
          state.interval = prof[0];
          return ok([]);
        }
        if (fn === 4) return ok([0, state.mode === 1 ? state.current + 1 : 0]);
        if (fn === 5) {
          const sec = sectors.get((p[0] << 8) | p[1]);
          const off = (p[2] << 8) | p[3];
          if (!sec || off + 16 > sec.length) return err(0x02);
          return ok([...sec.slice(off, off + 16)]);
        }
        return err(0x07); // (no flash writes here, and none are sent)
      case 8: // Color LED effects
        if (fn === 0) return ok([state.zones.length, 0, 0, 0, 0]);
        if (fn === 1) { const z = state.zones[p[0]]; return z ? ok([p[0], z.loc >> 8, z.loc & 0xff, 3]) : err(0x02); }
        if (fn === 2) { const id = [0x0000, 0x0001, 0x0003][p[1]]; return id === undefined ? err(0x02) : ok([p[0], p[1], id >> 8, id & 0xff]); }
        if (fn === 3) { const z = state.zones[p[0]]; if (!z) return err(0x02); z.effect = [0x0000, 0x0001, 0x0003][p[1]]; z.color = [p[2], p[3], p[4]]; return ok([]); }
        return err(0x07);
      default:
        return err(0x06);
    }
  }
  return device;
}

export function makeFakeHid({ granted = [], offer = [] } = {}) {
  const target = new EventTarget();
  return {
    granted,
    async getDevices() { return [...this.granted]; },
    async requestDevice() { for (const d of offer) if (!this.granted.includes(d)) this.granted.push(d); return offer; },
    addEventListener: (...a) => target.addEventListener(...a),
    removeEventListener: (...a) => target.removeEventListener(...a),
    unplug(device) { const ev = new Event('disconnect'); ev.device = device; target.dispatchEvent(ev); },
  };
}
