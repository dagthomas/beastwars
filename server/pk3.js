// Minimal ZIP reader for Quake 3 .pk3 files (stored or deflate entries).
import fs from 'node:fs';
import zlib from 'node:zlib';

export class Pk3 {
  constructor(file) {
    this.file = file;
    this.buf = fs.readFileSync(file);
    this.entries = new Map(); // lower-case name -> {name, offset, csize, size, method}
    this.readDirectory();
  }

  readDirectory() {
    const b = this.buf;
    // find the end-of-central-directory record
    let eocd = -1;
    for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) {
      if (b.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error(`${this.file}: not a zip/pk3`);
    const count = b.readUInt16LE(eocd + 10);
    let p = b.readUInt32LE(eocd + 16);
    for (let n = 0; n < count; n++) {
      if (b.readUInt32LE(p) !== 0x02014b50) throw new Error('bad central directory');
      const method = b.readUInt16LE(p + 10);
      const csize = b.readUInt32LE(p + 20);
      const size = b.readUInt32LE(p + 24);
      const nameLen = b.readUInt16LE(p + 28);
      const extraLen = b.readUInt16LE(p + 30);
      const commentLen = b.readUInt16LE(p + 32);
      const local = b.readUInt32LE(p + 42);
      const name = b.toString('latin1', p + 46, p + 46 + nameLen);
      if (!name.endsWith('/')) this.entries.set(name.toLowerCase(), { name, local, csize, size, method });
      p += 46 + nameLen + extraLen + commentLen;
    }
  }

  has(name) { return this.entries.has(name.toLowerCase()); }

  list(prefix = '', ext = '') {
    const out = [];
    for (const [k, e] of this.entries) if (k.startsWith(prefix) && k.endsWith(ext)) out.push(e.name);
    return out;
  }

  read(name) {
    const e = this.entries.get(name.toLowerCase());
    if (!e) return null;
    const b = this.buf;
    const nameLen = b.readUInt16LE(e.local + 26);
    const extraLen = b.readUInt16LE(e.local + 28);
    const start = e.local + 30 + nameLen + extraLen;
    const data = b.subarray(start, start + e.csize);
    if (e.method === 0) return Buffer.from(data);
    if (e.method === 8) return zlib.inflateRawSync(data);
    throw new Error(`unsupported compression ${e.method} for ${name}`);
  }
}
