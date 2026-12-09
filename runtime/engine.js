// Jason Engine runtime - used by the editor's Play button AND by exported games.
import * as THREE from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';

const fs = window.require('fs'), path = window.require('path');
const res = p => (path.isAbsolute(p) ? p : path.join(window.APPDIR, p));
const rad = d => (d * Math.PI) / 180;

function loadFBX(p) {
  const f = res(p), b = fs.readFileSync(f);
  const ab = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  return new FBXLoader().parse(ab, 'file:///' + path.dirname(f).replace(/\\/g, '/') + '/');
}
const animCache = new Map();
export function loadClips(p) {
  if (!animCache.has(p)) animCache.set(p, loadFBX(p).animations);
  return animCache.get(p);
}

export function inspectFBX(p) {
  const g = loadFBX(p); let meshes = 0;
  g.traverse(c => { if (c.isMesh) meshes++; });
  animCache.set(p, g.animations);
  return { meshes, clips: g.animations.length };
}

const mat = c => new THREE.MeshStandardMaterial({ color: c || '#cccccc', roughness: 0.9 });

// Match Mixamo bone names between character and animation files, and optionally lock root motion.
const strip = s => s.replace(/^mixamorig[:_]?/i, '');
function fixClips(o, clips, d) {
  const bones = new Map();
  o.traverse(n => { if (n.name) bones.set(strip(n.name), n.name); });
  for (const c of clips) for (const t of c.tracks) {
    const i = t.name.indexOf('.'); if (i < 0) continue;
    const node = t.name.slice(0, i), rest = t.name.slice(i), real = bones.get(strip(node));
    if (real && real !== node) t.name = real + rest;
    if (d.player && d.inPlace !== false && /^hips\.position$/i.test(strip(node) + rest)) {
      const v = t.values; for (let k = 0; k < v.length; k += 3) { v[k] = v[0]; v[k + 2] = v[2]; }
    }
  }
}

export function buildObject(d) {
  let o, clips = [];
  if (d.type === 'model') {
    o = loadFBX(d.file);
    clips = o.animations.map(c => c.clone());
    o.traverse(c => { if (c.isMesh) { c.castShadow = c.receiveShadow = true; c.frustumCulled = false; } });
  } else if (d.type === 'box') {
    o = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat(d.color)); o.castShadow = o.receiveShadow = true;
  } else if (d.type === 'plane') {
    o = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), mat(d.color)); o.receiveShadow = true;
  } else if (d.type === 'light') {
    o = new THREE.DirectionalLight(d.color || '#ffffff', d.intensity ?? 2);
    o.castShadow = true; o.shadow.mapSize.set(2048, 2048);
    Object.assign(o.shadow.camera, { left: -30, right: 30, top: 30, bottom: -30, far: 200 });
  } else o = new THREE.Group();
  for (const c of d.clips || []) {
    const a = loadClips(c.file)[c.index || 0];
    if (a) { const k = a.clone(); k.name = c.name; clips.push(k); }
  }
  if (d.type === 'model') fixClips(o, clips, d);
  o.name = d.name;
  o.position.set(...d.pos);
  o.rotation.set(...d.rot.map(rad));
  o.scale.set(...d.scale);
  o.userData.clips = clips; o.userData.id = d.id;
  return o;
}

export class Game {
  constructor(el, proj) {
    this.el = el; this.proj = proj;
    this.keys = new Set(); this.mixers = []; this.scripts = []; this.solids = []; this.byName = {};
    this.time = 0; this.yaw = Math.PI; this.pitch = 0.35; this.dist = 5; this.logs = [];
    if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
    const r = this.renderer = new THREE.WebGLRenderer({ antialias: true });
    r.shadowMap.enabled = true; r.setPixelRatio(Math.min(devicePixelRatio, 2));
    el.appendChild(r.domElement);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:absolute;left:10px;top:10px;color:#fff;font:13px monospace;text-shadow:0 1px 2px #000;white-space:pre-wrap;pointer-events:none;z-index:5';
    el.appendChild(this.hud);
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(proj.settings?.sky || '#87b5e8');
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x444455, 1));
    this.camera = new THREE.PerspectiveCamera(60, 1, 0.05, 3000);
    this.camera.position.set(0, 5, 10); this.camera.lookAt(0, 1, 0);
    this.clock = new THREE.Clock();

    for (const d of proj.objects) {
      try { this.addObject(d); } catch (e) { this.log('Load error (' + d.name + '): ' + e.message); }
    }
    this.log('WASD move | Shift run | Space jump | click to look around');

    this.onKD = e => { this.keys.add(e.code); if (e.code === 'Space') e.preventDefault(); };
    this.onKU = e => this.keys.delete(e.code);
    this.onMM = e => {
      if (document.pointerLockElement !== r.domElement) return;
      this.yaw -= e.movementX * 0.003;
      this.pitch = Math.max(-0.3, Math.min(1.3, this.pitch + e.movementY * 0.003));
    };
    this.onWh = e => { this.dist = Math.max(1.5, Math.min(15, this.dist + e.deltaY * 0.005)); };
    this.onClick = () => r.domElement.requestPointerLock?.();
    addEventListener('keydown', this.onKD); addEventListener('keyup', this.onKU);
    document.addEventListener('mousemove', this.onMM);
    r.domElement.addEventListener('wheel', this.onWh);
    r.domElement.addEventListener('click', this.onClick);
    this.ro = new ResizeObserver(() => this.resize()); this.ro.observe(el); this.resize();
    this.loop = () => {
      this.raf = requestAnimationFrame(this.loop);
      const dt = Math.min(this.clock.getDelta(), 0.05);
      this.time += dt; this.step(dt);
      this.renderer.render(this.scene, this.camera);
    };
    this.loop();
  }

  log(...a) {
    this.logs.push(a.join(' ')); if (this.logs.length > 8) this.logs.shift();
    this.hud.textContent = this.logs.join('\n');
  }
  resize() {
    const w = this.el.clientWidth || 1, h = this.el.clientHeight || 1;
    this.renderer.setSize(w, h); this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
  }

  addObject(d) {
    const o = buildObject(d), clips = o.userData.clips;
    this.scene.add(o); this.byName[d.name] = o;
    if (d.solid) this.solids.push(o);
    if (d.type === 'model') {
      if (d.player) this.player = this.initPlayer(d, o, clips);
      else if (d.anim?.idle) {
        const m = new THREE.AnimationMixer(o); this.mixers.push(m);
        const c = clips.find(c => c.name === d.anim.idle); if (c) m.clipAction(c).play();
      }
    }
    if (d.script && d.script.trim()) this.addScript(d, o);
  }

  initPlayer(d, o, clips) {
    const mixer = o.userData.mixer = new THREE.AnimationMixer(o); this.mixers.push(mixer);
    const actions = {};
    for (const k of ['idle', 'walk', 'run', 'jump']) {
      const c = clips.find(c => c.name === d.anim?.[k]);
      if (c) actions[k] = mixer.clipAction(c);
    }
    if (actions.jump) { actions.jump.setLoop(THREE.LoopOnce); actions.jump.clampWhenFinished = true; }
    return { d, obj: o, actions, cur: null, vel: 0, onGround: true };
  }

  addScript(d, o) {
    try {
      const fn = new Function('THREE', 'api', d.script +
        '\n;return {onStart: typeof onStart==="function"?onStart:null, onUpdate: typeof onUpdate==="function"?onUpdate:null};');
      const api = { object: o, scene: this.scene, camera: this.camera, game: this, THREE, time: 0,
        input: { isDown: c => this.keys.has(c) },
        play: n => this.playClip(o, n), find: n => this.byName[n], player: () => this.player?.obj, log: (...a) => this.log(...a) };
      const h = fn(THREE, api);
      this.scripts.push({ h, api, name: d.name });
      h.onStart?.(api);
    } catch (e) { this.log('Script error in ' + d.name + ': ' + e.message); }
  }

  playClip(o, name) {
    const c = o.userData.clips.find(c => c.name === name);
    if (!c) return this.log('No animation named "' + name + '"');
    let m = o.userData.mixer;
    if (!m) { m = o.userData.mixer = new THREE.AnimationMixer(o); this.mixers.push(m); }
    const a = m.clipAction(c).reset(); a.setLoop(THREE.LoopOnce); a.clampWhenFinished = false;
    const p = this.player;
    if (p && p.obj === o) { p.cur?.fadeOut(0.15); a.fadeIn(0.15).play(); p.cur = a; p.lockUntil = this.time + c.duration; }
    else a.play();
  }

  play(p, name) {
    const next = p.actions[name] || (name === 'run' ? p.actions.walk : null) || p.actions.idle;
    if (p.cur === next) return;
    const prev = p.cur; p.cur = next;
    prev?.fadeOut(0.2);
    next?.reset().fadeIn(0.2).play();
  }

  step(dt) {
    const p = this.player, k = this.keys;
    if (p) {
      const o = p.obj, pos = o.position, R = 0.4, H = 1.8;
      const ix = (k.has('KeyD') ? 1 : 0) - (k.has('KeyA') ? 1 : 0);
      const iz = (k.has('KeyW') ? 1 : 0) - (k.has('KeyS') ? 1 : 0);
      const moving = ix || iz, run = k.has('ShiftLeft') || k.has('ShiftRight');
      if (moving) {
        const len = Math.hypot(ix, iz), sy = Math.sin(this.yaw), cy = Math.cos(this.yaw);
        const mx = (-sy * iz + cy * ix) / len, mz = (-cy * iz - sy * ix) / len;
        const speed = (p.d.speed || 3) * (run ? 1.8 : 1);
        pos.x += mx * speed * dt; pos.z += mz * speed * dt;
        const target = Math.atan2(mx, mz) + rad(p.d.faceOffset || 0);
        const diff = ((target - o.rotation.y + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
        o.rotation.y += diff * Math.min(1, dt * 12);
      }
      let ground = 0;
      for (const s of this.solids) {
        const b = new THREE.Box3().setFromObject(s);
        if (pos.y < b.max.y - 0.35 && pos.y + H > b.min.y &&
            pos.x > b.min.x - R && pos.x < b.max.x + R && pos.z > b.min.z - R && pos.z < b.max.z + R) {
          const dl = pos.x - (b.min.x - R), dr = (b.max.x + R) - pos.x, db = pos.z - (b.min.z - R), df = (b.max.z + R) - pos.z;
          const m = Math.min(dl, dr, db, df);
          if (m === dl) pos.x = b.min.x - R; else if (m === dr) pos.x = b.max.x + R;
          else if (m === db) pos.z = b.min.z - R; else pos.z = b.max.z + R;
        }
        if (pos.x > b.min.x && pos.x < b.max.x && pos.z > b.min.z && pos.z < b.max.z && pos.y >= b.max.y - 0.35)
          ground = Math.max(ground, b.max.y);
      }
      if (k.has('Space') && p.onGround) { p.vel = 7; p.onGround = false; }
      p.vel -= 22 * dt; pos.y += p.vel * dt;
      if (pos.y <= ground) { pos.y = ground; p.vel = 0; p.onGround = true; }
      else if (pos.y > ground + 0.05) p.onGround = false;
      if (this.time >= (p.lockUntil || 0)) this.play(p, !p.onGround ? 'jump' : moving ? (run ? 'run' : 'walk') : 'idle');

      const t = pos.clone(); t.y += 1.5; const cp = Math.cos(this.pitch);
      this.camera.position.set(t.x + Math.sin(this.yaw) * cp * this.dist, t.y + Math.sin(this.pitch) * this.dist,
        t.z + Math.cos(this.yaw) * cp * this.dist);
      this.camera.lookAt(t);
    }
    for (const m of this.mixers) m.update(dt);
    for (const s of this.scripts) {
      if (!s.h.onUpdate || s.err) continue;
      s.api.time = this.time;
      try { s.h.onUpdate(s.api, dt); } catch (e) { s.err = true; this.log('Script error in ' + s.name + ': ' + e.message); }
    }
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    removeEventListener('keydown', this.onKD); removeEventListener('keyup', this.onKU);
    document.removeEventListener('mousemove', this.onMM);
    if (document.pointerLockElement) document.exitPointerLock();
    this.ro.disconnect(); this.renderer.dispose();
    this.renderer.domElement.remove(); this.hud.remove();
  }
}
