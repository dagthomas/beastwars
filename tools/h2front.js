// An HTTP/2 (TLS) front for a local game server, as Caddy is in production:
// the browser tools measure load times through it, since over plain HTTP/1.1
// Chrome fetches at most six files at a time from one host, which makes the
// module graph look far slower than it is live. Requests are passed on to
// the game server over HTTP/1.1; WebSocket upgrades (/ws) are piped through.
// The certificate is self-signed (openssl): launch Chromium with
// --ignore-certificate-errors.
import fs from 'node:fs';
import http from 'node:http';
import http2 from 'node:http2';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

function selfSigned() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-h2-'));
  const key = path.join(dir, 'key.pem'), cert = path.join(dir, 'cert.pem');
  const r = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' });
  if (r.status !== 0) throw new Error('h2front: openssl could not make a certificate');
  const out = { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
  fs.rmSync(dir, { recursive: true, force: true });
  return out;
}

const HOP = new Set(['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'proxy-connection', 'te', 'host']);

// https://127.0.0.1:`port`/ in front of http://127.0.0.1:`backend`/; resolves to the server (close() it)
export function startH2Front(port, backend) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 64 });
  const server = http2.createSecureServer({ ...selfSigned(), allowHTTP1: true }, (req, res) => {
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) if (!k.startsWith(':') && !HOP.has(k)) headers[k] = v;
    headers.host = `127.0.0.1:${backend}`;
    const up = http.request({ host: '127.0.0.1', port: backend, method: req.method, path: req.url, headers, agent }, (r) => {
      const out = {};
      for (const [k, v] of Object.entries(r.headers)) if (!HOP.has(k)) out[k] = v;
      res.writeHead(r.statusCode, out);
      r.pipe(res);
    });
    up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    req.pipe(up);
  });
  // (a WebSocket comes in over its own HTTP/1.1 connection)
  server.on('upgrade', (req, socket, head) => {
    const up = net.connect(backend, '127.0.0.1', () => {
      up.write(`${req.method} ${req.url} HTTP/1.1\r\n` + Object.entries(req.headers).map(([k, v]) => `${k}: ${v}`).join('\r\n') + '\r\n\r\n');
      if (head?.length) up.write(head);
      up.pipe(socket).pipe(up);
    });
    up.on('error', () => socket.destroy());
    socket.on('error', () => up.destroy());
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}
