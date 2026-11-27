// The maps. The playable ones are the converted Quake 3 arenas: MAP_LIST
// is filled by server/maplib.js, and their map objects come from the map
// library. getMap finds a map registered by id (the tests' small hand-built
// arenas: test/fixtures/arenas.js); there are none in the game.

const builders = {};
const cache = {};
export const MAP_LIST = [];
export function registerMap(id, build) {
  builders[id] = build;
  delete cache[id];
}
// a map a room can be made on
export function knownMap(id) {
  return MAP_LIST.some((m) => m.id === id) || Object.hasOwn(builders, id);
}
export function getMap(id) {
  if (typeof id !== 'string' || !Object.hasOwn(builders, id)) return null;
  return Object.hasOwn(cache, id) ? cache[id] : (cache[id] = builders[id]());
}
