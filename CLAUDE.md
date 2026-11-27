# Beastwars

## The game

- `README.md` is the player- and operator-facing reference (weapons, modes, controls, deploy). Keep
  it in step when gameplay, binds or deploy steps change.
- Weapon names are Quake 3's everywhere (`shared/game.js` `WEAPONS`): Gauntlet (drawn as a
  chainsaw; the old Rubber Fist is gone, a few code comments still say "fist"), Machinegun (7
  damage, 5 in TDM), Shotgun, Grenade Launcher, Rocket Launcher, Lightning Gun, Railgun, Plasma Gun,
  BFG10K. The fancy names in `client/gallery.html` are only for that page.
- Assets are real files now: `client/models/*.glb` (Blender beast parts, modelled guns, Meshy AI
  guns and pickups, packed by `tools/beastparts/pack.mjs`) and recorded sounds in `client/sounds/`.
- `.claude/` is gitignored (local skills and settings stay out of the repo).

## Browser testing

- **Always test with the real GPU.** Playwright's default `chromium_headless_shell` renders with
  SwiftShader (software GL): shader warm-up takes minutes and performance numbers mean nothing.
  Launch the full Chromium build with hardware ANGLE instead:

  ```js
  const browser = await chromium.launch({
    headless: true,
    executablePath: 'C:/Users/dagth/AppData/Local/ms-playwright/chromium-1243/chrome-win64/chrome.exe',
    args: ['--headless=new', '--ignore-gpu-blocklist', '--enable-gpu', '--use-angle=d3d11'],
  });
  ```

  Verify it took: `UNMASKED_RENDERER_WEBGL` (via `WEBGL_debug_renderer_info`) should name the
  NVIDIA card with D3D11, not "SwiftShader".
- Always stub pointer lock before navigating, or the user's real cursor gets trapped in the hidden window:
  `context.addInitScript(() => { Element.prototype.requestPointerLock = function () { return Promise.resolve(); }; Document.prototype.exitPointerLock = function () {}; });`
- One page and one test server (not :3000, which is the user's own); stop it afterwards.
- Playwright isn't a dependency here; `createRequire('X:/KODE/OmniVoice-Studio/x.js')` finds one.

## Static analysis

`npx fallow` (config in `.fallowrc.json`, which declares the real entry points: workers, the
worklet, tools and tests). Remaining class-member and complexity findings are mostly false
positives or deliberate; `npm test` must stay green after any `fallow fix`. Watch out: `fallow fix`
un-exports a whole `export const a = 1, b = 2` statement when only one name is unused.
`npm run coverage` runs the tests under c8 and gives fallow real coverage instead of its guesses
(only shared/ and server/ run under the Node tests; client findings stay estimated).

## Deploying

- Live at https://beastwars.dagthom.as on its own VPS (4 vCPU / 8 GB, Ubuntu 24.04), Caddy in
  front. The address and ssh key are not in the repo: `deploy.sh` and `server-setup.sh` read `HOST`,
  `DOMAIN` and `KEY` from the environment or `~/.config/beastwars/deploy.env`. Setup and numbers:
  `docs/hosting.md`.
- Deploy only when the user asks. `npm test` first, then deploy from a clean copy of HEAD (other
  sessions leave WIP in the tree): `git archive HEAD | tar -x -C <scratch dir>` and run
  `bash scripts/deploy.sh` there (`--maps` after map changes). No `CACHE` bump needed: deploy.sh
  stamps `client/sw.js` on the server with a hash of client/ and shared/ (it prints it). Check:
  `docker logs beastwars | grep "library ready"`, and that `https://beastwars.dagthom.as/sw.js`
  serves that `beastwars-<hash>`.
- A fresh server: `scripts/server-setup.sh` (Docker, ufw, Caddy), then `deploy.sh --maps`.
