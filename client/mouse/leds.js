// Feature 0x8070 — Colour LED Effects (lighting zones). Ported from
// musin/struks (src/lib/hidpp/leds.ts). Beastwars only offers Static colour
// and Off, written volatile (the saved lighting is left alone).
//
// The device exposes a set of zones, each of which enumerates the effects it
// supports. Effects are addressed by their index within a zone, and carry an
// effect ID plus parameter bytes whose meaning depends on that ID.

import { FeatureClient, u16be } from './hidpp.js';

export const EFFECT = { OFF: 0x0000, FIXED: 0x0001, PULSE: 0x0002, BREATHING: 0x0003, CYCLING: 0x000a };

const EFFECT_NAMES = {
  0x0000: 'Off', 0x0001: 'Static', 0x0002: 'Pulse', 0x0003: 'Breathing', 0x0008: 'Ripple',
  0x000a: 'Cycling', 0x000b: 'Boot-up', 0x000c: 'Demo',
};

/** Whether a change survives a power cycle (separate stores on the device). */
export const PERSISTENCE = { VOLATILE: 0x00, PERSISTENT: 0x01 };

const LOCATION_NAMES = {
  0x0001: 'Primary', 0x0002: 'Logo', 0x0004: 'Left side', 0x0008: 'Right side', 0x0010: 'Combined',
  0x0020: 'Primary 1', 0x0040: 'Primary 2', 0x0080: 'Primary 3',
};

export class ColorLedEffects extends FeatureClient {
  async info() {
    const res = await this.transport.request(this.deviceIndex, this.featureIndex, 0x00);
    return { zoneCount: res.params[0], nonVolatileCapabilities: res.params[2], extendedCapabilities: res.params[4] };
  }

  /** Every zone with the effects it supports: [{ index, location, locationName, effects: [{ index, id, name, ... }] }]. */
  async zones() {
    const { zoneCount } = await this.info();
    const zones = [];
    for (let index = 0; index < zoneCount; index++) {
      const res = await this.transport.request(this.deviceIndex, this.featureIndex, 0x01, [index]);
      const location = u16be(res.params, 1);
      const effectCount = res.params[3];
      const effects = [];
      for (let effectIndex = 0; effectIndex < effectCount; effectIndex++) {
        const effect = await this.transport.request(this.deviceIndex, this.featureIndex, 0x02, [index, effectIndex], { tolerateError: true }).catch(() => null);
        if (!effect || effect.error) continue;
        const id = u16be(effect.params, 2);
        effects.push({
          index: effectIndex, id,
          name: EFFECT_NAMES[id] ?? `Effect 0x${id.toString(16)}`,
          params: effect.params.slice(4, 14),
          usesColor: id === EFFECT.FIXED || id === EFFECT.BREATHING || id === EFFECT.PULSE,
          usesPeriod: id === EFFECT.BREATHING || id === EFFECT.PULSE || id === EFFECT.CYCLING,
        });
      }
      zones.push({ index, location, locationName: LOCATION_NAMES[location] ?? `Zone ${index + 1}`, effects });
    }
    return zones;
  }

  /** Applies an effect to a zone. setting: { color: {r,g,b}, periodMs, brightness }. */
  async setZoneEffect(zone, effect, setting, persistence = PERSISTENCE.VOLATILE) {
    await this.transport.request(this.deviceIndex, this.featureIndex, 0x03, encodeEffectParams(zone, effect, setting, persistence));
  }
}

/**
 * Builds the 13 parameter bytes for setZoneEffect.
 * - Fixed:     [R, G, B, brightness]
 * - Breathing: [R, G, B, periodHi, periodLo, brightness]
 * - Cycling:   [_, _, _, _, _, periodHi, periodLo, brightness]
 * - Off:       no parameters
 * Colour is plain RGB (confirmed on a G Pro Wireless in the source project).
 */
export function encodeEffectParams(zone, effect, setting, persistence = PERSISTENCE.VOLATILE) {
  const params = new Uint8Array(13);
  params[0] = zone;
  params[1] = effect.index;
  const { r, g, b } = setting.color;
  const period = clamp(Math.round(setting.periodMs), 0, 0xffff);
  const brightness = clamp(Math.round(setting.brightness), 0, 100);
  switch (effect.id) {
    case EFFECT.FIXED:
      params.set([byte(r), byte(g), byte(b), brightness], 2);
      break;
    case EFFECT.BREATHING:
    case EFFECT.PULSE:
      params.set([byte(r), byte(g), byte(b), (period >> 8) & 0xff, period & 0xff, brightness], 2);
      break;
    case EFFECT.CYCLING:
      params.set([(period >> 8) & 0xff, period & 0xff, brightness], 7);
      break;
    default:
      break; // Off, and anything we do not model, take no parameters.
  }
  params[12] = persistence;
  return params;
}

function clamp(value, min, max) { return Math.min(max, Math.max(min, Number.isFinite(value) ? value : min)); }
function byte(value) { return clamp(Math.round(value), 0, 255); }

export function hexToRgb(hex) {
  const value = hex.replace('#', '');
  return { r: parseInt(value.slice(0, 2), 16) || 0, g: parseInt(value.slice(2, 4), 16) || 0, b: parseInt(value.slice(4, 6), 16) || 0 };
}

export function rgbToHex({ r, g, b }) {
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}
