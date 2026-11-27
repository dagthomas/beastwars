// The scene's per-frame matrix update without the hidden parts. three.js
// walks every node every frame (Object3D.updateMatrixWorld: compose the
// local matrix, multiply the world one, then every child), hidden or not:
// pooled effects waiting to be shown, beasts out of sight, the alternatives
// a beast carries (far body, gun LOD, shells). Here a hidden node's subtree
// is skipped by the frame's update; it catches up when it's shown again (a
// moving parent pushes a fresh world matrix down every frame anyway).
//
// Exceptions: nodes marked keepMatrix (a beast's hidden bone meshes, which
// the skeleton reads) are always updated, and an explicit
// updateMatrixWorld(true) from game code still updates everything (code
// that reads a hidden node's matrixWorld right after, like detachParts).
// A node with matrixWorldAutoUpdate false is left alone, as three.js does.
import * as THREE from 'three';

const ALL = 2; // (an explicit force, passed on down)
THREE.Object3D.prototype.updateMatrixWorld = function (force) {
  const all = force === true || force === ALL;
  if (this.matrixAutoUpdate) this.updateMatrix();
  let push = all ? ALL : force ? 1 : 0;
  if (this.matrixWorldNeedsUpdate || force) {
    if (this.matrixWorldAutoUpdate === true) {
      if (this.parent === null) this.matrixWorld.copy(this.matrix);
      else this.matrixWorld.multiplyMatrices(this.parent.matrixWorld, this.matrix);
    }
    this.matrixWorldNeedsUpdate = false;
    if (!all) push = 1;
  }
  const children = this.children;
  for (let i = 0, l = children.length; i < l; i++) {
    const c = children[i];
    if (all || c.visible || c.keepMatrix) c.updateMatrixWorld(push);
  }
};
