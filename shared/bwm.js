// BWM1: the converted Quake 3 map format (server/maplib.js writes it).
// Browsers download it; the server also keeps it as its conversion cache.
// Layout: 'BWM1', header length, JSON header (meta, per-arena items,
// counts), then vertex positions (f32), colours (u8, padded), glow and
// portal geometry, flame quads, per-vertex materials, brush planes (f32),
// the brush table (i32 firstPlane, numPlanes, contents) and bounds (f32 x6:
// the world's brushes, then each mover's, see staticBrushes),
// then the visibility tree if the header's counts has visNodes (the chunk
// table and per-cluster rows are in the header's vis), then the animated
// movers' triangles if counts has moverVerts (positions f32, colours u8,
// materials u8, each padded to 4; their motion is in the header's movers),
// then the light grid if counts has lightGrid (8 bytes per cell), then the
// per-vertex anim indices (u8, padded) if counts has animVerts / glowAnimVerts,
// then the additive effect surfaces (light beams) if counts has additiveVerts
// (positions f32, colours u8 RGB, padded), then the procedural light
// fixtures if counts has glowFixVerts (per glow vertex: f32 x4 fixture
// coordinates and tile size, u8 x4 housing colour and kind) and the
// procedural beams if counts has additiveFxVerts (per additive vertex: f32 x4
// across, along, kind, streak scale), then the r_fullbright colours if
// counts has fullVerts / moverFullVerts (u8 RGB per world / mover vertex,
// each padded: the surface's texture colour at a neutral light, no lightmap).

// The static collision set of a brush table: the world's brushes (the first
// meta.worldBrushes) plus the movers flagged staticFallback, which collide
// in their spawn pose. Plats, doors and buttons never do: shared/movers.js
// moves them (older caches flagged plats and buttons). Maps converted
// before movers had brushes store only the static set.
const DYNAMIC = new Set(['plat', 'door', 'button']);
function staticBrushes(all, meta) {
  if (meta.worldBrushes == null) return all;
  const out = all.slice(0, meta.worldBrushes);
  for (const mv of meta.movers || []) {
    if (mv.staticFallback && mv.brushes && !DYNAMIC.has(mv.kind)) for (let i = mv.brushes[0]; i < mv.brushes[0] + mv.brushes[1]; i++) out.push(all[i]);
  }
  return out;
}

// The file's sections as typed-array views (no copies, no objects): cheap
// enough to read just the header or the visibility tree.
export function bwmLayout(ab) {
  const dv = new DataView(ab);
  const magic = String.fromCharCode(...new Uint8Array(ab, 0, 4));
  if (magic !== 'BWM1') throw new Error('bad map data');
  const hlen = dv.getUint32(4, true);
  const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(ab, 8, hlen)));
  const pad4 = (n) => (n + 3) & ~3;
  let o = 8 + pad4(hlen);
  const { verts, glowVerts = 0, portalVerts = 0, flameVerts = 0, brushes: nb, planes: np } = meta.counts;
  const positions = new Float32Array(ab, o, verts * 3); o += verts * 12;
  const colors = new Uint8Array(ab, o, verts * 3); o += pad4(verts * 3);
  const glowPositions = new Float32Array(ab, o, glowVerts * 3); o += glowVerts * 12;
  const glowColors = new Uint8Array(ab, o, glowVerts * 3); o += pad4(glowVerts * 3);
  const portalPositions = new Float32Array(ab, o, portalVerts * 3); o += portalVerts * 12;
  const portalUVs = new Float32Array(ab, o, portalVerts * 2); o += portalVerts * 8;
  const flamePositions = new Float32Array(ab, o, flameVerts * 3); o += flameVerts * 12;
  const flameUVs = new Float32Array(ab, o, flameVerts * 2); o += flameVerts * 8;
  const mats = new Uint8Array(ab, o, verts); o += pad4(verts);
  const planeData = new Float32Array(ab, o, np * 4); o += np * 16;
  const table = new Int32Array(ab, o, nb * 3); o += nb * 12;
  const bounds = new Float32Array(ab, o, nb * 6); o += nb * 24;
  // visibility tree (server/vis.js): node planes, children, leaf clusters
  let tree = null;
  const { visNodes = 0, visLeafs = 0 } = meta.counts;
  if (visNodes) {
    const nodePlanes = new Float32Array(ab, o, visNodes * 4); o += visNodes * 16;
    const nodeChildren = new Int32Array(ab, o, visNodes * 2); o += visNodes * 8;
    const leafCluster = new Int16Array(ab, o, visLeafs); o += pad4(visLeafs * 2);
    tree = { nodePlanes, nodeChildren, leafCluster };
  }
  const { moverVerts = 0 } = meta.counts;
  let movers = null;
  if (moverVerts) {
    const positions = new Float32Array(ab, o, moverVerts * 3); o += moverVerts * 12;
    const colors = new Uint8Array(ab, o, moverVerts * 3); o += pad4(moverVerts * 3);
    const mats = new Uint8Array(ab, o, moverVerts); o += pad4(moverVerts);
    movers = { positions, colors, mats };
  }
  // Q3's light grid if counts has lightGrid (cells): 8 bytes per cell
  // (ambient RGB, directed RGB, two direction bytes); its origin, spacing
  // and dimensions are the header's lightGrid (see client/render/lightgrid.js)
  const { lightGrid: gridCells = 0 } = meta.counts;
  let lightGrid = null;
  if (gridCells) { lightGrid = new Uint8Array(ab, o, gridCells * 8); o += pad4(gridCells * 8); }
  // animated shaders if counts has animVerts / glowAnimVerts: one u8 per
  // world / glow vertex, the index + 1 of its entry in the header's anims
  const { animVerts = 0, glowAnimVerts = 0 } = meta.counts;
  let anims = null, glowAnims = null;
  if (animVerts) { anims = new Uint8Array(ab, o, animVerts); o += pad4(animVerts); }
  if (glowAnimVerts) { glowAnims = new Uint8Array(ab, o, glowAnimVerts); o += pad4(glowAnimVerts); }
  // additive effect surfaces (light beams) if counts has additiveVerts:
  // positions (f32) then colours (u8 RGB, padded), drawn add-blended
  const { additiveVerts = 0 } = meta.counts;
  let additivePositions = null, additiveColors = null;
  if (additiveVerts) {
    additivePositions = new Float32Array(ab, o, additiveVerts * 3); o += additiveVerts * 12;
    additiveColors = new Uint8Array(ab, o, additiveVerts * 3); o += pad4(additiveVerts * 3);
  }
  // procedural light fixtures (lamps whose image is missing) and beams
  const { glowFixVerts = 0, additiveFxVerts = 0 } = meta.counts;
  let glowFixUVs = null, glowFix = null, additiveFx = null;
  if (glowFixVerts) {
    glowFixUVs = new Float32Array(ab, o, glowFixVerts * 4); o += glowFixVerts * 16;
    glowFix = new Uint8Array(ab, o, glowFixVerts * 4); o += glowFixVerts * 4;
  }
  if (additiveFxVerts) { additiveFx = new Float32Array(ab, o, additiveFxVerts * 4); o += additiveFxVerts * 16; }
  // r_fullbright colours (older caches have none: the client keeps the lit ones)
  const { fullVerts = 0, moverFullVerts = 0 } = meta.counts;
  let fullColors = null;
  if (fullVerts === verts) { fullColors = new Uint8Array(ab, o, fullVerts * 3); o += pad4(fullVerts * 3); }
  if (moverFullVerts && movers && moverFullVerts === moverVerts) { movers.fullColors = new Uint8Array(ab, o, moverFullVerts * 3); o += pad4(moverFullVerts * 3); }
  return {
    meta, planeData, table, bounds, tree, lightGrid,
    mesh: { positions, colors, mats, glowPositions, glowColors, portalPositions, portalUVs, flamePositions, flameUVs, movers, anims, glowAnims, additivePositions, additiveColors, glowFixUVs, glowFix, additiveFx, fullColors },
  };
}

export function parseBwm(ab) {
  const { meta, planeData, table, bounds, tree, lightGrid, mesh } = bwmLayout(ab);
  const allBrushes = brushesFromTable(table, planeData, bounds, meta.counts.brushes);
  // brushes: the static collision; allBrushes: the table, movers' included
  const brushes = staticBrushes(allBrushes, meta);
  return { meta, brushes, allBrushes, tree, lightGrid, mesh };
}

// The brush objects back from the packed table: per brush [firstPlane,
// numPlanes, contents] (i32), planes (f32 x4) and bounds (f32 x6). The
// server's room workers rebuild theirs the same way (server/mapstore.js).
export function brushesFromTable(table, planeData, bounds, nb) {
  const all = new Array(nb);
  for (let i = 0; i < nb; i++) {
    const first = table[i * 3], n = table[i * 3 + 1];
    const planes = new Array(n);
    for (let k = 0; k < n; k++) {
      const q = (first + k) * 4;
      planes[k] = { normal: [planeData[q], planeData[q + 1], planeData[q + 2]], dist: planeData[q + 3] };
    }
    all[i] = {
      planes, contents: table[i * 3 + 2],
      min: [bounds[i * 6], bounds[i * 6 + 1], bounds[i * 6 + 2]],
      max: [bounds[i * 6 + 3], bounds[i * 6 + 4], bounds[i * 6 + 5]],
    };
  }
  return all;
}
