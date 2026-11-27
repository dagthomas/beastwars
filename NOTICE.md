# Notice

Beastwars. Copyright (C) 2026 Dag Thomas Olsen.

This program is free software; you can redistribute it and/or modify it under
the terms of the GNU General Public License as published by the Free Software
Foundation; either version 2 of the License, or (at your option) any later
version. It is distributed in the hope that it will be useful, but WITHOUT ANY
WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR
A PARTICULAR PURPOSE. The full text is in [LICENSE](LICENSE).

Beastwars is not affiliated with or endorsed by id Software. Quake and
Quake III Arena are trademarks of id Software LLC.

## Code this is based on

**Quake III Arena source code**, Copyright (C) 1999-2005 Id Software, Inc.,
released under the GNU General Public License, version 2 or later:
https://github.com/id-Software/Quake-III-Arena

These files are JavaScript ports of parts of it, changed for this game, which
is why Beastwars carries the same licence:

| File | From |
|---|---|
| `shared/pmove.js` | `code/game/bg_pmove.c`, `bg_slidemove.c` |
| `shared/collision.js` | `code/qcommon/cm_trace.c` |
| `shared/bots.js` | `code/game/ai_dmq3.c`, `ai_main.c`, `ai_dmnet.c`, `code/botlib/be_ai_goal.c` |
| `shared/movers.js` | `code/game/g_mover.c`, `g_trigger.c`, `g_target.c` |
| `shared/game.js`, `shared/modes.js` | rules and numbers from `code/game/g_weapon.c`, `g_combat.c`, `g_items.c`, `g_team.c`, `bg_misc.c`, `q_math.c` |
| `shared/q3wave.js` | `code/renderer/tr_shade_calc.c` |
| `client/render/lightgrid.js` | `code/renderer/tr_light.c`, `tr_image.c`, as in ioquake3 |

**ioquake3**, the maintained Quake III Arena engine, GPL version 2 or later:
https://github.com/ioquake/ioq3

ProMode rules, Clan Arena, Freeze Tag and the match commands follow how
Challenge ProMode Arena (CPMA) plays. No CPMA code or data is in this
repository.

## Libraries

| | Licence |
|---|---|
| three.js | MIT |
| ws | MIT |
| esbuild | MIT |
| meshoptimizer | MIT |
| jpeg-js | BSD-3-Clause |
| node-datachannel | MPL-2.0 |
| Chakra Petch, Russo One, Teko (via Fontsource) | SIL Open Font License 1.1 |

## Maps

No Quake 3 maps are in this repository; you supply your own `.pk3` files. The
maps belong to their authors: their readmes are in `client/credits/` and are
shown in the game, with a summary in `server/map-credits.json`. The
`beastwars1on1_*` maps (sources in `tools/mapgen/src/`) are built with
textures from OpenArena (GPL version 2).

## Art and sound

The GPL above covers the source code. The models, textures, sounds and music
in `client/models/`, `client/sounds/` and `tools/beastparts/` are not under
it: they are Copyright (C) 2026 Dag Thomas Olsen, all rights reserved, except
where another source is named. `client/sounds/CREDITS.txt` lists where the
sounds come from (one is from Pixabay under the Pixabay Content License); the
weapon and pickup models in `client/models/item_*` were made with Meshy AI.
