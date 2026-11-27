// Logitech mice over WebHID: endpoint discovery, a per-mouse controller and
// the session the Mouse panel drives. Ported from musin/struks
// (src/lib/hidpp/mouse.ts and src/lib/state/session.svelte.ts), without the
// account sync and without flash writes.
//
// One physical HIDDevice can host several logical devices. A Lightspeed
// receiver answers on device indices 1..6, one per paired peripheral, while a
// mouse plugged in over USB (or Bluetooth) answers on 0xFF.

import { FEATURE, KNOWN_PRODUCTS, LOGITECH_VID, HidppTransport } from './hidpp.js';
import {
  FeatureTable, formatFirmware, readBattery, readDeviceInfo, readDeviceName, readDpi, readDpiCapability,
  readExtendedReportRate, readReportRate, snapDpi, writeDpi, writeExtendedReportRate, writeReportRate,
} from './features.js';
import { OnboardProfiles, ONBOARD_MODE, decodeProfile } from './onboard.js';
import { ColorLedEffects, EFFECT, hexToRgb } from './leds.js';

/**
 * Probes every device index that answers a HID++ 2.0 ping. 0xFF first: a
 * directly-attached device lives there (and also answers on 1-6, ignoring the
 * index, which dedupeEndpoints resolves).
 */
async function discoverEndpoints(transport) {
  const found = [];
  for (const index of [0xff, 1, 2, 3, 4, 5, 6]) {
    try {
      await transport.ping(index, index === 0xff ? 800 : 500);
      found.push(index);
    } catch { /* empty pairing slot, or not a HID++ 2.0 endpoint */ }
  }
  return found;
}

// unit + model ID identify the physical hardware behind an index
async function probeHardwareKey(transport, deviceIndex) {
  const features = new FeatureTable(transport, deviceIndex);
  const info = await features.get(FEATURE.DEVICE_INFO).catch(() => null);
  if (!info) return null;
  try {
    const res = await transport.request(deviceIndex, info.index, 0x00);
    const h = (a) => Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${h(res.params.slice(1, 5))}:${h(res.params.slice(7, 13))}`;
  } catch {
    return null;
  }
}

/**
 * Collapses indices that resolve to the same physical device. Keeps 0xFF
 * when present (canonical for a directly-attached device), else the lowest slot.
 */
async function dedupeEndpoints(transport, candidates) {
  if (candidates.length <= 1) return candidates;
  const byHardware = new Map();
  let anyIdentified = false;
  for (const index of candidates) {
    const key = await probeHardwareKey(transport, index);
    if (key === null) continue;
    anyIdentified = true;
    if (!byHardware.has(key) || index === 0xff) byHardware.set(key, index);
  }
  if (anyIdentified) return [...byHardware.values()];
  // Nothing identified: if 0xFF answered, the device is almost certainly
  // attached directly and echoing every index.
  return candidates.includes(0xff) ? [0xff] : candidates;
}

/**
 * How a logical device is attached. WebHID doesn't expose the bus, so a
 * directly-attached device is told apart by its product ID: Logitech's
 * Bluetooth products use 0xBxxx.
 */
export function connectionKind(deviceIndex, productId) {
  if (deviceIndex === 0xff) return (productId & 0xf000) === 0xb000 ? 'bluetooth' : 'usb';
  return deviceIndex >= 1 && deviceIndex <= 6 ? 'receiver' : 'unknown';
}
export const CONNECTION_LABEL = { usb: 'USB cable', receiver: 'Wireless receiver', bluetooth: 'Bluetooth', unknown: 'Unknown link' };

class HidppMouse {
  constructor(transport, deviceIndex) {
    this.transport = transport;
    this.deviceIndex = deviceIndex;
    this.features = new FeatureTable(transport, deviceIndex);
    this.identityCache = null;
    this.onboardCache = null;
    this.ledsCache = null;
  }

  get device() { return this.transport.device; }

  async identify() {
    if (this.identityCache) return this.identityCache;
    const { major, minor } = await this.transport.ping(this.deviceIndex);
    const device = this.transport.device;
    let name = device.productName || KNOWN_PRODUCTS[device.productId] || 'Unknown device';
    let typeName = 'Unknown', typeId = -1;
    const nameFeature = await this.features.get(FEATURE.DEVICE_NAME);
    if (nameFeature) {
      try {
        const r = await readDeviceName(this.transport, this.deviceIndex, nameFeature.index);
        if (r.name) name = r.name;
        typeName = r.type;
        typeId = r.typeId;
      } catch { /* keep the descriptor-derived name */ }
    }
    let info = null;
    const infoFeature = await this.features.get(FEATURE.DEVICE_INFO);
    if (infoFeature) {
      try { info = await readDeviceInfo(this.transport, this.deviceIndex, infoFeature.index); } catch { /* optional */ }
    }
    this.identityCache = {
      key: `${device.vendorId}:${device.productId}:${this.deviceIndex}`,
      deviceIndex: this.deviceIndex, name, typeName, typeId,
      vendorId: device.vendorId, productId: device.productId,
      protocol: `${major}.${minor}`,
      connection: connectionKind(this.deviceIndex, device.productId),
      unitId: info?.unitId ?? '', modelId: info?.modelId ?? '',
      firmware: formatFirmware(info?.mainFirmware ?? null),
    };
    return this.identityCache;
  }

  /** Identity, battery, DPI and report rate in one pass; partial failures become warnings. */
  async snapshot() {
    const warnings = [];
    const identity = await this.identify();
    const soft = (what) => (e) => { warnings.push(`${what} unavailable: ${e.message}`); return null; };
    const battery = await readBattery(this.transport, this.deviceIndex, this.features).catch(soft('Battery'));
    const dpi = await this.readDpi().catch(soft('DPI'));
    const reportRate = await this.readReportRate().catch(soft('Report rate'));
    return { identity, battery, dpi, reportRate, warnings, readAt: Date.now() };
  }

  async readDpi() {
    const f = await this.features.require(FEATURE.ADJUSTABLE_DPI);
    const capability = await readDpiCapability(this.transport, this.deviceIndex, f.index);
    const state = await readDpi(this.transport, this.deviceIndex, f.index);
    return { capability, current: state.current, default: state.default };
  }

  /** Applies a DPI value, snapped to what the sensor supports; returns what the sensor holds. */
  async setDpi(dpi) {
    const f = await this.features.require(FEATURE.ADJUSTABLE_DPI);
    const capability = await readDpiCapability(this.transport, this.deviceIndex, f.index);
    return writeDpi(this.transport, this.deviceIndex, f.index, snapDpi(capability, dpi));
  }

  async readReportRate() {
    const extended = await this.features.get(FEATURE.EXTENDED_REPORT_RATE);
    if (extended) {
      const r = await readExtendedReportRate(this.transport, this.deviceIndex, extended.index);
      if (r.rates.length > 0) return { ...r, extended: true };
    }
    const standard = await this.features.require(FEATURE.REPORT_RATE);
    return { ...(await readReportRate(this.transport, this.deviceIndex, standard.index)), extended: false };
  }

  /** Applies a report rate and returns what the device reports afterwards. */
  async setReportRate(hz) {
    const extended = await this.features.get(FEATURE.EXTENDED_REPORT_RATE);
    if (extended) {
      const cap = await readExtendedReportRate(this.transport, this.deviceIndex, extended.index);
      if (cap.rates.includes(hz)) {
        await writeExtendedReportRate(this.transport, this.deviceIndex, extended.index, hz);
        return (await readExtendedReportRate(this.transport, this.deviceIndex, extended.index)).current;
      }
    }
    const standard = await this.features.require(FEATURE.REPORT_RATE);
    await writeReportRate(this.transport, this.deviceIndex, standard.index, hz);
    return (await readReportRate(this.transport, this.deviceIndex, standard.index)).current;
  }

  async lighting() {
    if (this.ledsCache) return this.ledsCache;
    const f = await this.features.require(FEATURE.COLOR_LED_EFFECTS);
    return (this.ledsCache = new ColorLedEffects(this.transport, this.deviceIndex, f.index));
  }

  /** Null when the device has no controllable lighting. */
  async readLighting() {
    if (!(await this.features.get(FEATURE.COLOR_LED_EFFECTS))) return null;
    return (await this.lighting()).zones();
  }

  async onboardProfiles() {
    if (this.onboardCache) return this.onboardCache;
    const f = await this.features.require(FEATURE.ONBOARD_PROFILES);
    return (this.onboardCache = new OnboardProfiles(this.transport, this.deviceIndex, f.index));
  }

  /** Null when the device has no onboard memory. */
  async readOnboard() {
    if (!(await this.features.get(FEATURE.ONBOARD_PROFILES))) return null;
    const onboard = await this.onboardProfiles();
    const info = await onboard.info();
    const mode = await onboard.getMode().catch(() => 0);
    const currentProfile = await onboard.getCurrentProfile().catch(() => -1);
    const directory = await onboard.readDirectory(info.sectorSize);
    const profiles = [];
    for (const entry of directory) {
      const raw = await onboard.readSector(entry.sectorId, info.sectorSize);
      profiles.push(decodeProfile(entry.slot, entry.sectorId, raw, entry.enabled));
    }
    return { info, mode, currentProfile, profiles };
  }
}

/** A physical HIDDevice plus every logical mouse behind it. */
class MouseConnection {
  constructor(device) {
    this.transport = new HidppTransport(device);
    this.mice = [];
  }
  get device() { return this.transport.device; }
  async connect() {
    await this.transport.open();
    const endpoints = await dedupeEndpoints(this.transport, await discoverEndpoints(this.transport));
    this.mice = endpoints.map((index) => new HidppMouse(this.transport, index));
    return this.mice;
  }
  async disconnect() {
    this.mice = [];
    await this.transport.close();
  }
}

// -- WebHID entry points

const isWebHidSupported = () => typeof navigator !== 'undefined' && 'hid' in navigator && !!navigator.hid;

/** True when a HIDDevice exposes an endpoint that could speak HID++. */
const looksLikeHidpp = (device) => new HidppTransport(device).isHidpp;

// -- session

const errText = (e) => (e instanceof Error ? e.message : String(e));

/**
 * Everything the Mouse panel shows: status, the connected mice, the selected
 * one's snapshot, its onboard profiles and lighting zones. `onChange` fires
 * after every state change; the panel re-renders from the fields.
 *   status: 'unsupported' | 'idle' | 'connecting' | 'ready' | 'error'
 */
export class MouseSession {
  constructor({ hid = isWebHidSupported() ? navigator.hid : null } = {}) {
    this.hid = hid;
    this.status = hid ? 'idle' : 'unsupported';
    this.error = null;
    this.notice = null;
    this.devices = []; // [{ id, connection, mouse, identity }]
    this.selectedId = null;
    this.snapshot = null;
    this.onboard = undefined; // undefined: not read yet; null: no onboard memory
    this.zones = undefined; // same for lighting
    this.busy = false;
    this.onChange = null;
    this.connections = new Map();
    this.inFlight = this.onboardReq = this.zonesReq = null;
    if (hid) {
      hid.addEventListener?.('disconnect', (e) => this.dropDevice(e.device));
      // a mouse granted earlier, plugged back in (or its receiver woken)
      hid.addEventListener?.('connect', (e) => { if (looksLikeHidpp(e.device)) this.adopt([e.device], { quiet: true }); });
    }
  }

  get selected() { return this.devices.find((d) => d.id === this.selectedId) ?? null; }

  emit() { this.onChange?.(this); }

  /** Reconnects to devices the user already granted (no chooser needed). */
  async restore() {
    if (!this.hid || this.devices.length) return;
    let granted = [];
    try { granted = await this.hid.getDevices(); } catch { /* blocked by policy */ }
    const devices = granted.filter((d) => d.vendorId === LOGITECH_VID && looksLikeHidpp(d));
    if (devices.length) await this.adopt(devices, { quiet: true });
  }

  /** Opens the browser's device chooser. Must run inside a user gesture. */
  async connect() {
    if (!this.hid) return;
    this.error = null;
    this.notice = null;
    let devices;
    try {
      devices = await this.hid.requestDevice({ filters: [{ vendorId: LOGITECH_VID }] });
    } catch (e) {
      this.fail(e);
      return;
    }
    if (!devices?.length) return; // chooser dismissed
    const usable = devices.filter(looksLikeHidpp);
    if (!usable.length) {
      this.fail(new Error('That device has no HID++ interface, so it can’t be set up here. Pick the entry for your mouse or its receiver.'));
      return;
    }
    await this.adopt(usable);
  }

  async disconnectAll() {
    for (const c of this.connections.values()) await c.disconnect().catch(() => {});
    this.connections.clear();
    this.devices = [];
    this.selectedId = null;
    this.snapshot = null;
    this.onboard = undefined;
    this.zones = undefined;
    this.error = null;
    this.notice = null;
    this.status = this.hid ? 'idle' : 'unsupported';
    this.emit();
  }

  async select(id) {
    if (this.selectedId === id) return;
    this.selectedId = id;
    this.snapshot = null;
    this.onboard = undefined;
    this.zones = undefined;
    this.emit();
    await this.refresh();
  }

  /** Re-reads the selected mouse; concurrent callers share one read. */
  refresh() {
    this.inFlight ??= this.readDevice().finally(() => { this.inFlight = null; });
    return this.inFlight;
  }

  async readDevice() {
    const entry = this.selected;
    if (!entry) return;
    try {
      this.snapshot = await entry.mouse.snapshot();
      this.status = 'ready';
      this.error = null;
    } catch (e) {
      this.fail(e);
    }
    this.emit();
  }

  /** Onboard profiles (slow: ~16 round trips per profile), read after the snapshot. */
  loadOnboard(force = false) {
    if (!this.selected || (this.onboard !== undefined && !force)) return Promise.resolve();
    this.onboardReq ??= this.readOnboard().finally(() => { this.onboardReq = null; });
    return this.onboardReq;
  }

  async readOnboard() {
    const entry = this.selected;
    try {
      const onboard = await entry.mouse.readOnboard();
      if (entry !== this.selected) return; // (another mouse was picked meanwhile)
      this.onboard = onboard;
    } catch (e) {
      this.onboard = null;
      this.snapshot?.warnings.push(`Onboard profiles unavailable: ${errText(e)}`);
    }
    this.emit();
  }

  loadLighting() {
    if (!this.selected || this.zones !== undefined) return Promise.resolve();
    this.zonesReq ??= this.readLighting().finally(() => { this.zonesReq = null; });
    return this.zonesReq;
  }

  async readLighting() {
    const entry = this.selected;
    try {
      const zones = (await entry.mouse.readLighting()) ?? null;
      if (entry !== this.selected) return;
      this.zones = zones;
    } catch (e) {
      this.zones = null;
      this.snapshot?.warnings.push(`Lighting unavailable: ${errText(e)}`);
    }
    this.emit();
  }

  // a write: one at a time, the result read back from the mouse
  async write(fn) {
    const entry = this.selected;
    if (!entry || this.busy) return null;
    this.busy = true;
    this.error = null;
    this.notice = null;
    this.emit();
    try {
      return await fn(entry.mouse);
    } catch (e) {
      this.error = errText(e);
      return null;
    } finally {
      this.busy = false;
      this.emit();
    }
  }

  async setDpi(dpi) {
    const actual = await this.write((m) => m.setDpi(Math.round(dpi)));
    if (actual != null && this.snapshot?.dpi) {
      this.snapshot.dpi.current = actual;
      this.notice = `DPI set to ${actual}.`;
      this.emit();
    }
    return actual;
  }

  async setReportRate(hz) {
    const actual = await this.write((m) => m.setReportRate(hz));
    if (actual != null && this.snapshot?.reportRate) {
      this.snapshot.reportRate.current = actual;
      this.notice = `Report rate set to ${actual} Hz.`;
      this.emit();
    }
    return actual;
  }

  /** Switches the active onboard profile (a runtime command, not a flash write). */
  async activateProfile(slot) {
    const ok = await this.write(async (m) => { await (await m.onboardProfiles()).setCurrentProfile(slot); return true; });
    if (ok) {
      this.notice = `Profile ${slot + 1} active.`;
      if (this.onboard) this.onboard.currentProfile = slot;
      await this.refresh(); // its DPI and report rate now apply
    }
  }

  /** Onboard mode on (the mouse runs its stored profiles) or off (host mode). */
  async setOnboardMode(on) {
    const mode = on ? ONBOARD_MODE.ONBOARD : ONBOARD_MODE.HOST;
    const ok = await this.write(async (m) => { await (await m.onboardProfiles()).setMode(mode); return true; });
    if (ok) {
      this.notice = on ? 'Onboard mode: the mouse runs its stored profiles.' : 'Host mode: live settings stay until the mouse is power-cycled.';
      await this.loadOnboard(true);
      await this.refresh();
    }
  }

  /** Lighting, volatile: a static colour ('#rrggbb') or off. */
  async setZone(zoneIndex, color) {
    const zone = this.zones?.find((z) => z.index === zoneIndex);
    if (!zone) return;
    const effect = zone.effects.find((e) => e.id === (color ? EFFECT.FIXED : EFFECT.OFF));
    if (!effect) { this.error = `This zone has no ${color ? 'static colour' : 'off'} effect.`; this.emit(); return; }
    const ok = await this.write(async (m) => {
      await (await m.lighting()).setZoneEffect(zone.index, effect, { color: color ? hexToRgb(color) : { r: 0, g: 0, b: 0 }, periodMs: 0, brightness: 100 });
      return true;
    });
    if (ok) { this.notice = `${zone.locationName}: ${color ? 'static colour' : 'off'}.`; this.emit(); }
  }

  // -- internals

  async adopt(devices, { quiet = false } = {}) {
    this.status = 'connecting';
    this.emit();
    const entries = [...this.devices];
    for (const device of devices) {
      if (this.connections.has(device)) continue;
      const connection = new MouseConnection(device);
      try {
        const mice = await connection.connect();
        if (!mice.length) { await connection.disconnect().catch(() => {}); continue; }
        this.connections.set(device, connection);
        for (const mouse of mice) {
          const identity = await mouse.identify();
          if (identity.typeId === 7) continue; // the receiver itself
          entries.push({ id: identity.key, connection, mouse, identity });
        }
      } catch (e) {
        await connection.disconnect().catch(() => {});
        if (!quiet) this.error = errText(e);
      }
    }
    this.devices = entries;
    if (!this.devices.length) {
      this.status = quiet && !this.error ? 'idle' : 'error';
      if (!quiet) this.error ??= 'Connected, but no mouse answered. A wireless mouse may be switched off or asleep: move it and try again.';
      this.emit();
      return;
    }
    if (!this.selectedId || !this.devices.some((d) => d.id === this.selectedId)) {
      this.selectedId = this.devices[0].id;
      this.snapshot = null;
      this.onboard = undefined;
      this.zones = undefined;
    }
    await this.refresh();
  }

  dropDevice(device) {
    const connection = this.connections.get(device);
    if (!connection) return;
    this.connections.delete(device);
    connection.transport.failPending(new Error('Device disconnected'));
    this.devices = this.devices.filter((d) => d.connection !== connection);
    if (!this.devices.some((d) => d.id === this.selectedId)) {
      this.selectedId = this.devices[0]?.id ?? null;
      this.snapshot = null;
      this.onboard = undefined;
      this.zones = undefined;
      if (this.selectedId) this.refresh(); else this.status = 'idle';
    }
    this.notice = 'Mouse disconnected.';
    this.emit();
  }

  fail(e) {
    this.error = errText(e);
    if (!this.devices.length) this.status = 'error';
    this.emit();
  }
}
