// Quake 3 visibility for the renderer: "only draw what can be seen".
//
// The world mesh is cut into spatial chunks (one draw call each, frustum
// culled by three.js). The BSP's PVS says which clusters can see which; we
// fold that down to "which chunks can cluster C see", deduplicate those rows
// (neighbouring clusters usually share one) and ship them with the BSP tree
// (node planes and children, and each leaf's cluster) so the client can put
// the camera in a cluster and switch chunks on and off, like Q3's
// R_MarkLeaves.

const CELL = 640; // chunk size in units

// Lumps the renderer needs (called from parseBsp with its lump table).
export function parseVisLumps(buf, L) {
  const i32 = (o) => buf.readInt32LE(o);
  const nodes = [];
  for (let o = L.nodes.off; o < L.nodes.off + L.nodes.len; o += 36) nodes.push({ plane: i32(o), children: [i32(o + 4), i32(o + 8)] });
  const leafs = [];
  for (let o = L.leafs.off; o < L.leafs.off + L.leafs.len; o += 48) {
    leafs.push({ cluster: i32(o), firstLeafSurface: i32(o + 32), numLeafSurfaces: i32(o + 36) });
  }
  const leafSurfaces = new Int32Array(L.leafsurfaces.len / 4);
  for (let i = 0; i < leafSurfaces.length; i++) leafSurfaces[i] = i32(L.leafsurfaces.off + i * 4);
  let vis = null;
  const V = L.visibility;
  if (V.len >= 8) {
    const numClusters = i32(V.off), bytesPerCluster = i32(V.off + 4);
    vis = { numClusters, bytesPerCluster, bits: buf.subarray(V.off + 8, V.off + V.len) };
  }
  return { nodes, leafs, leafSurfaces, vis };
}

// which clusters each BSP surface is in (from the leafs that list it)
function surfaceClusters(bsp) {
  const surfClusters = new Map();
  for (const leaf of bsp.leafs || []) {
    if (leaf.cluster < 0) continue;
    for (let k = 0; k < leaf.numLeafSurfaces; k++) {
      const si = bsp.leafSurfaces[leaf.firstLeafSurface + k];
      let s = surfClusters.get(si);
      if (!s) surfClusters.set(si, (s = new Set()));
      s.add(leaf.cluster);
    }
  }
  return surfClusters;
}

// triangles into chunks by centroid cell: cell key -> { tris, clusters (its
// triangles' surfaces'), always (a triangle in no cluster), cell }
function chunkCells(positions, triSurf, surfClusters) {
  const cells = new Map();
  for (let t = 0; t < triSurf.length; t++) {
    const o = t * 9;
    const cx = (positions[o] + positions[o + 3] + positions[o + 6]) / 3;
    const cy = (positions[o + 1] + positions[o + 4] + positions[o + 7]) / 3;
    const cz = (positions[o + 2] + positions[o + 5] + positions[o + 8]) / 3;
    const cell = [Math.floor(cx / CELL), Math.floor(cy / CELL), Math.floor(cz / CELL)];
    const key = cell.join();
    let c = cells.get(key);
    if (!c) cells.set(key, (c = { tris: [], clusters: new Set(), always: false, cell }));
    c.tris.push(t);
    const cs = surfClusters.get(triSurf[t]);
    if (cs) for (const cl of cs) c.clusters.add(cl);
    else c.always = true;
  }
  return cells;
}

// reorder the mesh chunk by chunk: the typed arrays and each chunk's run of vertices
function reorderMesh(cells, nTri, { positions, colors, mats, anims, full }) {
  const P = new Float32Array(nTri * 9), C = new Uint8Array(nTri * 9), M = new Uint8Array(nTri * 3), A = new Uint8Array(anims ? nTri * 3 : 0);
  const FC = full ? new Uint8Array(nTri * 9) : null;
  const chunks = [];
  let v = 0;
  for (const c of cells.values()) {
    const first = v;
    for (const t of c.tris) {
      for (let k = 0; k < 9; k++) { P[v * 3 + k] = positions[t * 9 + k]; C[v * 3 + k] = colors[t * 9 + k]; }
      if (FC) for (let k = 0; k < 9; k++) FC[v * 3 + k] = full[t * 9 + k];
      M[v] = mats[t * 3]; M[v + 1] = mats[t * 3 + 1]; M[v + 2] = mats[t * 3 + 2];
      if (anims) { A[v] = anims[t * 3]; A[v + 1] = anims[t * 3 + 1]; A[v + 2] = anims[t * 3 + 2]; }
      v += 3;
    }
    chunks.push({ first, count: v - first, clusters: [...c.clusters], always: c.always, cell: c.cell });
  }
  return { P, C, M, A, FC, chunks };
}

// one cluster's row: a bit per chunk it can see (its PVS bits from base)
function visRow(chunks, bits, base) {
  const row = new Uint8Array((chunks.length + 7) >> 3);
  for (let i = 0; i < chunks.length; i++) {
    const ch = chunks[i];
    let seen = ch.always;
    for (let k = 0; !seen && k < ch.clusters.length; k++) {
      const o = ch.clusters[k];
      if (bits[base + (o >> 3)] & (1 << (o & 7))) seen = true;
    }
    if (seen) row[i >> 3] |= 1 << (i & 7);
  }
  return row;
}

// per cluster: the chunks it can see; identical rows are stored once
// (rows: base64 rows, clusterRow: each cluster's row index)
function clusterRows(pvs, chunks) {
  const rowIndex = new Map();
  const rows = [];
  const clusterRow = new Uint16Array(pvs.numClusters);
  const { bits, bytesPerCluster } = pvs;
  for (let cl = 0; cl < pvs.numClusters; cl++) {
    const key = Buffer.from(visRow(chunks, bits, cl * bytesPerCluster)).toString('base64');
    let idx = rowIndex.get(key);
    if (idx === undefined) { idx = rows.length; rowIndex.set(key, idx); rows.push(key); }
    clusterRow[cl] = idx;
  }
  return { rows, clusterRow };
}

// the tree: node planes and children (leaf = -(index + 1)), leaf clusters
function visTree(bsp) {
  const nodePlanes = new Float32Array(bsp.nodes.length * 4);
  const nodeChildren = new Int32Array(bsp.nodes.length * 2);
  bsp.nodes.forEach((n, i) => {
    const p = bsp.planes[n.plane];
    nodePlanes.set(p, i * 4);
    nodeChildren[i * 2] = n.children[0];
    nodeChildren[i * 2 + 1] = n.children[1];
  });
  const leafCluster = new Int16Array(bsp.leafs.length);
  bsp.leafs.forEach((l, i) => { leafCluster[i] = l.cluster; });
  return { nodePlanes, nodeChildren, leafCluster };
}

// positions / colors / mats: flat arrays, three verts per triangle.
// triSurf: the BSP surface each triangle came from (-1: not in the tree,
// e.g. rotating brush models; those chunks are always drawn).
// Returns the arrays reordered chunk by chunk, plus the visibility tables.
// anims (optional): per-vertex animation index (bsp.js meta.anims), reordered with the rest
// full (optional): per-vertex r_fullbright colours (u8 RGB), likewise
export function buildVisibility(bsp, positions, colors, mats, triSurf, anims = null, full = null) {
  const cells = chunkCells(positions, triSurf, surfaceClusters(bsp));
  const { P, C, M, A, FC, chunks } = reorderMesh(cells, triSurf.length, { positions, colors, mats, anims, full });
  const out = { positions: P, colors: C, mats: M, anims: anims ? A : null, fullColors: FC, vis: null, tree: null };
  const pvs = bsp.vis;
  if (!pvs || !bsp.nodes?.length || chunks.length < 2) {
    out.vis = { cell: CELL, chunks: chunks.map((c) => [c.first, c.count, ...c.cell]) };
    return out;
  }
  const { rows, clusterRow } = clusterRows(pvs, chunks);
  out.vis = {
    cell: CELL,
    chunks: chunks.map((c) => [c.first, c.count, ...c.cell]),
    rows,
    clusterRow: Buffer.from(clusterRow.buffer).toString('base64'),
  };
  out.tree = visTree(bsp);
  return out;
}
