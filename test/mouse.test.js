// Mouse panel (client/mouse/*): the HID++ 2.0 code ported from musin/struks.
// The pure-function tests are ported from its vitest suite
// (features.test.ts, onboard.test.ts, leds.test.ts); the session tests run
// the real transport against a simulated mouse (fixtures/fakehid.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeDpiList, snapDpi, voltageToPercent, decodeReportRateBitmap, decodeExtendedRateBitmap, decodeFirmwareEntry, formatFirmware, decodeUnifiedBattery } from '../client/mouse/features.js';
import { DISABLED_BINDING, PROFILE_OFFSET, crc16ccitt, decodeButton, decodeProfile, keyBinding, mouseBinding, patchProfile, specialBinding, sectorReadOffsets, decodeDirectory, dpiStages } from '../client/mouse/onboard.js';
import { EFFECT, PERSISTENCE, encodeEffectParams, hexToRgb, rgbToHex } from '../client/mouse/leds.js';
import { parseReport } from '../client/mouse/hidpp.js';
import { MouseSession, connectionKind } from '../client/mouse/device.js';
import { eDpi, cmPer360, inPer360 } from '../client/mouse/sens.js';
import { makeFakeMouse, makeFakeHid } from './fixtures/fakehid.js';

// ---------------------------------------------------------------- features

test('decodeDpiList: the compressed range the G Pro Wireless reports', () => {
  // captured from hardware: 0x0064, 0xE032, 0x6400 -> 100..25600 step 50
  const c = decodeDpiList(0, [0x0064, 0xe032, 0x6400, 0, 0, 0, 0]);
  assert.equal(c.kind, 'range');
  assert.equal(c.min, 100);
  assert.equal(c.max, 25600);
  assert.equal(c.step, 50);
});

test('decodeDpiList: an explicit list, sorted; a high value is not a range marker', () => {
  const c = decodeDpiList(0, [800, 1600, 3200, 0, 0]);
  assert.equal(c.kind, 'list');
  assert.deepEqual(c.values, [800, 1600, 3200]);
  assert.equal(c.min, 800);
  assert.equal(c.max, 3200);
  assert.deepEqual(decodeDpiList(0, [3200, 800, 1600]).values, [800, 1600, 3200]);
  assert.equal(decodeDpiList(0, [400, 16000]).kind, 'list'); // 16000 is 0x3E80; only 0xExxx marks a step
});

test('snapDpi: steps, limits and discrete lists', () => {
  const range = decodeDpiList(0, [0x0064, 0xe032, 0x6400]);
  assert.equal(snapDpi(range, 800), 800);
  assert.equal(snapDpi(range, 815), 800);
  assert.equal(snapDpi(range, 830), 850);
  assert.equal(snapDpi(range, 10), 100);
  assert.equal(snapDpi(range, 99999), 25600);
  const list = decodeDpiList(0, [400, 800, 1600, 3200]);
  assert.equal(snapDpi(list, 900), 800);
  assert.equal(snapDpi(list, 1500), 1600);
  assert.equal(snapDpi(list, 99999), 3200);
});

test('voltageToPercent: curve points, interpolation, monotonic, floors', () => {
  assert.equal(voltageToPercent(4210), 100);
  assert.equal(voltageToPercent(4186), 100);
  assert.equal(voltageToPercent(3989), 80);
  assert.equal(voltageToPercent(3811), 50);
  assert.equal(voltageToPercent(3671), 10);
  const mid = voltageToPercent(4028);
  assert.ok(mid > 80 && mid < 90);
  let prev = 101;
  for (let mv = 4250; mv >= 3450; mv -= 10) {
    const p = voltageToPercent(mv);
    assert.ok(p <= prev);
    prev = p;
  }
  assert.equal(voltageToPercent(3000), 0);
});

test('report rate bitmaps (0x8060 intervals, 0x8061 rate list)', () => {
  assert.deepEqual(decodeReportRateBitmap(0x8b), [125, 250, 500, 1000]); // 8, 4, 2, 1 ms
  assert.deepEqual(decodeExtendedRateBitmap(0b0011111), [125, 250, 500, 1000, 2000]);
});

test('firmware and unified battery decoding', () => {
  const fw = decodeFirmwareEntry(0, [0, 0x52, 0x51, 0x52, 0x22, 0x01, 0x00, 0x17, 1]);
  assert.equal(formatFirmware(fw), 'RQR 22.01.B0017');
  assert.equal(fw.active, true);
  assert.equal(formatFirmware(null), 'Unknown');
  const b = decodeUnifiedBattery([76, 0b0100, 2]);
  assert.equal(b.percent, 76);
  assert.equal(b.level, 'Good');
  assert.equal(b.charging, true);
});

test('parseReport: replies and both error formats', () => {
  const r = parseReport(0x11, new Uint8Array([0xff, 0x05, 0x23, 9, 8]));
  assert.deepEqual([r.deviceIndex, r.featureIndex, r.functionId, r.softwareId, r.error], [0xff, 5, 2, 3, undefined]);
  assert.deepEqual([...r.params], [9, 8]);
  const e2 = parseReport(0x11, new Uint8Array([0xff, 0xff, 0x05, 0x23, 0x02]));
  assert.deepEqual(e2.error, { kind: 'v2', code: 2 });
  assert.equal(e2.featureIndex, 5);
  const e1 = parseReport(0x10, new Uint8Array([0x01, 0x8f, 0x00, 0x13, 0x08]));
  assert.deepEqual(e1.error, { kind: 'v1', code: 8 });
});

// ---------------------------------------------------------------- onboard

const SECTOR_SIZE = 255; // the G Pro Wireless's sector size: deliberately not a power of two

function buildSector() {
  const raw = new Uint8Array(SECTOR_SIZE).fill(0xff);
  const view = new DataView(raw.buffer);
  raw[PROFILE_OFFSET.REPORT_RATE] = 1;
  raw[PROFILE_OFFSET.DEFAULT_DPI_INDEX] = 1;
  raw[PROFILE_OFFSET.SHIFT_DPI_INDEX] = 0;
  [400, 800, 1600, 3200, 6400].forEach((dpi, i) => view.setUint16(PROFILE_OFFSET.DPI_TABLE + i * 2, dpi, true));
  raw[PROFILE_OFFSET.ANGLE_SNAPPING] = 0;
  raw.set([0x11, 0x22, 0x33], PROFILE_OFFSET.COLOR);
  [0, 1, 2, 3, 4].forEach((bit, i) => raw.set(mouseBinding(bit), PROFILE_OFFSET.BUTTONS + i * 4));
  for (let i = 0; i < 16; i++) view.setUint16(PROFILE_OFFSET.NAME + i * 2, 0, true);
  view.setUint16(raw.length - 2, crc16ccitt(raw.subarray(0, raw.length - 2)), false);
  return raw;
}

test('crc16ccitt: check value, valid sector, a flipped byte', () => {
  assert.equal(crc16ccitt(new TextEncoder().encode('123456789')), 0x29b1);
  const p = decodeProfile(0, 1, buildSector());
  assert.equal(p.crc.valid, true);
  assert.equal(p.crc.stored, p.crc.computed);
  const raw = buildSector();
  raw[0x40] ^= 0x01;
  assert.equal(decodeProfile(0, 1, raw).crc.valid, false);
});

test('decodeProfile: the fields the G Pro Wireless reports, factory buttons', () => {
  const p = decodeProfile(4, 5, buildSector());
  assert.equal(p.slot, 4);
  assert.equal(p.sectorId, 5);
  assert.equal(p.reportRateHz, 1000);
  assert.equal(p.defaultDpiIndex, 1);
  assert.deepEqual(p.dpiTable, [400, 800, 1600, 3200, 6400]);
  assert.deepEqual(p.color, { r: 0x11, g: 0x22, b: 0x33 });
  assert.equal(p.angleSnapping, false);
  assert.equal(p.name, '');
  assert.deepEqual(p.buttons.slice(0, 5).map((b) => b.description), ['Left click', 'Right click', 'Middle click', 'Back', 'Forward']);
  assert.deepEqual(dpiStages(p).map((s) => s.dpi), [400, 800, 1600, 3200, 6400]);
});

test('decodeButton: mouse, keyboard, special, disabled, unknown special', () => {
  assert.equal(decodeButton(0, mouseBinding(2)).kind, 'mouse');
  assert.equal(decodeButton(0, mouseBinding(2)).description, 'Middle click');
  const key = decodeButton(1, keyBinding(0x06, 0b0000_0001));
  assert.equal(key.kind, 'keyboard');
  assert.equal(key.description, 'Ctrl + C');
  assert.equal(decodeButton(2, specialBinding(0x03)).description, 'DPI shift (hold)');
  assert.equal(decodeButton(3, DISABLED_BINDING).kind, 'disabled');
  assert.equal(decodeButton(0, specialBinding(0x7e)).description, 'Special action 0x7e');
});

test('patchProfile: only the requested bytes plus the CRC; original untouched', () => {
  const original = buildSector();
  const copy = new Uint8Array(original);
  const patched = patchProfile(original, { name: 'ABC' });
  const diff = [];
  for (let i = 0; i < original.length; i++) if (original[i] !== patched[i]) diff.push(i);
  const nameRange = diff.filter((i) => i >= PROFILE_OFFSET.NAME && i < PROFILE_OFFSET.NAME + 32);
  const crcRange = diff.filter((i) => i >= original.length - 2);
  assert.equal(nameRange.length + crcRange.length, diff.length);
  assert.deepEqual(crcRange, [253, 254]);
  patchProfile(original, { reportRateHz: 125, name: 'X' });
  assert.deepEqual(original, copy);
});

test('patchProfile: CRC stays valid, names round-trip, indices clamp, buttons land right', () => {
  const p = decodeProfile(0, 1, patchProfile(buildSector(), { reportRateHz: 500, dpiTable: [100, 200, 300, 400, 500], defaultDpiIndex: 3, angleSnapping: true }));
  assert.equal(p.crc.valid, true);
  assert.equal(p.reportRateHz, 500);
  assert.deepEqual(p.dpiTable, [100, 200, 300, 400, 500]);
  assert.equal(p.defaultDpiIndex, 3);
  assert.equal(p.angleSnapping, true);
  assert.equal(decodeProfile(0, 1, patchProfile(buildSector(), { name: 'MCTEST' })).name, 'MCTEST');
  const c = decodeProfile(0, 1, patchProfile(buildSector(), { defaultDpiIndex: 99, shiftDpiIndex: -4 }));
  assert.equal(c.defaultDpiIndex, 4);
  assert.equal(c.shiftDpiIndex, 0);
  const b = decodeProfile(0, 1, patchProfile(buildSector(), { buttons: [{ index: 5, raw: specialBinding(0x05) }] }));
  assert.equal(b.buttons[5].description, 'DPI up');
  assert.equal(b.buttons[4].description, 'Forward');
  const original = buildSector();
  const ignored = patchProfile(original, { buttons: [{ index: 99, raw: specialBinding(0x05) }] });
  assert.deepEqual(ignored.subarray(0, 253), original.subarray(0, 253));
});

test('sector reads: 16-byte steps, the last one re-anchored to end at the sector', () => {
  const offs = sectorReadOffsets(255);
  assert.equal(offs.length, 16);
  assert.equal(offs.at(-1), 239);
  assert.deepEqual(sectorReadOffsets(32), [0, 16]);
  const dir = new Uint8Array(16).fill(0xff);
  dir.set([0, 1, 1, 0, 0, 2, 0, 0]);
  assert.deepEqual(decodeDirectory(dir).map((e) => [e.slot, e.sectorId, e.enabled]), [[0, 1, true], [1, 2, false]]);
});

// ---------------------------------------------------------------- leds

const effect = (id, index = 1) => ({ index, id, name: 'test', params: new Uint8Array(10), usesColor: true, usesPeriod: true });
const setting = (o = {}) => ({ zone: 0, effectIndex: 1, color: { r: 255, g: 0, b: 0 }, periodMs: 3000, brightness: 100, ...o });

test('encodeEffectParams: header, persistence, fixed colour as plain RGB + brightness', () => {
  const p = encodeEffectParams(1, effect(EFFECT.FIXED, 2), setting(), PERSISTENCE.PERSISTENT);
  assert.equal(p.length, 13);
  assert.deepEqual([p[0], p[1], p[12]], [1, 2, PERSISTENCE.PERSISTENT]);
  assert.equal(encodeEffectParams(0, effect(EFFECT.FIXED), setting())[12], PERSISTENCE.VOLATILE);
  assert.deepEqual([...encodeEffectParams(0, effect(EFFECT.FIXED), setting({ color: { r: 0, g: 255, b: 0 } })).slice(2, 5)], [0, 255, 0]);
  assert.equal(encodeEffectParams(0, effect(EFFECT.FIXED), setting({ brightness: 42 }))[5], 42);
});

test('encodeEffectParams: breathing, cycling, off', () => {
  const b = encodeEffectParams(0, effect(EFFECT.BREATHING), setting({ color: { r: 1, g: 2, b: 3 }, periodMs: 3000, brightness: 80 }));
  assert.deepEqual([...b.slice(2, 5)], [1, 2, 3]);
  assert.equal((b[5] << 8) | b[6], 3000);
  assert.equal(b[7], 80);
  const c = encodeEffectParams(0, effect(EFFECT.CYCLING), setting({ color: { r: 255, g: 255, b: 255 }, periodMs: 5000, brightness: 60 }));
  assert.deepEqual([...c.slice(2, 7)], [0, 0, 0, 0, 0]);
  assert.equal((c[7] << 8) | c[8], 5000);
  assert.equal(c[9], 60);
  assert.deepEqual([...encodeEffectParams(0, effect(EFFECT.OFF, 0), setting()).slice(2, 12)], Array(10).fill(0));
});

test('encodeEffectParams: clamps instead of wrapping, never emits a byte outside 0-255', () => {
  const p = encodeEffectParams(0, effect(EFFECT.BREATHING), setting({ color: { r: 999, g: -5, b: 300 }, periodMs: 1e9, brightness: 500 }));
  assert.deepEqual([...p.slice(2, 5)], [255, 0, 255]);
  assert.equal((p[5] << 8) | p[6], 0xffff);
  assert.equal(p[7], 100);
  for (const byte of encodeEffectParams(0, effect(EFFECT.BREATHING), setting({ color: { r: NaN, g: Infinity, b: -1 }, periodMs: NaN, brightness: NaN }))) {
    assert.ok(byte >= 0 && byte <= 255);
  }
});

test('colour helpers', () => {
  assert.equal(rgbToHex(hexToRgb('#00a8ff')), '#00a8ff');
  assert.deepEqual(hexToRgb('#ff2d55'), { r: 255, g: 45, b: 85 });
  assert.equal(rgbToHex({ r: 0, g: 10, b: 255 }), '#000aff');
  assert.deepEqual(hexToRgb('34c759'), { r: 52, g: 199, b: 89 });
});

// ---------------------------------------------------------------- game tie-in

test('eDPI and cm/360 (Q3: m_yaw 0.022)', () => {
  assert.equal(eDpi(800, 3), 2400);
  // 800 DPI, sens 3: 360 / (800/2.54 * 0.022 * 3) = 17.32 cm
  assert.ok(Math.abs(cmPer360(800, 3) - 17.318) < 0.01);
  assert.ok(Math.abs(inPer360(800, 3) - 6.818) < 0.01);
  // the same eDPI turns the same distance
  assert.ok(Math.abs(cmPer360(1600, 1.5) - cmPer360(800, 3)) < 1e-9);
  assert.equal(cmPer360(0, 3), null);
  assert.equal(eDpi(800, NaN), null);
});

test('connection kind from the device index and product ID', () => {
  assert.equal(connectionKind(0xff, 0xc088), 'usb');
  assert.equal(connectionKind(0xff, 0xb023), 'bluetooth');
  assert.equal(connectionKind(2, 0xc539), 'receiver');
});

// ---------------------------------------------------------------- session vs a simulated mouse

test('session: connect a wired mouse, read it, set DPI and report rate', async () => {
  const mouse = makeFakeMouse();
  const hid = makeFakeHid({ offer: [mouse] });
  const s = new MouseSession({ hid });
  assert.equal(s.status, 'idle');
  await s.connect();
  assert.equal(s.status, 'ready', s.error);
  assert.equal(s.devices.length, 1, 'the echo on indices 1-6 collapses to one mouse');
  const snap = s.snapshot;
  assert.equal(snap.identity.name, 'PRO Wireless Gaming Mouse');
  assert.equal(snap.identity.connection, 'usb');
  assert.equal(snap.identity.firmware, 'RQR 22.01.B0017');
  assert.equal(snap.battery.percent, 76);
  assert.deepEqual([snap.dpi.capability.min, snap.dpi.capability.max, snap.dpi.capability.step, snap.dpi.current], [100, 25600, 50, 800]);
  assert.deepEqual(snap.reportRate.rates, [125, 250, 500, 1000]);
  assert.equal(snap.reportRate.current, 1000);

  assert.equal(await s.setDpi(1625), 1650, 'snapped to the 50 step and read back');
  assert.equal(mouse.state.dpi, 1650);
  assert.equal(await s.setReportRate(500), 500);
  assert.equal(mouse.state.interval, 2);
});

test('session: onboard profiles read and switched, lighting set, no flash writes', async () => {
  const mouse = makeFakeMouse();
  const s = new MouseSession({ hid: makeFakeHid({ offer: [mouse] }) });
  await s.connect();
  await s.loadOnboard();
  assert.equal(s.onboard.profiles.length, 3);
  assert.deepEqual(s.onboard.profiles.map((p) => [p.name, p.enabled, p.crc.valid]), [['ARENA', true, true], ['DESKTOP', true, true], ['', false, true]]);
  assert.equal(s.onboard.currentProfile, 0);
  await s.activateProfile(1);
  assert.equal(s.error, null);
  assert.equal(mouse.state.current, 1);
  assert.equal(s.snapshot.dpi.current, 2400, 'the new profile’s default stage');
  await s.activateProfile(2);
  assert.match(s.error, /error 2/, 'a disabled profile is refused');

  await s.loadLighting();
  assert.equal(s.zones.length, 2);
  await s.setZone(1, '#ff7a1a');
  assert.deepEqual(mouse.state.zones[1].color, [0xff, 0x7a, 0x1a]);
  await s.setZone(0, null);
  assert.equal(mouse.state.zones[0].effect, 0);
  // onboard feature index 7: functions 6-8 write flash; none were sent
  assert.ok(!mouse.state.log.some(([, , feat, fnsw]) => feat === 7 && (fnsw >> 4) >= 6));
});

test('session: a receiver with its mouse on slot 1; restore and unplug', async () => {
  const rx = makeFakeMouse({ receiver: true });
  const hid = makeFakeHid({ granted: [rx] });
  const s = new MouseSession({ hid });
  await s.restore();
  assert.equal(s.status, 'ready', s.error);
  assert.equal(s.snapshot.identity.connection, 'receiver');
  assert.equal(s.snapshot.identity.deviceIndex, 1);
  hid.unplug(rx);
  assert.equal(s.devices.length, 0);
  assert.equal(s.status, 'idle');
});

test('session: no WebHID, and nothing granted', async () => {
  assert.equal(new MouseSession({ hid: null }).status, 'unsupported');
  const s = new MouseSession({ hid: makeFakeHid() });
  await s.restore();
  assert.equal(s.status, 'idle');
  await s.connect(); // chooser dismissed
  assert.equal(s.status, 'idle');
  assert.equal(s.error, null);
});
