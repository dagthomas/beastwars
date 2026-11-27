// perf.js --eval: after every game frame, draw the arena again from a
// camera beside a bot (its front three-quarters), for screenshots of the
// beasts in a real match:
//   node tools/perf.js --bots 5 --eval tools/beastparts/arenacam.js --shot X:/screens/arena.png
(async () => {
  const g = window.__game;
  const THREE = await import('three'); // (the page's import map: /vendor/three/three.module.js)
  const cam = new THREE.PerspectiveCamera(42, innerWidth / innerHeight, 2, 14000);
  cam.up.set(0, 0, 1);
  const ray = new THREE.Raycaster();
  let target = null;
  const rf = g.renderFrame.bind(g);
  g.renderFrame = (t) => {
    rf(t);
    const ps = [...g.players.values()].filter((p) => p.id !== g.myId && p.model?.root.visible && !p.dead);
    if (!ps.length) return;
    if (!target || !ps.includes(target)) target = ps[0];
    const r = target.model.root, yaw = r.rotation.z;
    const at = new THREE.Vector3(r.position.x, r.position.y, r.position.z + 8);
    // pull in when a wall is in the way
    let d = 85;
    const dir = new THREE.Vector3(Math.cos(yaw + 0.7), Math.sin(yaw + 0.7), 0.18).normalize();
    ray.set(at, dir);
    ray.far = d;
    const hit = ray.intersectObjects(g.scene.children.filter((o) => o.isMesh && !o.userData.skin), true)[0];
    if (hit) d = Math.max(30, hit.distance - 6);
    cam.position.copy(at).addScaledVector(dir, d);
    cam.lookAt(at);
    g.renderer.setRenderTarget(null);
    g.renderer.render(g.scene, cam);
  };
  await new Promise((res) => setTimeout(res, 2500));
  return [...g.players.values()].map((p) => p.appearance?.head);
})()
