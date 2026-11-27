// Client side of server/vis.js: which world chunks the camera can see.
// Like Q3's R_MarkLeaves: walk the BSP tree to the camera's leaf, take its
// cluster's row of visible chunks, and only redo that when the cluster
// changes. Outside the map (or inside a wall) everything is drawn.
// The tree walk and row lookup are the server's (shared/interest.js); this
// adds the camera's current row.
import { ServerPvs } from '/shared/interest.js';

export class Pvs extends ServerPvs {
  constructor(vis, tree) {
    super(vis, tree);
    this.cluster = -2;
    this.row = null;
  }

  // Can the camera's cluster see this point? (conservative: a cell with no
  // world geometry, or no cluster for the camera, counts as visible)
  canSee(p) { return ServerPvs.sees(this, this.row, p); }

  // Row of visible chunks (bit i = chunk i) for a camera position, or null
  // for "draw everything"; `changed` says whether it differs from last call.
  update(p) {
    const cl = this.clusterAt(p);
    const changed = cl !== this.cluster;
    this.cluster = cl;
    this.row = cl < 0 || cl >= this.clusterRow.length ? null : this.rows[this.clusterRow[cl]];
    return { row: this.row, changed };
  }
}
