// HTTP static server + WebSocket lobby. `npm start`, then open
// http://localhost:3000 — other players on your network join via your IP.
// Server rooms run on worker threads (BEASTWARS_ROOM_THREADS, 0 = on the
// main thread); see server/app.js and server/rooms.js.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './app.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT) || 3000;

const app = startServer({ root: ROOT, port: PORT });
app.ready.then((port) => console.log(`Beastwars running on http://localhost:${port}`));
