// Average colour of Q3 textures (TGA / JPG), used to paint BSP surfaces in
// flat low-poly colours instead of drawing the original textures.
import jpeg from 'jpeg-js';

function decodeTga(buf) {
  const idLen = buf[0], cmapType = buf[1], type = buf[2];
  const w = buf.readUInt16LE(12), h = buf.readUInt16LE(14), bpp = buf[16];
  if (cmapType !== 0 || ![2, 3, 10, 11].includes(type)) return null;
  const px = bpp >> 3;
  const out = new Uint8Array(w * h * 4);
  let p = 18 + idLen;
  let o = 0;
  const put = (i) => {
    if (px === 1) { out[o] = out[o + 1] = out[o + 2] = buf[i]; out[o + 3] = 255; }
    else { out[o] = buf[i + 2]; out[o + 1] = buf[i + 1]; out[o + 2] = buf[i]; out[o + 3] = px === 4 ? buf[i + 3] : 255; }
    o += 4;
  };
  const total = w * h * 4;
  if (type === 2 || type === 3) {
    while (o < total && p + px <= buf.length) { put(p); p += px; }
  } else {
    while (o < total && p < buf.length) {
      const hdr = buf[p++];
      const n = (hdr & 0x7f) + 1;
      if (hdr & 0x80) { for (let k = 0; k < n && o < total; k++) put(p); p += px; }
      else { for (let k = 0; k < n && o < total; k++) { put(p); p += px; } }
    }
  }
  return { width: w, height: h, data: out };
}

// Returns [r, g, b] in 0..1 (alpha-weighted), or null if undecodable.
export function averageColor(buf, name) {
  let img = null;
  try {
    if (/\.tga$/i.test(name)) img = decodeTga(buf);
    else img = jpeg.decode(buf, { useTArray: true, maxMemoryUsageInMB: 256 });
  } catch { return null; }
  if (!img || !img.width) return null;
  const d = img.data;
  let r = 0, g = 0, b = 0, a = 0;
  const step = Math.max(1, Math.floor((img.width * img.height) / 4096)) * 4;
  for (let i = 0; i < d.length; i += step) {
    const al = d[i + 3] / 255;
    r += d[i] * al; g += d[i + 1] * al; b += d[i + 2] * al; a += al;
  }
  if (a < 1) return null;
  return [r / a / 255, g / a / 255, b / a / 255];
}

// The decoded image, top row first (as Q3 maps its t coordinate: TGAs are
// stored bottom-up unless their descriptor says otherwise), or null.
export function decodeImage(buf, name) {
  let img = null;
  try {
    if (/\.tga$/i.test(name)) {
      img = decodeTga(buf);
      if (img && !(buf[17] & 0x20)) {
        const row = img.width * 4, flipped = new Uint8Array(img.data.length);
        for (let y = 0; y < img.height; y++) flipped.set(img.data.subarray((img.height - 1 - y) * row, (img.height - y) * row), y * row);
        img = { width: img.width, height: img.height, data: flipped };
      }
    } else img = jpeg.decode(buf, { useTArray: true, maxMemoryUsageInMB: 256 });
  } catch { return null; }
  return img && img.width ? img : null;
}
