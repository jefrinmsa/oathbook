// Copies the three.js browser modules the dashboard uses into dashboard/dist/vendor/three (the site has no build
// step; an import map points "three" at these files).  node scripts/vendor-three.mjs
import { copyFileSync, mkdirSync } from 'node:fs';
const from = 'node_modules/three/';
const to = 'dashboard/dist/vendor/three/';
mkdirSync(`${to}addons`, { recursive: true });
for (const file of ['build/three.module.js', 'build/three.core.js']) copyFileSync(from + file, to + file.split('/').pop());
for (const file of ['examples/jsm/environments/RoomEnvironment.js', 'examples/jsm/geometries/RoundedBoxGeometry.js']) {
  copyFileSync(from + file, `${to}addons/${file.split('/').pop()}`);
}
copyFileSync(`${from}LICENSE`, `${to}LICENSE`);
console.log('Copied three.js into', to);
