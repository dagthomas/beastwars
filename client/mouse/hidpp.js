// HID++ 2.0 over WebHID: wire constants and the request/response transport.
// Ported from musin/struks (X:/KODE/mousecontrol, src/lib/hidpp/protocol.ts
// and transport.ts) as plain JS; the protocol logic is unchanged.
//
// HID++ is Logitech's vendor protocol, carried over a vendor-defined HID
// collection (usage page 0xFF00). Every exchange is a fixed-size report:
//
//   [reportId] [deviceIndex] [featureIndex] [funcId<<4 | swId] [params...]
//
// WebHID strips the report ID from the payload, so a SHORT report carries 6
// payload bytes and a LONG report carries 19.
//
// References: Logitech "HID++ 2.0 draft" spec, Solaar, libratbag, cvuchener/hidpp.

/** Report IDs used by HID++. */
const REPORT = { SHORT: 0x10, LONG: 0x11, VERY_LONG: 0x12 };

/** Payload length (excluding report ID, which WebHID handles separately). */
const PAYLOAD_SIZE = { [REPORT.SHORT]: 6, [REPORT.LONG]: 19, [REPORT.VERY_LONG]: 63 };

/** IRoot always lives at feature index 0. Everything else is discovered. */
export const ROOT_FEATURE_INDEX = 0x00;

/** Marks a HID++ 2.0 error response (occupies the featureIndex slot). */
const ERROR_MARKER_V2 = 0xff;
/** Marks a HID++ 1.0 error response. */
const ERROR_MARKER_V1 = 0x8f;

/** Feature IDs, as passed to IRoot.getFeature(). */
export const FEATURE = {
  ROOT: 0x0000,
  FEATURE_SET: 0x0001,
  FEATURE_INFO: 0x0002,
  DEVICE_INFO: 0x0003,
  DEVICE_NAME: 0x0005,
  DEVICE_FRIENDLY_NAME: 0x0007,
  RESET: 0x0020,
  BATTERY_STATUS: 0x1000,
  BATTERY_VOLTAGE: 0x1001,
  UNIFIED_BATTERY: 0x1004,
  LED_CONTROL: 0x1300,
  REPROG_CONTROLS_V4: 0x1b04,
  WIRELESS_DEVICE_STATUS: 0x1d4b,
  ADJUSTABLE_DPI: 0x2201,
  EXTENDED_ADJUSTABLE_DPI: 0x2202,
  ANGLE_SNAPPING: 0x2230,
  SURFACE_TUNING: 0x2240,
  REPORT_RATE: 0x8060,
  EXTENDED_REPORT_RATE: 0x8061,
  COLOR_LED_EFFECTS: 0x8070,
  RGB_EFFECTS: 0x8071,
  ONBOARD_PROFILES: 0x8100,
  MOUSE_BUTTON_SPY: 0x8110,
};

/** Human-readable names for discovered features. */
export const FEATURE_NAMES = {
  0x0000: 'IRoot', 0x0001: 'IFeatureSet', 0x0002: 'IFeatureInfo', 0x0003: 'Device Information',
  0x0004: 'Unit ID', 0x0005: 'Device Name & Type', 0x0006: 'Device Groups', 0x0007: 'Device Friendly Name',
  0x0008: 'Keep-Alive', 0x0020: 'Config Change', 0x0021: '32-byte Unique ID', 0x00c0: 'DFU Control',
  0x00c2: 'DFU Control (v2)', 0x00d0: 'DFU', 0x1000: 'Battery Level Status', 0x1001: 'Battery Voltage',
  0x1004: 'Unified Battery', 0x1300: 'LED Control', 0x1802: 'Device Reset', 0x1814: 'Change Host',
  0x1815: 'Hosts Info', 0x1981: 'Backlight', 0x1b04: 'Reprogrammable Controls v4', 0x1d4b: 'Wireless Device Status',
  0x1df3: 'e-Quad DJ Debug', 0x1e00: 'Enable Hidden Features', 0x1f03: 'Firmware Properties',
  0x2100: 'Vertical Scrolling', 0x2110: 'Smart Shift', 0x2111: 'Smart Shift v2', 0x2130: 'Ratchet Wheel',
  0x2150: 'Thumbwheel', 0x2201: 'Adjustable DPI', 0x2202: 'Extended Adjustable DPI', 0x2205: 'Pointer Motion Scaling',
  0x2230: 'Angle Snapping', 0x2240: 'Surface Tuning', 0x2250: 'XY Stats', 0x8060: 'Report Rate',
  0x8061: 'Extended Report Rate', 0x8070: 'Color LED Effects', 0x8071: 'RGB Effects',
  0x8090: 'Onboard Profiles (legacy)', 0x8100: 'Onboard Profiles', 0x8110: 'Mouse Button Spy', 0x8111: 'Latency Monitoring',
};

/** Bit flags returned in the featureType byte of IRoot.getFeature(). */
export const FEATURE_FLAG = { OBSOLETE: 0x80, HIDDEN: 0x40, ENGINEERING: 0x20, MANUFACTURING_DEACTIVATABLE: 0x10, COMPLIANCE_DEACTIVATABLE: 0x08 };

/** HID++ 2.0 error codes (byte 4 of an error response). */
const ERROR_V2 = {
  0x00: 'No error', 0x01: 'Unknown', 0x02: 'Invalid argument', 0x03: 'Out of range', 0x04: 'Hardware error',
  0x05: 'Logitech internal', 0x06: 'Invalid feature index', 0x07: 'Invalid function ID', 0x08: 'Busy', 0x09: 'Unsupported',
};

/** HID++ 1.0 error codes, still emitted by receivers. */
const ERROR_V1 = {
  0x00: 'Success', 0x01: 'Invalid sub ID', 0x02: 'Invalid address', 0x03: 'Invalid value', 0x04: 'Connection failed',
  0x05: 'Too many devices', 0x06: 'Already exists', 0x07: 'Busy', 0x08: 'Unknown device', 0x09: 'Resource error',
  0x0a: 'Request unavailable', 0x0b: 'Invalid parameter value', 0x0c: 'Wrong PIN code',
};

/** Device types reported by feature 0x0005 function 2. */
export const DEVICE_TYPE = {
  0: 'Keyboard', 1: 'Remote control', 2: 'Numpad', 3: 'Mouse', 4: 'Touchpad', 5: 'Trackball', 6: 'Presenter',
  7: 'Receiver', 8: 'Headset', 9: 'Webcam', 10: 'Steering wheel', 11: 'Joystick', 12: 'Gamepad', 13: 'Dock',
  14: 'Speaker', 15: 'Microphone', 16: 'Illumination light', 17: 'Programmable controller', 18: 'Car simulator pedals', 19: 'Adapter',
};

/** Firmware entity types from 0x0003 getFwInfo. */
export const FW_ENTITY_TYPE = {
  0: 'Main application', 1: 'Bootloader', 2: 'Hardware', 3: 'Touchpad', 4: 'Optical sensor', 5: 'SoftDevice',
  6: 'RF companion', 7: 'Factory application', 8: 'RGB custom effect', 9: 'Motor drive',
};

/** Known Logitech product IDs, for nicer labels before we can query the device. */
export const KNOWN_PRODUCTS = {
  0xc088: 'G Pro Wireless', 0xc08b: 'G502 HERO', 0xc08d: 'G502 Lightspeed', 0xc090: 'G203 / G102',
  0xc092: 'G102 Lightsync', 0xc094: 'G Pro X Superlight', 0xc09b: 'G Pro X Superlight 2', 0xc08f: 'G Pro Hero',
  0xc086: 'G903 Lightspeed', 0xc087: 'G703 Lightspeed', 0xc53f: 'Lightspeed Receiver', 0xc539: 'Lightspeed Receiver',
  0xc541: 'Lightspeed Receiver', 0xc547: 'Lightspeed Receiver', 0xc52b: 'Unifying Receiver', 0xc531: 'Unifying Receiver',
  0xc52f: 'Nano Receiver',
};

/** Vendor ID whose devices we offer in the WebHID chooser. */
export const LOGITECH_VID = 0x046d;

/** One feature of a device, at the index the device gave it (FeatureTable.get). */
export class FeatureClient {
  constructor(transport, deviceIndex, featureIndex) {
    this.transport = transport;
    this.deviceIndex = deviceIndex;
    this.featureIndex = featureIndex;
  }
}

/** Raised when the device answers a request with an error response. */
class HidppError extends Error {
  constructor(code, kind, featureIndex, functionId) {
    const table = kind === 'v2' ? ERROR_V2 : ERROR_V1;
    super(`HID++ ${kind} error ${code} (${table[code] ?? 'unknown'}) from feature 0x${featureIndex.toString(16).padStart(2, '0')} fn ${functionId}`);
    this.name = 'HidppError';
    this.code = code;
    this.kind = kind;
    this.featureIndex = featureIndex;
    this.functionId = functionId;
  }
}

/** Raised when the device does not answer within the deadline. */
class HidppTimeoutError extends Error {
  constructor(featureIndex, functionId, ms) {
    super(`HID++ request timed out after ${ms}ms (feature 0x${featureIndex.toString(16).padStart(2, '0')}, fn ${functionId})`);
    this.name = 'HidppTimeoutError';
  }
}

/** Formats bytes as lowercase hex, space separated. */
function hex(bytes, separator = ' ') {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(separator);
}

/** Reads a big-endian u16 — HID++ is big-endian on the wire. */
export function u16be(data, offset) {
  return (data[offset] << 8) | data[offset + 1];
}

// ------------------------------------------------------------------ transport

const DEFAULT_TIMEOUT = 2000;
const MAX_TRACE = 200;
// Software IDs are a 4-bit field; 0 is reserved for device-originated
// notifications, so we cycle 1..15 to correlate our own requests.
const SW_ID_MIN = 1;
const SW_ID_MAX = 15;

/**
 * Parses one HID++ input report (payload without the report ID) into
 * { reportId, deviceIndex, featureIndex, functionId, softwareId, params, error? }.
 */
export function parseReport(reportId, bytes) {
  const deviceIndex = bytes[0];
  const marker = bytes[1];
  if (marker === ERROR_MARKER_V2 || marker === ERROR_MARKER_V1) {
    // [devIdx, marker, failedFeatureIndex, failedFuncSwId, errorCode]
    return {
      reportId, deviceIndex,
      featureIndex: bytes[2], functionId: bytes[3] >> 4, softwareId: bytes[3] & 0x0f,
      params: bytes.slice(4),
      error: { kind: marker === ERROR_MARKER_V2 ? 'v2' : 'v1', code: bytes[4] ?? 0 },
    };
  }
  return {
    reportId, deviceIndex,
    featureIndex: marker, functionId: bytes[2] >> 4, softwareId: bytes[2] & 0x0f,
    params: bytes.slice(3),
  };
}

/**
 * Owns a single HIDDevice and turns it into a request/response channel:
 * picks the right report size, matches replies to requests by software ID,
 * serialises traffic (HID++ devices answer one request at a time and return
 * BUSY if you pipeline), and keeps a short frame trace for debugging.
 */
export class HidppTransport {
  constructor(device) {
    this.device = device;
    /** Ring buffer of recent frames, newest last. */
    this.trace = [];
    /** Called for any frame that isn't a reply to one of our requests. */
    this.onNotification = null;
    this.pending = null;
    /** Tail of the serial request chain; every request links onto it. */
    this.tail = Promise.resolve();
    this.swId = SW_ID_MIN;
    this.traceSeq = 0;
    this.listening = false;
    this.boundInput = (e) => this.handleInput(e);
  }

  /** Report IDs this device actually accepts, derived from its descriptors. */
  get supportedReports() {
    const ids = new Set();
    for (const collection of this.device.collections ?? []) {
      for (const report of collection.outputReports ?? []) {
        if (report.reportId !== undefined) ids.add(report.reportId);
      }
    }
    return [...ids].filter((id) => id in PAYLOAD_SIZE).sort();
  }

  /** True if this HIDDevice exposes a HID++ endpoint at all. */
  get isHidpp() { return this.supportedReports.length > 0; }

  async open() {
    if (!this.device.opened) {
      try {
        await this.device.open();
      } catch (cause) {
        throw new Error(`Could not open ${this.device.productName || 'device'}. Another program may have exclusive access — close Logitech G HUB and retry.`, { cause });
      }
    }
    if (!this.listening) {
      this.device.addEventListener('inputreport', this.boundInput);
      this.listening = true;
    }
  }

  async close() {
    if (this.listening) {
      this.device.removeEventListener('inputreport', this.boundInput);
      this.listening = false;
    }
    this.failPending(new Error('Transport closed'));
    if (this.device.opened) await this.device.close();
  }

  /**
   * Sends a HID++ request and resolves with the matching reply.
   * Requests are serialised; concurrent callers queue behind each other.
   * options: { report, timeout, tolerateError }
   */
  request(deviceIndex, featureIndex, functionId, params = [], options = {}) {
    // Link onto the tail so exactly one request is ever in flight. Settling on
    // both fulfilment and rejection keeps one failure from stalling the chain.
    const go = () => this.send(deviceIndex, featureIndex, functionId, params, options);
    const run = this.tail.then(go, go);
    this.tail = run.catch(() => undefined);
    return run;
  }

  /**
   * IRoot.getProtocolVersion, which doubles as a liveness probe: a reply means
   * the device index is present and speaking HID++ 2.0.
   */
  async ping(deviceIndex, timeout = 700) {
    const marker = 0xaa;
    const res = await this.request(deviceIndex, 0x00, 0x01, [0x00, 0x00, marker], { timeout });
    if (res.params[2] !== marker) throw new Error(`Ping echo mismatch: expected 0x${marker.toString(16)}`);
    return { major: res.params[0], minor: res.params[1] };
  }

  // -- internals

  send(deviceIndex, featureIndex, functionId, params, options) {
    const softwareId = this.nextSwId();
    const reportId = options.report ?? this.pickReport(params.length);
    const size = PAYLOAD_SIZE[reportId];
    if (params.length + 3 > size) {
      throw new Error(`${params.length} parameter bytes do not fit in report 0x${reportId.toString(16)} (max ${size - 3})`);
    }
    const payload = new Uint8Array(size);
    payload[0] = deviceIndex;
    payload[1] = featureIndex;
    payload[2] = (functionId << 4) | softwareId;
    payload.set(Array.from(params), 3);
    const timeout = options.timeout ?? DEFAULT_TIMEOUT;

    return new Promise((resolve, reject) => {
      this.pending = {
        deviceIndex, featureIndex, functionId, softwareId,
        resolve: (r) => {
          if (r.error && !options.tolerateError) reject(new HidppError(r.error.code, r.error.kind, featureIndex, functionId));
          else resolve(r);
        },
        reject,
        timer: setTimeout(() => {
          this.pending = null;
          reject(new HidppTimeoutError(featureIndex, functionId, timeout));
        }, timeout),
      };
      this.record('tx', reportId, payload);
      this.device.sendReport(reportId, payload).catch((cause) => {
        this.settleWith(() => reject(new Error(`sendReport failed: ${cause?.message}`, { cause })));
      });
    });
  }

  /** SHORT carries 3 parameter bytes; anything larger needs LONG or VERY_LONG. */
  pickReport(paramLength) {
    const available = this.supportedReports;
    const fits = (id) => available.includes(id) && paramLength + 3 <= PAYLOAD_SIZE[id];
    if (paramLength <= 3 && fits(REPORT.SHORT)) return REPORT.SHORT;
    if (fits(REPORT.LONG)) return REPORT.LONG;
    if (fits(REPORT.VERY_LONG)) return REPORT.VERY_LONG;
    // No usable descriptor: fall back to the standard sizes and let the
    // device reject it, which is more informative than throwing here.
    return paramLength <= 3 ? REPORT.SHORT : REPORT.LONG;
  }

  nextSwId() {
    this.swId = this.swId >= SW_ID_MAX ? SW_ID_MIN : this.swId + 1;
    return this.swId;
  }

  handleInput(event) {
    const d = event.data;
    const bytes = new Uint8Array(d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength));
    if (!(event.reportId in PAYLOAD_SIZE) || bytes.length < 3) {
      // Not HID++ traffic (e.g. a movement report on a shared collection).
      this.record('rx', event.reportId, bytes, { unsolicited: true, note: 'non-HID++' });
      return;
    }
    const parsed = parseReport(event.reportId, bytes);
    const pending = this.pending;
    const matches = pending !== null && parsed.deviceIndex === pending.deviceIndex && (
      (parsed.featureIndex === pending.featureIndex && parsed.functionId === pending.functionId && parsed.softwareId === pending.softwareId) ||
      // Error replies echo the failed request in the parameter bytes rather
      // than the header, so they need their own match rule.
      (parsed.error !== undefined && bytes[2] === pending.featureIndex && bytes[3] === ((pending.functionId << 4) | pending.softwareId)));
    this.record('rx', event.reportId, bytes, matches ? {} : { unsolicited: true });
    if (matches) this.settleWith(() => pending.resolve(parsed));
    else this.onNotification?.(parsed);
  }

  /** Clears the pending slot before running its resolve/reject callback. */
  settleWith(run) {
    const pending = this.pending;
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending = null;
    run();
  }

  failPending(error) {
    const pending = this.pending;
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending = null;
    pending.reject(error);
  }

  record(dir, reportId, bytes, extra = {}) {
    this.trace.push({ id: this.traceSeq++, at: performance.now(), dir, reportId, bytes, ...extra });
    if (this.trace.length > MAX_TRACE) this.trace.shift();
  }
}
