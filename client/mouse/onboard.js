// Feature 0x8100 — Onboard Profiles: read the profiles stored in the mouse's
// own flash, show which one is active, and switch between them. Ported from
// musin/struks (src/lib/hidpp/onboard.ts).
//
// Beastwars deliberately does NOT write flash: the sector-write path of the
// source project is left out. Switching the active profile and the onboard /
// host mode are runtime commands, not flash writes. `patchProfile` (pure, used
// by the tests) is kept so the decoding can be checked against a round trip.

import { FeatureClient, u16be } from './hidpp.js';

export const ONBOARD_MODE = {
  /** Device runs from its own flash profiles. */
  ONBOARD: 0x01,
  /** Device defers to host software. */
  HOST: 0x02,
};

/** Byte offsets inside a 256-byte profile sector (profile format 1-3). */
export const PROFILE_OFFSET = {
  REPORT_RATE: 0x00,
  DEFAULT_DPI_INDEX: 0x01,
  SHIFT_DPI_INDEX: 0x02,
  DPI_TABLE: 0x03,
  COLOR: 0x0d,
  POWER_MODE: 0x10,
  ANGLE_SNAPPING: 0x11,
  POWERSAVE_TIMEOUT: 0x1c,
  POWEROFF_TIMEOUT: 0x1e,
  BUTTONS: 0x20,
  ALT_BUTTONS: 0x60,
  NAME: 0xa0,
};
const OFFSET = PROFILE_OFFSET;

/** HID++ transfers onboard memory 16 bytes at a time. */
const READ_CHUNK = 16;
const DPI_SLOTS = 5;
const NAME_CHARS = 16;
const BUTTON_SIZE = 4;
const MAX_BUTTONS = 16;

export class OnboardProfiles extends FeatureClient {
  async info() {
    const res = await this.transport.request(this.deviceIndex, this.featureIndex, 0x00);
    return decodeOnboardInfo(res.params);
  }

  async getMode() {
    const res = await this.transport.request(this.deviceIndex, this.featureIndex, 0x02);
    return res.params[0];
  }

  async setMode(mode) {
    await this.transport.request(this.deviceIndex, this.featureIndex, 0x01, [mode]);
  }

  /**
   * The active profile as a zero-based slot, or -1 when none is active.
   * Firmware reports `[bank, index]` with a one-based index, and 0 means "no
   * onboard profile is driving the device" (host mode).
   */
  async getCurrentProfile() {
    const res = await this.transport.request(this.deviceIndex, this.featureIndex, 0x04);
    const oneBased = res.params[1];
    return oneBased === 0 ? -1 : oneBased - 1;
  }

  /**
   * Activates a profile. Verified against a G Pro Wireless in the source
   * project: the index is one-based (0 is rejected), the device must be in
   * onboard mode, and the target profile must be enabled in the directory.
   */
  async setCurrentProfile(slot) {
    const mode = await this.getMode().catch(() => ONBOARD_MODE.ONBOARD);
    if (mode !== ONBOARD_MODE.ONBOARD) {
      throw new Error('The mouse is in host mode, so its onboard profiles are inactive. Switch it to onboard mode first (Logitech G HUB forces host mode while it runs).');
    }
    await this.transport.request(this.deviceIndex, this.featureIndex, 0x03, [0x00, slot + 1]);
  }

  /**
   * Reads an entire sector, 16 bytes per round trip. Sector sizes are not
   * always a multiple of 16 (the G Pro Wireless reports 255) and the firmware
   * rejects a read that crosses the end, so the final chunk is re-anchored to
   * finish exactly at `size`.
   */
  async readSector(sectorId, size) {
    const out = new Uint8Array(size);
    for (const start of sectorReadOffsets(size)) {
      const res = await this.transport.request(this.deviceIndex, this.featureIndex, 0x05,
        [(sectorId >> 8) & 0xff, sectorId & 0xff, (start >> 8) & 0xff, start & 0xff]);
      out.set(res.params.slice(0, Math.min(READ_CHUNK, size - start)), start);
    }
    return out;
  }

  /** Sector 0 is a table of which sector holds each profile. */
  async readDirectory(sectorSize) {
    return decodeDirectory(await this.readSector(0x0000, sectorSize));
  }
}

/** The start offsets readSector asks for: 16-byte steps, the last one ending at `size`. */
export function sectorReadOffsets(size) {
  const lastStart = Math.max(0, size - READ_CHUNK);
  const out = [];
  for (let offset = 0; offset < size; offset += READ_CHUNK) out.push(Math.min(offset, lastStart));
  return out;
}

function decodeOnboardInfo(p) {
  return {
    memoryModelId: p[0], profileFormatId: p[1], macroFormatId: p[2], profileCount: p[3],
    profileCountOOB: p[4], buttonCount: p[5], sectorCount: p[6], sectorSize: u16be(p, 7),
    mechanicalLayout: p[9], variousInfo: p[10],
  };
}

/** Directory entries: [sectorHi, sectorLo, enabled, _] per slot, ended by 0xFFFF or 0x0000. */
export function decodeDirectory(raw) {
  const entries = [];
  for (let slot = 0; ; slot++) {
    const at = slot * 4;
    if (at + 4 > raw.length) break;
    const sectorId = u16be(raw, at);
    if (sectorId === 0xffff || sectorId === 0x0000) break;
    entries.push({ slot, sectorId, enabled: raw[at + 2] !== 0, raw: raw.slice(at, at + 4) });
  }
  return entries;
}

// -- decoding

export function decodeProfile(slot, sectorId, raw, enabled = true) {
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const dpiTable = [];
  // The DPI table is little-endian, unlike the big-endian HID++ header.
  for (let i = 0; i < DPI_SLOTS; i++) dpiTable.push(view.getUint16(OFFSET.DPI_TABLE + i * 2, true));
  let name = '';
  for (let i = 0; i < NAME_CHARS; i++) {
    const code = view.getUint16(OFFSET.NAME + i * 2, true);
    if (code === 0x0000 || code === 0xffff) break;
    name += String.fromCharCode(code);
  }
  const buttons = [];
  for (let i = 0; i < MAX_BUTTONS; i++) {
    const at = OFFSET.BUTTONS + i * BUTTON_SIZE;
    buttons.push(decodeButton(i, raw.slice(at, at + BUTTON_SIZE)));
  }
  const reportRateMs = raw[OFFSET.REPORT_RATE];
  const storedCrc = view.getUint16(raw.length - 2, false);
  const computedCrc = crc16ccitt(raw.subarray(0, raw.length - 2));
  return {
    slot, sectorId, enabled, raw,
    name: name.trim(),
    reportRateHz: reportRateMs > 0 ? Math.round(1000 / reportRateMs) : 0,
    defaultDpiIndex: raw[OFFSET.DEFAULT_DPI_INDEX],
    shiftDpiIndex: raw[OFFSET.SHIFT_DPI_INDEX],
    dpiTable,
    color: { r: raw[OFFSET.COLOR], g: raw[OFFSET.COLOR + 1], b: raw[OFFSET.COLOR + 2] },
    angleSnapping: raw[OFFSET.ANGLE_SNAPPING] !== 0,
    powersaveTimeoutSec: view.getUint16(OFFSET.POWERSAVE_TIMEOUT, false),
    poweroffTimeoutMin: view.getUint16(OFFSET.POWEROFF_TIMEOUT, false),
    buttons,
    crc: { stored: storedCrc, computed: computedCrc, valid: storedCrc === computedCrc },
  };
}

/** Usable DPI stages of a profile: 0 and 0xFFFF mark empty slots. */
export function dpiStages(profile) {
  return profile.dpiTable.map((dpi, i) => ({ i, dpi })).filter((s) => s.dpi > 0 && s.dpi < 0xffff);
}

/** Standard HID mouse button order for the low bits of a mouse binding mask. */
const MOUSE_BUTTONS = ['Left click', 'Right click', 'Middle click', 'Back', 'Forward', 'Button 6', 'Button 7', 'Button 8'];

/** Special-action IDs (libratbag's widely-agreed values). */
const SPECIAL_ACTIONS = {
  0x01: 'Wheel left', 0x02: 'Wheel right', 0x03: 'DPI shift (hold)', 0x04: 'DPI default', 0x05: 'DPI up',
  0x06: 'DPI down', 0x07: 'DPI cycle', 0x08: 'Profile cycle up', 0x09: 'Profile cycle down', 0x0a: 'Profile switch',
  0x0b: 'Mode switch', 0x0c: 'Battery indicator',
};

export function decodeButton(index, raw) {
  const [type, subtype, a, b] = raw;
  if (type === 0xff) return { index, raw, kind: 'disabled', description: 'Disabled' };
  if (type === 0x80) {
    if (subtype === 0x01) {
      const mask = (a << 8) | b;
      const names = MOUSE_BUTTONS.filter((_, bit) => mask & (1 << bit));
      return { index, raw, kind: 'mouse', mouseMask: mask, description: names.length ? names.join(' + ') : `Mouse mask 0x${mask.toString(16)}` };
    }
    if (subtype === 0x02) return { index, raw, kind: 'keyboard', key: { modifiers: a, usage: b }, description: describeKey(a, b) };
    if (subtype === 0x03) return { index, raw, kind: 'consumer', description: `Media control 0x${((a << 8) | b).toString(16)}` };
  }
  if (type === 0x90) return { index, raw, kind: 'special', description: SPECIAL_ACTIONS[subtype] ?? `Special action 0x${subtype.toString(16)}` };
  if (type === 0x00 && (subtype !== 0x00 || a !== 0x00 || b !== 0x00)) {
    return { index, raw, kind: 'macro', description: `Macro @ page ${subtype}, offset ${(a << 8) | b}` };
  }
  return { index, raw, kind: 'unknown', description: 'Unassigned' };
}

/** Minimal HID usage table covering the keys people actually bind. */
const KEY_NAMES = {
  0x04: 'A', 0x05: 'B', 0x06: 'C', 0x07: 'D', 0x08: 'E', 0x09: 'F', 0x0a: 'G', 0x0b: 'H', 0x0c: 'I', 0x0d: 'J',
  0x0e: 'K', 0x0f: 'L', 0x10: 'M', 0x11: 'N', 0x12: 'O', 0x13: 'P', 0x14: 'Q', 0x15: 'R', 0x16: 'S', 0x17: 'T',
  0x18: 'U', 0x19: 'V', 0x1a: 'W', 0x1b: 'X', 0x1c: 'Y', 0x1d: 'Z',
  0x1e: '1', 0x1f: '2', 0x20: '3', 0x21: '4', 0x22: '5', 0x23: '6', 0x24: '7', 0x25: '8', 0x26: '9', 0x27: '0',
  0x28: 'Enter', 0x29: 'Escape', 0x2a: 'Backspace', 0x2b: 'Tab', 0x2c: 'Space',
  0x3a: 'F1', 0x3b: 'F2', 0x3c: 'F3', 0x3d: 'F4', 0x3e: 'F5', 0x3f: 'F6', 0x40: 'F7', 0x41: 'F8', 0x42: 'F9',
  0x43: 'F10', 0x44: 'F11', 0x45: 'F12',
};
const MODIFIER_NAMES = ['Ctrl', 'Shift', 'Alt', 'Super', 'R-Ctrl', 'R-Shift', 'R-Alt', 'R-Super'];

function describeKey(modifiers, usage) {
  const mods = MODIFIER_NAMES.filter((_, bit) => modifiers & (1 << bit));
  const key = KEY_NAMES[usage] ?? `Key 0x${usage.toString(16).padStart(2, '0')}`;
  return [...mods, key].join(' + ');
}

// -- patching (pure; nothing here touches a device)

/**
 * Applies a patch ({ reportRateHz, dpiTable, defaultDpiIndex, shiftDpiIndex,
 * angleSnapping, name, color, buttons }) to a sector, returning a new buffer.
 * Only the requested fields are touched; the CRC is recomputed at the end.
 */
export function patchProfile(original, patch) {
  const out = new Uint8Array(original);
  const view = new DataView(out.buffer);
  if (patch.reportRateHz !== undefined) out[OFFSET.REPORT_RATE] = Math.max(1, Math.round(1000 / patch.reportRateHz));
  if (patch.dpiTable) {
    for (let i = 0; i < DPI_SLOTS; i++) {
      const value = patch.dpiTable[i];
      if (value !== undefined) view.setUint16(OFFSET.DPI_TABLE + i * 2, value, true);
    }
  }
  if (patch.defaultDpiIndex !== undefined) out[OFFSET.DEFAULT_DPI_INDEX] = clampIndex(patch.defaultDpiIndex);
  if (patch.shiftDpiIndex !== undefined) out[OFFSET.SHIFT_DPI_INDEX] = clampIndex(patch.shiftDpiIndex);
  if (patch.angleSnapping !== undefined) out[OFFSET.ANGLE_SNAPPING] = patch.angleSnapping ? 1 : 0;
  if (patch.color) {
    out[OFFSET.COLOR] = patch.color.r & 0xff;
    out[OFFSET.COLOR + 1] = patch.color.g & 0xff;
    out[OFFSET.COLOR + 2] = patch.color.b & 0xff;
  }
  if (patch.name !== undefined) {
    for (let i = 0; i < NAME_CHARS; i++) view.setUint16(OFFSET.NAME + i * 2, i < patch.name.length ? patch.name.charCodeAt(i) : 0x0000, true);
  }
  if (patch.buttons) {
    for (const { index, raw } of patch.buttons) {
      if (index < 0 || index >= MAX_BUTTONS || raw.length !== BUTTON_SIZE) continue;
      out.set(raw, OFFSET.BUTTONS + index * BUTTON_SIZE);
    }
  }
  view.setUint16(out.length - 2, crc16ccitt(out.subarray(0, out.length - 2)), false);
  return out;
}

function clampIndex(value) { return Math.min(DPI_SLOTS - 1, Math.max(0, Math.round(value))); }

/** Encodes a plain mouse-button binding. */
export function mouseBinding(buttonBit) {
  const mask = 1 << buttonBit;
  return new Uint8Array([0x80, 0x01, (mask >> 8) & 0xff, mask & 0xff]);
}
/** Encodes a keyboard binding from a HID usage code and modifier bitmask. */
export function keyBinding(usage, modifiers = 0) { return new Uint8Array([0x80, 0x02, modifiers & 0xff, usage & 0xff]); }
/** Encodes one of the device's built-in special actions. */
export function specialBinding(action) { return new Uint8Array([0x90, action & 0xff, 0x00, 0x00]); }
export const DISABLED_BINDING = new Uint8Array([0xff, 0xff, 0xff, 0xff]);

/**
 * CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF). Logitech stores this
 * big-endian in the last two bytes of each profile sector.
 */
export function crc16ccitt(data) {
  let crc = 0xffff;
  for (const byte of data) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc & 0xffff;
}
