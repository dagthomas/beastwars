// Derives a converted Q3 map's per-vertex data (bspderive.js) off the main
// thread, for the menu's warm-up.
import { deriveBsp } from './bspderive.js';

self.onmessage = (e) => {
  const { id, P, C, M, SMOOTH } = e.data;
  try {
    const out = deriveBsp(P, C, M, SMOOTH);
    postMessage({ id, out }, [out.normals.buffer, out.colors.buffer, out.faces.buffer]);
  } catch (err) {
    postMessage({ id, out: null, error: String(err) });
  }
};
