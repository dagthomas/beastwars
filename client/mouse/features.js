// Wrappers around individual HID++ 2.0 features: identity, battery, DPI,
// report rate. Ported from musin/struks (src/lib/hidpp/features.ts).
//
// Every feature is addressed by an index that the device assigns at runtime,
// so nothing here is usable until IRoot.getFeature() has resolved the ID.
// `FeatureTable` handles that lookup and caches it.

import { DEVICE_TYPE, FEATURE, FEATURE_FLAG, FEATURE_NAMES, FW_ENTITY_TYPE, ROOT_FEATURE_INDEX, u16be } from './hidpp.js';

/**
 * Resolves feature IDs to the indices a particular device uses.
 */
export class FeatureTable {
  constructor(transport, deviceIndex) {
    this.transport = transport;
    this.deviceIndex = deviceIndex;
    this.byId = new Map();
  }

  /** Looks up a feature, returning null when the device lacks it. */
  async get(featureId) {
    const cached = this.byId.get(featureId);
    if (cached !== undefined) return cached;
    const res = await this.transport.request(this.deviceIndex, ROOT_FEATURE_INDEX, 0x00,
      [(featureId >> 8) & 0xff, featureId & 0xff], { tolerateError: true });
    // Index 0 means "not supported" — IRoot itself owns index 0.
    if (res.error || res.params[0] === 0) {
      this.byId.set(featureId, null);
      return null;
    }
    const entry = describeFeature(featureId, res.params[0], res.params[1], res.params[2] ?? 0);
    this.byId.set(featureId, entry);
    return entry;
  }

  /** Throws a helpful message instead of returning null. */
  async require(featureId) {
    const entry = await this.get(featureId);
    if (!entry) {
      const name = FEATURE_NAMES[featureId] ?? 'feature';
      throw new Error(`This device does not support ${name} (0x${featureId.toString(16).padStart(4, '0')}).`);
    }
    return entry;
  }
}

function describeFeature(id, index, type, version) {
  return {
    id, index, version, type,
    name: FEATURE_NAMES[id] ?? `Unknown 0x${id.toString(16).padStart(4, '0')}`,
    obsolete: (type & FEATURE_FLAG.OBSOLETE) !== 0,
    hidden: (type & FEATURE_FLAG.HIDDEN) !== 0,
    engineering: (type & FEATURE_FLAG.ENGINEERING) !== 0,
  };
}

// -- 0x0003 Device Information

export async function readDeviceInfo(transport, deviceIndex, featureIndex) {
  const base = await transport.request(deviceIndex, featureIndex, 0x00);
  const entityCount = base.params[0];
  const unitId = toHex(base.params.slice(1, 5));
  const modelId = toHex(base.params.slice(7, 13));
  const firmware = [];
  for (let entity = 0; entity < entityCount; entity++) {
    const res = await transport.request(deviceIndex, featureIndex, 0x01, [entity], { tolerateError: true });
    if (res.error) continue;
    firmware.push(decodeFirmwareEntry(entity, res.params));
  }
  return { unitId, modelId, firmware, mainFirmware: firmware.find((f) => f.type === 0) ?? firmware[0] ?? null };
}

/** One getFwInfo reply: [type, 'R','Q','R', fwNumber(BCD), revision(BCD), build(BCD x2), active...]. */
export function decodeFirmwareEntry(entity, p) {
  return {
    entity,
    type: p[0],
    typeName: FW_ENTITY_TYPE[p[0]] ?? `Type ${p[0]}`,
    prefix: String.fromCharCode(p[1], p[2], p[3]).trim(),
    // fwNumber and revision are BCD, so hex rendering yields the decimal digits.
    version: `${bcd(p[4])}.${bcd(p[5])}`,
    build: Number(`${bcd(p[6])}${bcd(p[7])}`),
    active: (p[8] & 0x01) !== 0,
  };
}

/** Renders a firmware entry the way Logitech's own tools show it. */
export function formatFirmware(fw) {
  if (!fw) return 'Unknown';
  const build = fw.build ? `.B${String(fw.build).padStart(4, '0')}` : '';
  return `${fw.prefix} ${fw.version}${build}`.trim();
}

// -- 0x0005 Device Name & Type

export async function readDeviceName(transport, deviceIndex, featureIndex) {
  const countRes = await transport.request(deviceIndex, featureIndex, 0x00);
  const length = countRes.params[0];
  let name = '';
  while (name.length < length) {
    const res = await transport.request(deviceIndex, featureIndex, 0x01, [name.length]);
    const chunk = Array.from(res.params).map((b) => (b === 0 ? '' : String.fromCharCode(b))).join('');
    if (chunk.length === 0) break;
    name += chunk;
  }
  const typeRes = await transport.request(deviceIndex, featureIndex, 0x02, [], { tolerateError: true });
  const typeId = typeRes.error ? -1 : typeRes.params[0];
  return { name: name.slice(0, length).trim(), type: DEVICE_TYPE[typeId] ?? 'Unknown', typeId };
}

// -- Battery (0x1004 / 0x1000 / 0x1001)

const UNIFIED_LEVELS = ['Critical', 'Low', 'Good', 'Full'];

/**
 * { percent (0-100 or null), level, charging, millivolts, source, approximate },
 * or null when the device has no battery feature (wired-only mice).
 */
export async function readBattery(transport, deviceIndex, features) {
  const unified = await features.get(FEATURE.UNIFIED_BATTERY);
  if (unified) {
    const res = await transport.request(deviceIndex, unified.index, 0x01);
    return decodeUnifiedBattery(res.params);
  }
  const status = await features.get(FEATURE.BATTERY_STATUS);
  if (status) {
    const res = await transport.request(deviceIndex, status.index, 0x00);
    const [dischargeLevel, , batteryStatus] = res.params;
    return {
      percent: dischargeLevel > 0 ? dischargeLevel : null, level: null,
      charging: batteryStatus >= 1 && batteryStatus <= 4,
      millivolts: null, source: 'status', approximate: false,
    };
  }
  const voltage = await features.get(FEATURE.BATTERY_VOLTAGE);
  if (voltage) {
    const res = await transport.request(deviceIndex, voltage.index, 0x00);
    const millivolts = u16be(res.params, 0);
    const flags = res.params[2];
    return {
      percent: voltageToPercent(millivolts), level: null,
      // Bit 7 set means an external power source is attached.
      charging: (flags & 0x80) !== 0,
      millivolts, source: 'voltage', approximate: true,
    };
  }
  return null;
}

/** 0x1004 getStatus reply: [stateOfCharge, levelBits, chargingStatus, ...]. */
export function decodeUnifiedBattery(params) {
  const [stateOfCharge, levelBits, chargingStatus] = params;
  return {
    percent: stateOfCharge <= 100 ? stateOfCharge : null,
    level: decodeUnifiedLevel(levelBits),
    charging: chargingStatus === 1 || chargingStatus === 2,
    millivolts: null, source: 'unified', approximate: false,
  };
}

function decodeUnifiedLevel(bits) {
  for (let i = UNIFIED_LEVELS.length - 1; i >= 0; i--) if (bits & (1 << i)) return UNIFIED_LEVELS[i];
  return null;
}

// Li-ion discharge curve for Logitech gaming mice, interpolated between the
// reference points Solaar uses. Voltage-based estimates drift under load, so
// readings from this path are flagged approximate.
const DISCHARGE_CURVE = [
  [4186, 100], [4067, 90], [3989, 80], [3922, 70], [3859, 60], [3811, 50], [3778, 40],
  [3751, 30], [3717, 20], [3671, 10], [3646, 5], [3579, 2], [3500, 0],
];

export function voltageToPercent(millivolts) {
  if (millivolts >= DISCHARGE_CURVE[0][0]) return 100;
  const last = DISCHARGE_CURVE[DISCHARGE_CURVE.length - 1];
  if (millivolts <= last[0]) return 0;
  for (let i = 0; i < DISCHARGE_CURVE.length - 1; i++) {
    const [highMv, highPct] = DISCHARGE_CURVE[i];
    const [lowMv, lowPct] = DISCHARGE_CURVE[i + 1];
    if (millivolts <= highMv && millivolts > lowMv) {
      const ratio = (millivolts - lowMv) / (highMv - lowMv);
      return Math.round(lowPct + ratio * (highPct - lowPct));
    }
  }
  return 0;
}

// -- 0x2201 Adjustable DPI

/** { sensor, kind: 'list'|'range', values, min, max, step } */
export async function readDpiCapability(transport, deviceIndex, featureIndex, sensor = 0) {
  const res = await transport.request(deviceIndex, featureIndex, 0x01, [sensor]);
  // params: [sensorIndex, u16 x N]
  const raw = [];
  for (let i = 1; i + 1 < res.params.length; i += 2) raw.push(u16be(res.params, i));
  return decodeDpiList(sensor, raw);
}

/**
 * The DPI list is either an enumeration, or a compressed range where a value
 * with the top three bits set encodes the step between its neighbours:
 * `[200, 0xE032, 16000]` means 200-16000 in steps of 50.
 */
export function decodeDpiList(sensor, raw) {
  const values = [...raw];
  while (values.length > 0 && values[values.length - 1] === 0) values.pop();
  for (let i = 0; i < values.length; i++) {
    if ((values[i] & 0xe000) === 0xe000) {
      const step = values[i] & 0x1fff;
      const min = values[i - 1] ?? 0;
      const max = values[i + 1] ?? min;
      return { sensor, kind: 'range', values: [], min, max, step: step || 1 };
    }
  }
  const sorted = [...values].sort((a, b) => a - b);
  return { sensor, kind: 'list', values: sorted, min: sorted[0] ?? 0, max: sorted[sorted.length - 1] ?? 0, step: 0 };
}

export async function readDpi(transport, deviceIndex, featureIndex, sensor = 0) {
  const res = await transport.request(deviceIndex, featureIndex, 0x02, [sensor]);
  return { current: u16be(res.params, 1), default: u16be(res.params, 3) };
}

/**
 * Sets the sensor DPI and returns the value the hardware actually holds.
 * The reply to setSensorDpi is not trustworthy (the G Pro Wireless answers
 * with all-zero parameters even when the write succeeded), so we ignore the
 * echo and re-read the sensor, which also picks up any snapping.
 */
export async function writeDpi(transport, deviceIndex, featureIndex, dpi, sensor = 0) {
  await transport.request(deviceIndex, featureIndex, 0x03, [sensor, (dpi >> 8) & 0xff, dpi & 0xff]);
  const state = await readDpi(transport, deviceIndex, featureIndex, sensor);
  return state.current;
}

/** Snaps a requested DPI onto what the sensor can actually do. */
export function snapDpi(capability, dpi) {
  if (capability.kind === 'range') {
    const clamped = Math.min(capability.max, Math.max(capability.min, dpi));
    const steps = Math.round((clamped - capability.min) / capability.step);
    return capability.min + steps * capability.step;
  }
  if (capability.values.length === 0) return dpi;
  return capability.values.reduce((best, value) => (Math.abs(value - dpi) < Math.abs(best - dpi) ? value : best));
}

// -- 0x8060 Report Rate

/** Bit i of the 0x8060 bitmap set means a report interval of (i + 1) ms is supported. */
export function decodeReportRateBitmap(bitmap) {
  const rates = [];
  for (let bit = 0; bit < 8; bit++) if (bitmap & (1 << bit)) rates.push(Math.round(1000 / (bit + 1)));
  return rates.sort((a, b) => a - b);
}

/** { rates (Hz, ascending), current } */
export async function readReportRate(transport, deviceIndex, featureIndex) {
  const listRes = await transport.request(deviceIndex, featureIndex, 0x00);
  const rates = decodeReportRateBitmap(listRes.params[0]);
  const currentRes = await transport.request(deviceIndex, featureIndex, 0x01);
  const intervalMs = currentRes.params[0];
  return { rates, current: intervalMs > 0 ? Math.round(1000 / intervalMs) : 0 };
}

export async function writeReportRate(transport, deviceIndex, featureIndex, hz) {
  const intervalMs = Math.max(1, Math.round(1000 / hz));
  await transport.request(deviceIndex, featureIndex, 0x02, [intervalMs]);
}

// -- 0x8061 Extended Report Rate (high-polling devices)

// Bit positions in the 0x8061 capability bitmap. This mapping matches
// libratbag's reading of the feature; unverified against 8K hardware in the
// source project, so the UI marks this path as experimental.
const EXTENDED_RATES = [125, 250, 500, 1000, 2000, 4000, 8000];

export function decodeExtendedRateBitmap(bitmap) {
  return EXTENDED_RATES.filter((_, bit) => bitmap & (1 << bit));
}

export async function readExtendedReportRate(transport, deviceIndex, featureIndex, connectionType = 0) {
  const capRes = await transport.request(deviceIndex, featureIndex, 0x00, [connectionType]);
  const rates = decodeExtendedRateBitmap(capRes.params[0]);
  const currentRes = await transport.request(deviceIndex, featureIndex, 0x01, [connectionType]);
  return { rates, current: EXTENDED_RATES[currentRes.params[0]] ?? 0 };
}

export async function writeExtendedReportRate(transport, deviceIndex, featureIndex, hz, connectionType = 0) {
  const index = EXTENDED_RATES.indexOf(hz);
  if (index < 0) throw new Error(`${hz} Hz is not a valid extended report rate`);
  await transport.request(deviceIndex, featureIndex, 0x02, [connectionType, index]);
}

// -- helpers

function toHex(bytes) { return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(''); }
/** BCD bytes hold decimal digits in each nibble, so hex rendering is correct. */
function bcd(byte) { return byte.toString(16).padStart(2, '0'); }
