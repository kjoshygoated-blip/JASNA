import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { buildObject, loadClips, inspectFBX, Game } from './runtime/engine.js';

const { ipcRenderer, shell, webUtils } = require('electron');
const fs = require('fs'), path = require('path'), os = require('os');
const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

let tt;
function toast(msg, kind = 'info') {
  const t = $('#toast'); t.textContent = msg; t.className = 'show ' + kind;
  clearTimeout(tt); tt = setTimeout(() => (t.className = ''), kind === 'err' ? 8000 : 3500);
  $('#status').textContent = msg;
}
addEventListener('error', e => toast('Error: ' + e.message, 'err'));
addEventListener('unhandledrejection', e => toast('Error: ' + (e.reason?.message || e.reason), 'err'));

// ---------------- state ----------------
let project = { name: 'MyGame', settings: { sky: '#87b5e8' }, objects: [] };
let uid = 1, sel = null, game = null, tab = 'props', watcher = null, watchDir = '';
const nodes = new Map(), previews = new Map();
const cur = () => project.objects.find(o => o.id === sel);
const base = (name, extra) => ({ id: uid++, name, type: 'model', pos: [0, 0, 0], rot: [0, 0, 0], scale: [1, 1, 1], anim: {}, clips: [], script: '', ...extra });

// ---------------- viewport ----------------
const vp = $('#vp');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.shadowMap.enabled = true; vp.prepend(renderer.domElement);
const scene = new THREE.Scene(); scene.background = new THREE.Color(project.settings.sky);
scene.add(new THREE.HemisphereLight(0xffffff, 0x444455, 1), new THREE.GridHelper(60, 60, 0x667, 0x334));
const cam = new THREE.PerspectiveCamera(55, 1, 0.05, 5000); cam.position.set(6, 5, 8);
const orbit = new OrbitControls(cam, renderer.domElement); orbit.target.set(0, 1, 0); orbit.enableDamping = true;
const tc = new TransformControls(cam, renderer.domElement);
scene.add(tc.getHelper ? tc.getHelper() : tc);
tc.addEventListener('dragging-changed', e => (orbit.enabled = !e.value));
tc.addEventListener('objectChange', () => {
  const d = cur(), o = d && nodes.get(d.id); if (!o) return;
  d.pos = o.position.toArray().map(n => +n.toFixed(3));
  d.rot = [o.rotation.x, o.rotation.y, o.rotation.z].map(r => +((r * 180) / Math.PI).toFixed(2));
  d.scale = o.scale.toArray().map(n => +n.toFixed(4)); syncTransform();
});
const selBox = new THREE.BoxHelper(new THREE.Object3D(), 0x4f8cff); selBox.visible = false; scene.add(selBox);
function resize() { const w = vp.clientWidth || 1, h = vp.clientHeight || 1; renderer.setSize(w, h); cam.aspect = w / h; cam.updateProjectionMatrix(); }
new ResizeObserver(resize).observe(vp);
const clock = new THREE.Clock();
(function loop() {
  requestAnimationFrame(loop); const dt = clock.getDelta();
  if (game) return;
  previews.forEach(m => m.update(dt)); orbit.update();
  const o = nodes.get(sel); if (o && selBox.visible) selBox.setFromObject(o);
  renderer.render(scene, cam);
})();

const ray = new THREE.Raycaster(); let downAt = null;
renderer.domElement.addEventListener('pointerdown', e => (downAt = [e.clientX, e.clientY]));
renderer.domElement.addEventListener('pointerup', e => {
  if (!downAt || tc.dragging || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 4) return;
  const r = renderer.domElement.getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), cam);
  for (const h of ray.intersectObjects([...nodes.values()], true)) {
    let o = h.object; while (o && o.userData.id == null) o = o.parent;
    if (o) return select(o.userData.id);
  }
  select(null);
});

function frame(id) {
  const o = nodes.get(id); if (!o) return;
  o.updateMatrixWorld(true);
  const b = new THREE.Box3().setFromObject(o); if (b.isEmpty()) return;
  const c = b.getCenter(new THREE.Vector3()), s = Math.max(b.getSize(new THREE.Vector3()).length(), 1);
  const dir = cam.position.clone().sub(orbit.target); if (dir.lengthSq() < 1e-6) dir.set(1, 0.6, 1);
  dir.normalize(); orbit.target.copy(c); cam.position.copy(c).addScaledVector(dir, s * 1.1); orbit.update();
}

// ---------------- objects ----------------
function mount(d) {
  const o = buildObject(d);
  if (d.type === 'light') o.add(new THREE.Mesh(new THREE.SphereGeometry(0.3), new THREE.MeshBasicMaterial({ color: 0xffdd55 })));
  scene.add(o); nodes.set(d.id, o);
  if (d.anim?.idle) preview(d.id, d.anim.idle);
  return o;
}
function remount(d) {
  const old = nodes.get(d.id); if (old) scene.remove(old);
  previews.delete(d.id);
  try { const o = mount(d); if (sel === d.id) tc.attach(o); } catch (e) { toast('Reload failed: ' + e.message, 'err'); }
}
function addObj(d, doSelect = true) {
  try { mount(d); } catch (e) { console.error(e); toast('Could not load "' + d.name + '": ' + e.message, 'err'); return null; }
  project.objects.push(d); refreshList(); if (doSelect) select(d.id); return d;
}
function clearAll() { tc.detach(); nodes.forEach(o => scene.remove(o)); nodes.clear(); previews.clear(); project.objects = []; sel = null; selBox.visible = false; }
function loadProject(p) {
  clearAll(); project = p; uid = Math.max(0, ...p.objects.map(o => o.id)) + 1;
  $('#gname').value = p.name; scene.background = new THREE.Color(p.settings.sky);
  const bad = [];
  p.objects = p.objects.filter(d => { try { mount(d); return true; } catch (e) { bad.push(d.name); return false; } });
  if (bad.length) toast('Missing files, skipped: ' + bad.join(', '), 'err');
  refreshList(); select(null);
}
function newProject() {
  clearAll(); project = { name: 'MyGame', settings: { sky: '#87b5e8' }, objects: [] };
  $('#gname').value = 'MyGame'; scene.background = new THREE.Color('#87b5e8');
  addObj(base('Ground', { type: 'plane', scale: [80, 1, 80], color: '#5a8f4e' }), false);
  addObj(base('Sun', { type: 'light', pos: [10, 20, 10], color: '#ffffff', intensity: 2 }), false);
  select(null);
}
function select(id) {
  sel = id; const o = nodes.get(id), d = cur();
  if (o) tc.attach(o); else tc.detach();
  selBox.visible = !!o && d.type !== 'light'; if (o && selBox.visible) selBox.setFromObject(o);
  refreshList(); inspector();
}
function refreshList() {
  const ic = o => (o.player ? '⭐' : { model: '🧍', box: '🟫', plane: '🟩', light: '💡' }[o.type]);
  $('#list').innerHTML = project.objects.map(o => `<div class="item ${o.id === sel ? 'sel' : ''}" data-id="${o.id}">${ic(o)} ${esc(o.name)}<span class="x" data-del="${o.id}">✕</span></div>`).join('');
  $('#empty').style.display = project.objects.some(o => o.type === 'model') ? 'none' : 'grid';
}
$('#list').onclick = e => {
  const x = e.target.closest('[data-del]'); if (x) return removeObj(+x.dataset.del);
  const i = e.target.closest('.item'); if (i) select(+i.dataset.id);
};
function removeObj(id) {
  const o = nodes.get(id); if (o) scene.remove(o); nodes.delete(id); previews.delete(id);
  project.objects = project.objects.filter(x => x.id !== id); if (sel === id) select(null); else refreshList();
}
function apply(d) {
  const o = nodes.get(d.id); if (!o) return;
  o.position.set(...d.pos); o.rotation.set(...d.rot.map(r => (r * Math.PI) / 180)); o.scale.set(...d.scale);
  if (d.color) { if (o.material) o.material.color.set(d.color); if (o.isLight) o.color.set(d.color); }
  if (o.isLight) o.intensity = d.intensity; o.name = d.name;
}

// ---------------- animation helpers ----------------
function preview(id, name) {
  const o = nodes.get(id); if (!o) return;
  let m = previews.get(id); if (!m) { m = new THREE.AnimationMixer(o); previews.set(id, m); }
  m.stopAllAction(); const c = o.userData.clips.find(c => c.name === name); if (c) m.clipAction(c).play();
}
function autoAnim(d) {
  const names = nodes.get(d.id).userData.clips.map(c => c.name);
  const rx = { idle: /idle|stand|breath/i, walk: /walk/i, run: /run|jog|sprint/i, jump: /jump/i };
  d.anim = d.anim || {};
  for (const k in rx) if (!d.anim[k]) { const n = names.find(n => rx[k].test(n)); if (n) d.anim[k] = n; }
}
const LIB = path.join(process.env.APPDATA || os.homedir(), 'JasonEngine', 'animations');
function importAnimFile(d, f) {
  fs.mkdirSync(LIB, { recursive: true });
  let dest = path.join(LIB, path.basename(f));
  if (fs.existsSync(dest)) dest = path.join(LIB, Date.now() + '_' + path.basename(f));
  fs.copyFileSync(f, dest);
  const clips = loadClips(dest), b = path.basename(f, path.extname(f)).replace(/^\d+_/, '');
  if (!clips.length) { fs.rmSync(dest); return 0; }
  clips.forEach((c, i) => {
    let name = clips.length > 1 ? b + '_' + i : b, n = 2;
    while (d.clips.some(x => x.name === name) || nodes.get(d.id).userData.clips.some(x => x.name === name)) name = b + '_' + n++;
    d.clips.push({ name, file: dest, index: i });
  });
  remount(d); autoAnim(d); apply(d); if (d.anim.idle) preview(d.id, d.anim.idle);
  if (sel === d.id) inspector(); return clips.length;
}
function animTarget() {
  return project.objects.find(o => o.player) || (cur()?.type === 'model' ? cur() : null) ||
    [...project.objects].reverse().find(o => o.type === 'model');
}
function addAnimTo(f) {
  const d = animTarget(); if (!d) return toast('Import your character first, then add animations.', 'err');
  try {
    const n = importAnimFile(d, f);
    n ? toast(`Added animation "${path.basename(f, '.fbx')}" to ${d.name}`, 'ok') : toast(path.basename(f) + ' has no animation inside.', 'err');
  } catch (e) { toast('Animation import failed: ' + e.message, 'err'); }
}
async function watchDownloads(on) {
  watcher?.close(); watcher = null;
  if (!on) { toast('Stopped watching downloads'); return; }
  if (!watchDir) watchDir = await ipcRenderer.invoke('downloads');
  const seen = new Set();
  try {
    watcher = fs.watch(watchDir, (ev, fn) => {
      if (!fn || !/\.fbx$/i.test(fn) || seen.has(fn)) return; seen.add(fn);
      const go = tries => setTimeout(() => {
        try {
          const f = path.join(watchDir, fn), info = inspectFBX(f);
          if (info.meshes > 0 && !info.clips) { toast(fn + ' is a model, not an animation - use Import 3D Model.', 'err'); return; }
          addAnimTo(f);
        } catch (e) { if (tries < 4) go(tries + 1); else toast('Could not read ' + fn + ': ' + e.message, 'err'); }
      }, 1500);
      go(0);
    });
    toast('Watching ' + watchDir + ' for Mixamo downloads...', 'ok');
  } catch (e) { toast('Cannot watch folder: ' + e.message, 'err'); }
  if (tab === 'anim') inspector();
}

// ---------------- import ----------------
function importModel(f) {
  let info; try { info = inspectFBX(f); } catch (e) { return toast('Cannot read ' + path.basename(f) + ': ' + e.message, 'err'); }
  const d = addObj(base(path.basename(f, path.extname(f)), { type: 'model', file: f }), false); if (!d) return;
  const o = nodes.get(d.id); o.updateMatrixWorld(true);
  const h = new THREE.Box3().setFromObject(o).getSize(new THREE.Vector3()).y;
  if (h > 50) { d.scale = [0.01, 0.01, 0.01]; apply(d); }
  autoAnim(d); if (d.anim.idle) preview(d.id, d.anim.idle);
  select(d.id); frame(d.id);
  toast(`Imported ${d.name} (${info.meshes} mesh, ${info.clips} animation${info.clips === 1 ? '' : 's'})`, 'ok');
}
function handleFile(f) {
  if (!/\.fbx$/i.test(f)) return toast('Only .fbx files are supported.', 'err');
  let info; try { info = inspectFBX(f); } catch (e) { return toast('Cannot read file: ' + e.message, 'err'); }
  if (info.meshes === 0 && info.clips > 0) addAnimTo(f); else importModel(f);
}
const pickFbx = async () => { const f = await ipcRenderer.invoke('open', [{ name: 'FBX', extensions: ['fbx'] }]); if (f) handleFile(f); };
['dragenter', 'dragover'].forEach(t => vp.addEventListener(t, e => { e.preventDefault(); vp.classList.add('drag'); }));
['dragleave', 'drop'].forEach(t => vp.addEventListener(t, e => { e.preventDefault(); vp.classList.remove('drag'); }));
vp.addEventListener('drop', e => {
  for (const file of e.dataTransfer.files) {
    let p = ''; try { p = webUtils.getPathForFile(file); } catch { p = file.path; }
    if (p) handleFile(p);
  }
});

// ---------------- inspector ----------------
const TEMPLATE = `// Runs once when the game starts
function onStart(api) {
  api.log('Hello from ' + api.object.name);
}

// Runs every frame (dt = seconds since last frame)
function onUpdate(api, dt) {
  // api.object.rotation.y += dt;           // spin this object
  // if (api.input.isDown('KeyE')) api.play('Waving');   // play an animation
  // api.find('Door').position.y += dt;     // find another object by name
  // api.player().position                  // the main character
}`;
const v3 = (k, a) => `<div class="v3">${['X', 'Y', 'Z'].map((l, i) => `<div><b style="color:${['#f66', '#6d6', '#6af'][i]}">${l}</b><input type="number" step="any" data-p="${k}.${i}" value="${a[i]}"></div>`).join('')}</div>`;

function inspector() {
  const d = cur(), el = $('#insp'), tabsEl = $('#tabs');
  if (!d) {
    tabsEl.innerHTML = '';
    el.innerHTML = `<div class="card"><b>Quick start</b><ol><li><b>Import</b> your map (.fbx)</li><li><b>Import</b> your character</li><li>Select the character → tick <b>Main character</b></li><li><b>Animation</b> tab → get animations from <b>Mixamo</b></li><li>Press <b>▶ Play</b>, then <b>📦 Export .exe</b></li></ol></div>
      <div class="f"><label>Sky color</label><input type="color" data-p="sky" value="${project.settings.sky}"></div>
      <p class="hint">Mouse: left-drag rotate · right-drag pan · scroll zoom. Keys: W move, E rotate, R scale, F focus, Delete remove.</p>`;
    return;
  }
  const list = [['props', 'Properties']];
  if (d.type === 'model') list.push(['anim', 'Animation']);
  list.push(['script', 'Script']);
  if (!list.some(t => t[0] === tab)) tab = 'props';
  tabsEl.innerHTML = list.map(([k, l]) => `<button class="tab ${k === tab ? 'on' : ''}" data-tab="${k}">${l}</button>`).join('');
  el.innerHTML = tab === 'props' ? propsHTML(d) : tab === 'anim' ? animHTML(d) : scriptHTML(d);
}
function propsHTML(d) {
  let h = `<div class="f"><label>Name</label><input data-p="name" value="${esc(d.name)}"></div>
    <div class="f"><label>Position</label>${v3('pos', d.pos)}</div><div class="f"><label>Rotation (degrees)</label>${v3('rot', d.rot)}</div>
    <div class="f"><label>Scale</label>${v3('scale', d.scale)}<div style="margin-top:5px"><input type="number" step="any" data-p="uni" placeholder="Uniform scale (all axes)"></div></div>`;
  if (d.type !== 'model') h += `<div class="f"><label>Color</label><input type="color" data-p="color" value="${d.color || '#cccccc'}"></div>`;
  if (d.type === 'light') h += `<div class="f"><label>Brightness</label><input type="number" step="0.1" data-p="intensity" value="${d.intensity}"></div>`;
  h += `<label class="cb"><input type="checkbox" data-p="solid" ${d.solid ? 'checked' : ''}> Solid (character collides / can stand on it)</label>`;
  if (d.type === 'model') {
    h += `<h4>Character</h4><label class="cb"><input type="checkbox" data-p="player" ${d.player ? 'checked' : ''}> ⭐ Main character (you control it)</label>`;
    if (d.player) h += `<div class="f"><label>Move speed</label><input type="number" step="any" data-p="speed" value="${d.speed || 3}"></div>
      <div class="f"><label>Facing offset (degrees) - set 180 if it walks backwards</label><input type="number" data-p="faceOffset" value="${d.faceOffset || 0}"></div>
      <label class="cb"><input type="checkbox" data-p="inPlace" ${d.inPlace !== false ? 'checked' : ''}> Lock root motion (animations stay in place)</label>`;
  }
  return h + `<button class="btn block" data-act="focus" style="margin-top:8px">🔍 Focus on this</button>`;
}
function animHTML(d) {
  const names = nodes.get(d.id)?.userData.clips.map(c => c.name) || [];
  const slot = k => `<div class="f"><label>${k[0].toUpperCase() + k.slice(1)}</label><select data-p="anim.${k}"><option value="">(none)</option>${names.map(n => `<option ${d.anim?.[k] === n ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></div>`;
  return `<div class="card"><b>Get animations from Mixamo</b>
    <ol><li>Click the button, log in, <b>upload your character</b></li><li>Pick an animation → <b>Download</b></li><li>Format <b>FBX</b>, Skin <b>Without Skin</b></li><li>It appears here automatically ✔</li></ol>
    <button class="btn pur block" data-act="mixamo">🌐 Open Mixamo</button>
    <label class="cb" style="margin-top:10px"><input type="checkbox" id="watch" ${watcher ? 'checked' : ''}> Auto-add FBX files I download</label>
    <div class="hint">${watcher ? '✔ Watching: ' + esc(watchDir) : 'Turn this on before downloading.'}</div>
    <button class="btn sm" data-act="watchdir" style="margin-top:6px">Change download folder</button>
    <button class="btn sm" data-act="addAnim" style="margin-top:6px">+ Add animation file…</button></div>
    <h4>Animations on ${esc(d.name)} (${names.length})</h4>
    ${names.map(n => `<div class="row"><button data-act="pv" data-n="${esc(n)}" title="Preview">▶</button><span>${esc(n)}</span>${d.clips.some(c => c.name === n) ? `<button data-act="rm" data-n="${esc(n)}" title="Remove">✕</button>` : ''}</div>`).join('') || '<p class="hint">None yet. Add some from Mixamo.</p>'}
    <h4>Used while playing</h4>${['idle', 'walk', 'run', 'jump'].map(slot).join('')}
    <p class="hint">Extra animations can be played from scripts: <code>api.play('Name')</code></p>`;
}
function scriptHTML(d) {
  return `<p class="hint">JavaScript for <b>${esc(d.name)}</b>. Define <code>onStart(api)</code> and/or <code>onUpdate(api, dt)</code>.</p>
    <textarea spellcheck="false" data-p="script" placeholder="// write code here">${esc(d.script)}</textarea>
    <button class="btn" data-act="tpl" style="margin-top:8px">Insert example code</button>
    <p class="hint">api: <code>object</code> <code>scene</code> <code>camera</code> <code>input.isDown('KeyE')</code> <code>find('Name')</code> <code>player()</code> <code>play('Anim')</code> <code>log()</code> <code>time</code></p>`;
}
function syncTransform() {
  const d = cur(); if (!d) return;
  document.querySelectorAll('#insp input[data-p^="pos."],#insp input[data-p^="rot."],#insp input[data-p^="scale."]').forEach(i => {
    const [k, n] = i.dataset.p.split('.'); i.value = d[k][+n];
  });
}

$('#insp').addEventListener('input', e => {
  const el = e.target;
  if (el.id === 'watch') return watchDownloads(el.checked);
  const p = el.dataset.p; if (!p) return;
  if (p === 'sky') { project.settings.sky = el.value; scene.background = new THREE.Color(el.value); return; }
  const d = cur(); if (!d) return;
  const v = el.type === 'checkbox' ? el.checked : el.type === 'number' ? parseFloat(el.value) || 0 : el.value;
  if (p === 'uni') { if (v > 0) { d.scale = [v, v, v]; apply(d); syncTransform(); } return; }
  const parts = p.split('.'); let t = d;
  for (let i = 0; i < parts.length - 1; i++) t = t[parts[i]] ??= {};
  t[parts.at(-1)] = v;
  if (p === 'player') { if (v) project.objects.forEach(o => { if (o !== d) o.player = false; }); refreshList(); inspector(); }
  if (p === 'name') refreshList();
  if (p.startsWith('anim.')) preview(d.id, v);
  if (p === 'inPlace') remount(d);
  apply(d);
});
$('#insp').addEventListener('keydown', e => {
  if (e.key === 'Tab' && e.target.tagName === 'TEXTAREA') {
    e.preventDefault(); const t = e.target, s = t.selectionStart;
    t.setRangeText('  ', s, t.selectionEnd, 'end'); t.dispatchEvent(new Event('input', { bubbles: true }));
  }
});
document.addEventListener('click', async e => {
  const t = e.target.closest('[data-tab],[data-act]'); if (!t) return;
  const d = cur();
  if (t.dataset.tab) { tab = t.dataset.tab; return inspector(); }
  switch (t.dataset.act) {
    case 'focus': return d && frame(d.id);
    case 'mixamo': return shell.openExternal('https://www.mixamo.com');
    case 'addAnim': { const f = await ipcRenderer.invoke('open', [{ name: 'FBX', extensions: ['fbx'] }]); if (f) addAnimTo(f); return; }
    case 'watchdir': { const f = await ipcRenderer.invoke('folder'); if (f) { watchDir = f; if (watcher) await watchDownloads(true); else inspector(); } return; }
    case 'pv': return d && preview(d.id, t.dataset.n);
    case 'rm': { if (!d) return; d.clips = d.clips.filter(c => c.name !== t.dataset.n);
      for (const k in d.anim) if (d.anim[k] === t.dataset.n) d.anim[k] = ''; remount(d); apply(d); return inspector(); }
    case 'tpl': if (d) { d.script = TEMPLATE; inspector(); } return;
  }
});

// ---------------- toolbar ----------------
const setMode = m => { tc.setMode(m); [['gT', 'translate'], ['gR', 'rotate'], ['gS', 'scale']].forEach(([id, mm]) => $('#' + id).classList.toggle('on', mm === m)); };
$('#gT').onclick = () => setMode('translate'); $('#gR').onclick = () => setMode('rotate'); $('#gS').onclick = () => setMode('scale');
$('#gF').onclick = () => { const d = cur(); if (d) frame(d.id); };
addEventListener('keydown', e => {
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
  if (game) { if (e.key === 'Escape' && !document.pointerLockElement) stopGame(); return; }
  if (e.key === 'w') setMode('translate'); if (e.key === 'e') setMode('rotate'); if (e.key === 'r') setMode('scale');
  if (e.key === 'f') $('#gF').click();
  if (e.key === 'Delete' && sel != null) removeObj(sel);
});
$('#imp').onclick = pickFbx; $('#imp2').onclick = pickFbx;
$('#mx2').onclick = () => shell.openExternal('https://www.mixamo.com');
$('#dup').onclick = () => {
  const d = cur(); if (!d) return toast('Select something first');
  const c = JSON.parse(JSON.stringify(d)); c.id = uid++; c.name += ' copy'; c.pos[0] += 1; c.player = false; addObj(c);
};
$('#gname').oninput = e => (project.name = e.target.value);
$('#new').onclick = async () => { if (await ipcRenderer.invoke('confirm', 'Start a new project? Unsaved changes will be lost.')) newProject(); };
$('#save').onclick = async () => {
  const f = await ipcRenderer.invoke('save', project.name + '.json'); if (!f) return;
  fs.writeFileSync(f, JSON.stringify(project, null, 1)); toast('Saved ' + f, 'ok');
};
$('#open').onclick = async () => {
  const f = await ipcRenderer.invoke('open', [{ name: 'Project', extensions: ['json'] }]); if (!f) return;
  try { loadProject(JSON.parse(fs.readFileSync(f, 'utf8'))); toast('Opened ' + f, 'ok'); } catch (e) { toast('Open failed: ' + e.message, 'err'); }
};

function stopGame() { if (!game) return; const ov = game.el; game.dispose(); game = null; ov.remove(); }
$('#play').onclick = () => {
  if (game) return;
  if (!project.objects.some(o => o.player)) toast('No ⭐ Main character set - you will only see the scene.');
  const ov = document.createElement('div'); ov.style.cssText = 'position:fixed;inset:0;z-index:99;background:#000';
  document.body.append(ov);
  try { game = new Game(ov, JSON.parse(JSON.stringify(project))); } catch (e) { ov.remove(); return toast('Play failed: ' + e.message, 'err'); }
  const b = document.createElement('button'); b.className = 'btn'; b.textContent = '■ Stop (Esc)';
  b.style.cssText = 'position:absolute;right:14px;top:14px;z-index:100'; b.onclick = stopGame; ov.append(b);
};
$('#export').onclick = async () => {
  if (!project.objects.some(o => o.type === 'model')) return toast('Import at least one model first.', 'err');
  const dir = await ipcRenderer.invoke('folder'); if (!dir) return;
  toast('Exporting... copying runtime (a few seconds)');
  setTimeout(async () => {
    try { const r = await ipcRenderer.invoke('export', project, dir); toast('Exported! ' + r.exe, 'ok'); shell.showItemInFolder(r.exe); }
    catch (e) { toast('Export failed: ' + e.message, 'err'); }
  }, 50);
};

newProject(); resize(); window.__ready = true;
