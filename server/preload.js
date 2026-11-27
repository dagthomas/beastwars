// The client's static import graph, for <link rel="modulepreload"> in the
// page: without it the browser finds each module only after downloading the
// one that imports it, one round trip per level of the graph. Dynamic
// imports and workers are left to load when they're needed.

import fs from 'node:fs';
import path from 'node:path';

// import ... from '...', import '...', export ... from '...'
const IMPORT = /(?:^|[;}\n])\s*(?:import|export)\s*(?:[\w$*{},\s]+?\s*from\s*)?['"]([^'"\n]+)['"]/g;

// mounts: [[url prefix, dir]] as the server serves them; importMap: bare
// specifier (or prefix ending in /) -> url
export function moduleGraph(mounts, importMap, entryUrl) {
  const toFile = (url) => {
    for (const [prefix, dir] of mounts) if (url.startsWith(prefix)) return path.join(dir, url.slice(prefix.length));
    return null;
  };
  const resolve = (spec, from) => {
    if (importMap[spec]) return importMap[spec];
    for (const [k, v] of Object.entries(importMap)) if (k.endsWith('/') && spec.startsWith(k)) return v + spec.slice(k.length);
    if (spec.startsWith('/')) return spec;
    if (spec.startsWith('.')) return new URL(spec, 'http://x' + from).pathname;
    return null;
  };
  const seen = new Set(), order = [];
  const visit = (url) => {
    if (seen.has(url)) return;
    seen.add(url);
    const file = toFile(url);
    let src;
    try { src = fs.readFileSync(file, 'utf8'); } catch { return; }
    // (comments out first, so a commented-out import isn't followed)
    src = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\'"`])\/\/.*$/gm, '$1');
    for (const m of src.matchAll(IMPORT)) {
      const dep = resolve(m[1], url);
      if (dep) visit(dep);
    }
    order.push(url);
  };
  visit(entryUrl);
  return order.filter((u) => u !== entryUrl);
}

// the page with a modulepreload link for each module, ahead of `</head>`
export function withPreloads(html, urls) {
  const links = urls.map((u) => `<link rel="modulepreload" href="${u}">`).join('\n');
  return html.replace('</head>', `${links}\n</head>`);
}
