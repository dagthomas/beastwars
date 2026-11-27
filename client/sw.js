// Service worker: makes Beastwars playable offline (solo vs bots). Strategy
// is network-first with a cache fallback, so online players always get the
// latest files while an offline visit is served from the cache. The files
// solo mode needs are precached on install (test/precache.test.js checks the
// list against the client's import graph).
// (scripts/deploy.sh replaces this name with a hash of client/ and shared/)
const CACHE = 'beastwars-v112';

const PRECACHE = [
  '/', '/index.html', '/style.css', '/main.js', '/game.js', '/clock.js', '/hud.js', '/input.js', '/net.js', '/rtc.js', '/localnet.js', '/p2pnet.js', '/shared/p2p.js', '/shared/netcodec.js', '/shared/interest.js', '/audio.js', '/voice.js', '/voice-codec.js', '/voice-capture.worklet.js', '/ambience-audio.js', '/settings.js', '/weaponsens.js', '/enemycolor.js', '/perf.js', '/menucam.js', '/render/surfaces.js', '/treadmill.js', '/render/badges.js', '/shared/medals.js', '/mapload.js', '/menubots.js', '/ticker.worker.js', '/local/worker.js', '/ui/icons.js', '/cursors/arrow.png', '/cursors/paw.png', '/cursors/paw-open.png', '/cursors/paw-closed.png', '/cursors/move.png', '/audio-env.js', '/ui/select.js', '/ui/controls.js', '/ui/dom.js', '/ui/cover.js', '/ui/smoothscroll.js', '/ui/settingspage.js',
  '/hudlayout.js', '/hudeditor.js', '/crosshair.js',
  '/mouse/panel.js', '/mouse/device.js', '/mouse/hidpp.js', '/mouse/features.js', '/mouse/onboard.js', '/mouse/leds.js', '/mouse/sens.js',
  '/render/effects.js', '/render/fx-world.js', '/render/materials.js', '/render/models.js', '/render/weapons.js', '/render/ragdoll.js', '/render/groundfog.js', '/render/ambience.js', '/shared/nav.js', '/shared/movers.js', '/shared/modes.js', '/render/teamfx.js', '/render/world.js', '/render/pvs.js', '/render/movers.js', '/shared/bwm.js', '/shared/q3wave.js', '/render/victory.js', '/warmup.js', '/gfxtest.js', '/render/bspderive.js', '/render/bspderive.worker.js', '/shared/names.js', '/intro.js',
  '/render/blood.js', '/render/bloodmath.js', '/render/bevel.js', '/render/simpleitems.js', '/accuracy.js',
  '/render/beastmesh.js', '/render/beastskin.js', '/render/blobshadows.js', '/render/gpuparticles.js', '/render/itembatch.js', '/render/matrices.js',
  '/shared/appearance.js', '/shared/sculpt.js', '/shared/accessories.js', '/beastedit.js', '/unlocks.js', '/render/accessories.js', '/shared/bots.js', '/shared/collision.js', '/shared/game.js', '/shared/maps.js',
  '/shared/pmove.js', '/shared/labmath.js', '/lab.js', '/shared/room.js', '/shared/hitbox.js', '/shared/lagcomp.js', '/render/hitboxes.js', '/render/lightgrid.js', '/render/gridlight.js', '/render/coats.js', '/render/cards.js',
  ...['prepare', 'three', 'two', 'one', 'fight', 'ready', 'warmup'].map((n) => `/sounds/announcer/${n}.mp3`),
  '/vendor/three/three.module.js', '/vendor/three/three.core.js', '/vendor/three-addons/utils/BufferGeometryUtils.js', '/vendor/three-addons/libs/meshopt_decoder.module.js',
  '/vendor/three-addons/postprocessing/EffectComposer.js', '/vendor/three-addons/postprocessing/RenderPass.js',
  '/vendor/three-addons/postprocessing/UnrealBloomPass.js', '/vendor/three-addons/postprocessing/OutputPass.js',
  '/vendor/three-addons/postprocessing/ShaderPass.js', '/vendor/three-addons/postprocessing/Pass.js',
  '/vendor/three-addons/postprocessing/MaskPass.js', '/vendor/three-addons/shaders/CopyShader.js',
  '/vendor/three-addons/shaders/LuminosityHighPassShader.js', '/vendor/three-addons/shaders/OutputShader.js',
  '/vendor/fonts/russo-one/files/russo-one-latin-400-normal.woff2',
  '/vendor/fonts/chakra-petch/files/chakra-petch-latin-400-normal.woff2',
  '/vendor/fonts/chakra-petch/files/chakra-petch-latin-600-normal.woff2',
  '/vendor/fonts/chakra-petch/files/chakra-petch-latin-700-normal.woff2',
  '/vendor/fonts/teko/files/teko-latin-500-normal.woff2',
  '/vendor/fonts/teko/files/teko-latin-600-normal.woff2',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => Promise.allSettled(PRECACHE.map((u) => c.add(u)))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname === '/ws') return;
  e.respondWith((async () => {
    try {
      const res = await fetch(req);
      // keep a copy of everything we successfully load (maps included)
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {}); // (quota full, a partial response: served all the same)
      }
      return res;
    } catch {
      const hit = await caches.match(req, { ignoreSearch: true });
      if (hit) return hit;
      if (req.mode === 'navigate') return caches.match('/index.html');
      throw new Error('offline');
    }
  })());
});
