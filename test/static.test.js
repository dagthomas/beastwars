// Static files (server/static.js): compressed, minified on request, revalidated
// with an ETag, and prepared again when the file changes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { Writable } from 'node:stream';
import { staticFiles } from '../server/static.js';

function request(serve, file, headers = {}) {
  return new Promise((resolve) => {
    const res = {
      writeHead(status, h) { this.status = status; this.headers = h; return this; },
      end(body) { resolve({ status: this.status, headers: this.headers, body }); },
    };
    serve({ headers, method: 'GET' }, res, file, { 'Content-Type': 'text/javascript' });
  });
}

const SRC = `// a comment that minifying drops
export function addTheseNumbers(firstNumber, secondNumber) {
  const theSum = firstNumber + secondNumber;
  return theSum;
}
`;

test('scripts are minified and compressed, and revisits get a 304', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-static-'));
  const file = path.join(dir, 'a.js');
  fs.writeFileSync(file, SRC);
  const serve = staticFiles({ minify: true });

  const br = await request(serve, file, { 'accept-encoding': 'gzip, deflate, br' });
  assert.equal(br.status, 200);
  assert.equal(br.headers['Content-Encoding'], 'br');
  assert.equal(br.headers['Content-Length'], br.body.length);
  const code = zlib.brotliDecompressSync(br.body).toString();
  assert.ok(code.length < SRC.length && !code.includes('comment'), code);
  const mod = await import('data:text/javascript,' + encodeURIComponent(code));
  assert.equal(mod.addTheseNumbers(2, 3), 5);

  const gz = await request(serve, file, { 'accept-encoding': 'gzip' });
  assert.equal(zlib.gunzipSync(gz.body).toString(), code);
  const plain = await request(serve, file);
  assert.equal(plain.headers['Content-Encoding'], undefined);
  assert.equal(plain.body.toString(), code);

  const again = await request(serve, file, { 'if-none-match': br.headers.ETag });
  assert.equal(again.status, 304);

  // a changed file is prepared again, under a new ETag
  fs.writeFileSync(file, SRC.replace('firstNumber + secondNumber', 'firstNumber * secondNumber') + '\n');
  const changed = await request(serve, file, { 'if-none-match': br.headers.ETag });
  assert.equal(changed.status, 200);
  assert.notEqual(changed.headers.ETag, br.headers.ETag);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('without minify, scripts are served as written', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-static-'));
  const file = path.join(dir, 'a.js');
  fs.writeFileSync(file, SRC);
  const r = await request(staticFiles({ minify: false }), file);
  assert.equal(r.body.toString(), SRC);
  const missing = await request(staticFiles(), path.join(dir, 'nope.js'));
  assert.equal(missing.status, 404);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a binary file that goes away between stat and read ends the response instead of crashing the server', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-static-'));
  const file = path.join(dir, 'a.png');
  fs.writeFileSync(file, Buffer.alloc(64));
  const serve = staticFiles();
  const real = fs.createReadStream;
  // (the file vanishes right after fs.stat said it was there)
  fs.createReadStream = (f, o) => { fs.rmSync(f); return real.call(fs, f, o); };
  let uncaught = null;
  const onErr = (e) => { uncaught = e; };
  const listeners = process.listeners('uncaughtException');
  process.removeAllListeners('uncaughtException');
  process.on('uncaughtException', onErr);
  try {
    const res = new Writable({ write(chunk, enc, cb) { cb(); } });
    res.writeHead = function (status) { this.status = status; this.headersSent = true; return this; };
    serve({ headers: {}, method: 'GET' }, res, file, { 'Content-Type': 'image/png' });
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(uncaught, null, `no uncaught error (${uncaught?.message})`);
    assert.ok(res.destroyed || res.writableEnded, 'the response is closed');
  } finally {
    fs.createReadStream = real;
    process.off('uncaughtException', onErr);
    for (const l of listeners) process.on('uncaughtException', l);
  }
});
