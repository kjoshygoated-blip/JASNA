// Copies the parts of three.js we need into /vendor (the packager strips node_modules/three/examples).
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const src = path.join(root, 'node_modules', 'three'), dst = path.join(root, 'vendor', 'three');
fs.rmSync(dst, { recursive: true, force: true });
fs.mkdirSync(path.join(dst, 'build'), { recursive: true });
for (const f of ['three.module.js', 'three.core.js'])
  if (fs.existsSync(path.join(src, 'build', f))) fs.copyFileSync(path.join(src, 'build', f), path.join(dst, 'build', f));
const jsm = path.join(dst, 'examples', 'jsm');
fs.mkdirSync(path.join(jsm, 'loaders'), { recursive: true });
fs.copyFileSync(path.join(src, 'examples/jsm/loaders/FBXLoader.js'), path.join(jsm, 'loaders/FBXLoader.js'));
for (const d of ['controls', 'curves', 'libs', 'utils'])
  fs.cpSync(path.join(src, 'examples/jsm', d), path.join(jsm, d), { recursive: true });
for (const must of ['build/three.module.js', 'examples/jsm/loaders/FBXLoader.js', 'examples/jsm/controls/OrbitControls.js', 'examples/jsm/controls/TransformControls.js'])
  if (!fs.existsSync(path.join(dst, must))) throw new Error('vendor copy failed: ' + must);
console.log('vendor/three ready');
