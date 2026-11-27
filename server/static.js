// Static files for the HTTP server: text files (scripts, styles, pages) are
// prepared once per version of the file (minified when `minify` is on, then
// brotli and gzip compressed off the main thread) and kept in memory; other
// files are streamed from disk. Everything carries an ETag, so a revisit
// (the service worker is network-first) costs a 304 per file, not a download.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { promisify } from 'node:util';

const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);

// (and .glb: the beast parts' floats pack down to ~40%)
const TEXT = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.webmanifest', '.xml', '.txt', '.glb']);
const MINIFY = { '.js': 'js', '.mjs': 'js', '.css': 'css' };

let esbuild; // loaded on first use: optional, files are served as-is without it
async function minifier() {
  if (esbuild === undefined) esbuild = await import('esbuild').catch(() => null);
  return esbuild;
}

async function prepare(file, ext, minify, transform) {
  let body = await fs.promises.readFile(file);
  if (transform) body = (await transform(file, body)) ?? body;
  const loader = minify && MINIFY[ext];
  if (loader) {
    const es = await minifier();
    if (es) {
      try {
        body = Buffer.from((await es.transform(body.toString('utf8'), { loader, minify: true, legalComments: 'eof', charset: 'utf8' })).code);
      } catch (err) {
        console.warn(`minify ${file}: ${err.message.split('\n')[0]}`); // served as written
      }
    }
  }
  const [br, gz] = await Promise.all([
    // (big binaries like the beast models: quality 11 took seconds before the first byte; 9 is near as small)
    brotli(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: body.length > 512 * 1024 ? 9 : 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: body.length } }),
    gzip(body, { level: 9 }),
  ]);
  const etag = `"${crypto.createHash('sha1').update(body).digest('base64url').slice(0, 20)}"`;
  return { body, br, gz, etag };
}

// transform(file, body): an optional rewrite of a file before it's minified
export function staticFiles({ minify = false, transform = null } = {}) {
  const cache = new Map(); // file -> { key, ready: Promise<prepared> }

  function text(file, st, ext) {
    const key = `${st.size}:${st.mtimeMs}`;
    let hit = cache.get(file);
    if (!hit || hit.key !== key) {
      hit = { key, ready: prepare(file, ext, minify, transform) };
      hit.ready.catch(() => cache.delete(file));
      cache.set(file, hit);
    }
    return hit.ready;
  }

  // serve `file` (already resolved and inside a mount) with `headers`
  function serve(req, res, file, headers) {
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) { res.writeHead(404).end('not found'); return; }
      const ext = path.extname(file).toLowerCase();
      if (!TEXT.has(ext)) {
        const etag = `W/"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
        if (req.headers['if-none-match'] === etag) { res.writeHead(304, { ...headers, ETag: etag }).end(); return; }
        res.writeHead(200, { ...headers, ETag: etag, 'Content-Length': st.size });
        // (gone or unreadable since the stat: an unhandled stream error would take the process down)
        fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
        return;
      }
      text(file, st, ext).then((f) => {
        const common = { ...headers, ETag: f.etag, Vary: 'Accept-Encoding' };
        if (req.headers['if-none-match'] === f.etag) { res.writeHead(304, common).end(); return; }
        const enc = req.headers['accept-encoding'] || '';
        const [data, coding] = /\bbr\b/.test(enc) ? [f.br, 'br'] : /\bgzip\b/.test(enc) ? [f.gz, 'gzip'] : [f.body, null];
        res.writeHead(200, { ...common, ...(coding && { 'Content-Encoding': coding }), 'Content-Length': data.length });
        res.end(req.method === 'HEAD' ? undefined : data);
      }, () => { if (!res.headersSent) res.writeHead(500).end(); });
    });
  }

  // prepare these text files (and those under these directories) ahead of
  // the first visitor, one at a time so a busy server isn't starved
  serve.warm = async (paths) => {
    const files = [];
    for (const p of paths) {
      try {
        if ((await fs.promises.stat(p)).isFile()) { files.push(p); continue; }
        for (const e of await fs.promises.readdir(p, { recursive: true, withFileTypes: true })) if (e.isFile()) files.push(path.join(e.parentPath, e.name));
      } catch { /* not there */ }
    }
    for (const file of files) {
      const ext = path.extname(file).toLowerCase();
      if (!TEXT.has(ext)) continue;
      try { await text(file, await fs.promises.stat(file), ext); } catch { /* prepared on request instead */ }
    }
  };
  return serve;
}
