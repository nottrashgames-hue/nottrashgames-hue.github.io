// Speedrun maps: make obstacle-course maps in VR, test them, publish them, and race them with a
// top-50 leaderboard per map. Three components, one per scene:
//
//   Map Browser   (menu panel)   the list of published maps, with how many people are in each one.
//                                Put it on the same entity as the Menu Screen: it takes over that panel
//                                when PLAY is pressed (MENU brings the buttons back). Press a map to play it.
//   Speedrun Map  (Map scene)    plays the map picked in the browser. Every map has its own public
//                                servers (lobbies of up to 10). Touch the START orb to start the
//                                clock, touch the FINISH orb to stop it: your time goes on the board.
//   Map Maker     (Create scene) builds a map. You are not a gorilla here: you float.
//
// Map Maker controls (VR):
//   Grip (one hand)          grab the air and pull yourself around
//   Both grips               pinch your hands together to grow, pull them apart to shrink
//   Trigger                  point and pull to select; drag the gizmo handles; drag a shape to move it
//                            (the thumbstick on that hand pushes it away / pulls it closer)
//   Y (left)                 menu: add shapes, place the spawn / start / finish, pick a tool,
//                            colour, undo, test, publish
//   X (left)                 undo
//   Right thumbstick         snap turn
// Desktop: WASD fly, Space up, C down, mouse look, left click = trigger, Tab = menu, Z = undo.
//
// To publish, a map needs a spawn point, a START orb and a FINISH orb, and you have to beat it in
// test mode (the map can't change after the test). Maps are saved on Supabase (maps / runs tables).
import * as THREE from 'three';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { Component } from '/gorilla/engine/Component.js';
import { TouchPanel, PALETTE, tone, mix, roundRect, drawIcon } from '/gorilla/engine/components/TouchPanel.js';
import { PixelFont } from '/gorilla/engine/ui/PixelFont.js';
import { assetUrl } from '/gorilla/engine/Assets.js';

const SCENES = {
  menu: 'assets/scenes/Main.scene.json',
  play: 'assets/scenes/Map.scene.json',
  create: 'assets/scenes/Create.scene.json',
};
const DRAFT_KEY = 'canopy.mapDraft';
const PICK_KEY = 'canopy.mapPick';
const COLORS = ['#c9ced6', '#f4f4f2', '#6b7280', '#2f343d', '#d9434b', '#e8833a', '#f0c04a', '#9bd65c', '#2fb873', '#5aa9ff', '#3a6ff0', '#8b5cf6', '#7a4a2a'];
const RECENT_KEY = 'canopy.recentColors';
const PLAYED_KEY = 'canopy.played';   // maps you played on this device, newest first
const KEYS = ['1234567890', 'QWERTYUIOP', 'ASDFGHJKL', 'ZXCVBNM'];
const GRID = 0.25;
const SHAPES = ['cube', 'sphere', 'pyramid', 'cylinder', 'cone'];
const UP = new THREE.Vector3(0, 1, 0);
const AXES = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)];
const AXIS_COLORS = [0xff4d5e, 0x5dff7a, 0x4da3ff];
const { green: GREEN, blue: BLUE, red: RED, grey: GREY, slate: SLATE, yellow: YELLOW, light: LIGHT, orange: ORANGE } = PALETTE;

// ---------------------------------------------------------------- colour picker
// The spectrum: hue across, light at the top, full colour in the middle, dark at the bottom.
// The same maths as the drawn gradients, so the colour you touch is the colour you get.
const hueRGB = (h) => { const f = (n) => { const k = (n + h * 6) % 6; return 1 - Math.max(0, Math.min(k, 4 - k, 1)); }; return [f(5), f(3), f(1)]; };
const LIGHT_TOP = 0.95, DARK_BOTTOM = 0.92;
const hex = (rgb) => '#' + rgb.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('');
function spectrumAt(u, v) {
  const base = hueRGB(Math.min(u, 0.9999)).map((c) => c * 255);
  const w = v < 0.5 ? LIGHT_TOP * (1 - 2 * v) : 0, b = v > 0.5 ? DARK_BOTTOM * (2 * v - 1) : 0;
  return hex(base.map((c) => (c * (1 - w) + 255 * w) * (1 - b)));
}
const greyAt = (v) => hex([0, 0, 0].map(() => 255 - v * 240));
function loadRecent() {
  try { const r = JSON.parse(localStorage.getItem(RECENT_KEY) || 'null'); if (Array.isArray(r) && r.length) return r.slice(0, 5); } catch { /* ignore */ }
  return ['#c9ced6', '#d9434b', '#f0c04a', '#2fb873', '#3a6ff0'];
}

// ---------------------------------------------------------------- small helpers
export function formatTime(ms) {
  if (!Number.isFinite(ms)) return '--';
  const s = Math.max(0, ms) / 1000, m = Math.floor(s / 60);
  return m ? `${m}:${(s - m * 60).toFixed(3).padStart(6, '0')}` : s.toFixed(3);
}
const r3 = (v) => Math.round(v * 1000) / 1000;
const snapTo = (v, g) => Math.round(v / g) * g;
const findComp = (scene, type) => { for (const e of scene.entities()) { const c = e.components.find((x) => x.typeName === type); if (c) return c; } return null; };
// go back to the menu scene with the map browser open
const openBrowser = (engine) => { window.canopyOpenBrowser = true; return engine.loadScene(SCENES.menu); };
// maps you played lately (ids)
const playedMaps = () => { try { const a = JSON.parse(localStorage.getItem(PLAYED_KEY) || '[]'); return Array.isArray(a) ? a.filter((x) => typeof x === 'string') : []; } catch { return []; } };
const rememberPlayed = (id) => { try { localStorage.setItem(PLAYED_KEY, JSON.stringify([id, ...playedMaps().filter((x) => x !== id)].slice(0, 12))); } catch { /* storage is full */ } };
// 1234 -> 1.2k
const shortCount = (n) => (n >= 1e6 ? (n / 1e6).toFixed(n < 1e7 ? 1 : 0) + 'm' : n >= 1000 ? (n / 1000).toFixed(n < 1e4 ? 1 : 0) + 'k' : String(n)).replace('.0', '');
const pickMap = (map) => { window.canopyMapPick = map; try { sessionStorage.setItem(PICK_KEY, JSON.stringify(map)); } catch { /* ignore */ } };
function pickedMap() {
  const url = new URLSearchParams(location.search).get('map');
  if (window.canopyMapPick?.id) return window.canopyMapPick;
  try { const m = JSON.parse(sessionStorage.getItem(PICK_KEY) || 'null'); if (m?.id) return m; } catch { /* ignore */ }
  return url ? { id: url } : null;
}
async function ensureProfileOnline(engine) {
  const p = engine.profile;
  if (!p._synced) await p.saveNow();
  return p;
}
function beep(freq = 660, time = 0.12, vol = 0.15, type = 'square') {
  try {
    const ac = (window.canopyAudio ||= THREE.AudioContext.getContext());   // shared, so the camera can record it
    if (ac.state === 'suspended') ac.resume();
    const o = ac.createOscillator(), g = ac.createGain();
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(vol, ac.currentTime); g.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + time);
    o.connect(g).connect(ac.destination); o.start(); o.stop(ac.currentTime + time + 0.02);
  } catch { /* no audio */ }
}
// The start and finish sounds (Kenney, CC0: see assets/audio/run-sounds-credits.txt). Loaded once; until
// they're ready (or if they can't load) the old beeps play instead.
const RUN_SOUNDS = { ready: ['assets/audio/run-ready.ogg', 0.5], go: ['assets/audio/run-go.ogg', 0.55], finish: ['assets/audio/run-finish.ogg', 0.7], missed: ['assets/audio/run-missed.ogg', 0.6] };
const runBuffers = {};
let runSoundsLoading = false;
function loadRunSounds() {
  if (runSoundsLoading) return;
  runSoundsLoading = true;
  try {
    const ac = (window.canopyAudio ||= THREE.AudioContext.getContext());
    for (const [k, [url]] of Object.entries(RUN_SOUNDS)) {
      fetch(assetUrl(url)).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(r.status))).then((b) => ac.decodeAudioData(b)).then((buf) => { runBuffers[k] = buf; }).catch(() => {});
    }
  } catch { /* no audio */ }
}
function runSound(name, fallback) {
  const buf = runBuffers[name];
  if (!buf) { fallback(); return; }
  try {
    const ac = (window.canopyAudio ||= THREE.AudioContext.getContext());
    if (ac.state === 'suspended') ac.resume();
    const src = ac.createBufferSource(), g = ac.createGain();
    src.buffer = buf; g.gain.value = RUN_SOUNDS[name][1];
    src.connect(g).connect(ac.destination); src.start();
  } catch { /* no audio */ }
}
function buzz(player, strength = 0.6, ms = 60) {
  for (let i = 0; i < 2; i++) player?.gripFor?.(i)?.userData.source?.gamepad?.hapticActuators?.[0]?.pulse?.(strength, ms);
}
// Block materials (the map maker's Build tab). They only change how a block plays: it looks like any other block.
const MATERIALS = {
  slippery: { label: 'Slippery', icon: 'ice', tint: '#9fe6ff' },
  bouncy: { label: 'Bouncy', icon: 'bouncy', tint: '#ff9f4a' },
  respawn: { label: 'Respawn', icon: 'skull', tint: '#ff6b6b' },
};

// Moving blocks: a block (or a group) can slide to a second point and back, forever. The speed you set
// is its top speed: it speeds up and slows down at each end and waits there a moment. Everyone sees
// it in the same place, because where it is comes from the clock, not from when you joined.
const MOVE_MIN = 0.5, MOVE_MAX = 12, MOVE_RAMP = 0.6, MOVE_WAIT = 0.5, MOVE_DEFAULT = 3;
const MOVE_PRESETS = [['Slow', 1.5], ['Medium', 3], ['Fast', 6], ['Crazy', 10]];
const clampSpeed = (v) => Math.min(MOVE_MAX, Math.max(MOVE_MIN, Math.round((Number(v) || MOVE_DEFAULT) * 2) / 2));
const worldClock = () => Date.now() / 1000;
function pathShape(D, V) {
  const a = V / MOVE_RAMP, t1 = Math.min(MOVE_RAMP, Math.sqrt(D / a)), vp = a * t1, tc = Math.max(0, D - a * t1 * t1) / vp;
  return { a, t1, vp, tc, T: 2 * t1 + tc };
}
// how far along the path (0..D) and how fast along it (+ = towards the end point) at time t (seconds)
function pathAt(D, V, t) {
  if (!(D > 1e-6)) return { s: 0, v: 0 };
  const { a, t1, vp, tc, T } = pathShape(D, V), P = 2 * (T + MOVE_WAIT);
  let u = ((t % P) + P) % P, back = false;
  if (u >= T + MOVE_WAIT) { u -= T + MOVE_WAIT; back = true; }
  let d, v;
  if (u >= T) { d = D; v = 0; }
  else if (u < t1) { d = 0.5 * a * u * u; v = a * u; }
  else if (u < t1 + tc) { d = 0.5 * a * t1 * t1 + vp * (u - t1); v = vp; }
  else { const r = T - u; d = D - 0.5 * a * r * r; v = a * r; }
  return back ? { s: D - d, v: -v } : { s: d, v };
}

// Orbs: a run only counts (time saved, test passed) if you touch every one of them. They show only
// while your clock runs, vanish once touched, and show through walls as a dither pattern.
const ORB_R = 0.3, ORB_COLOR = '#c7a6ff';
// drawn only where something is in front of it, every other pixel: a see-through dither
function ditherMaterial(color) {
  const m = new THREE.MeshBasicMaterial({ color, toneMapped: false, depthWrite: false, depthFunc: THREE.GreaterDepth });
  m.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace('void main() {', 'void main() {\n  if (mod(floor(gl_FragCoord.x) + floor(gl_FragCoord.y), 2.0) < 1.0) discard;');
  };
  m.customProgramCacheKey = () => 'canopy-dither';
  return m;
}

// ---------------------------------------------------------------- block textures
// Every block has a texture under its own colour (concrete unless another one is picked): a black and
// white picture that lightens and darkens the colour, so the block keeps the colour picked. It's mapped
// from the block's own sides and scaled with it, so it doesn't stretch on big blocks and it rides along
// on moving ones. Each is loaded the first time a block uses it.
// lo / hi: what black and white do to the colour. size: metres before it repeats.
const TEXTURES = {
  concrete: { label: 'Concrete', file: 'Concrete.jpg', lo: 0.625, hi: 1.375, size: 2 },
  wood: { label: 'Wood', file: 'Wood.jpg', lo: 0.5, hi: 1.5, size: 2 },
  metal: { label: 'Metal', file: 'DiamondPlate.jpg', lo: 0.55, hi: 1.45, size: 2.5 },
  checker: { label: 'Checker', file: 'Checker.jpg', lo: 0.12, hi: 1.12, size: 2 },
  grass: { label: 'Grass', file: 'Grass.jpg', lo: 0.5, hi: 1.5, size: 2 },
  dirt: { label: 'Dirt', file: 'Dirt.jpg', lo: 0.55, hi: 1.45, size: 2 },
  stone: { label: 'Stone', file: 'Stone.jpg', lo: 0.45, hi: 1.55, size: 3 },
};
const texKey = (k) => (Object.hasOwn(TEXTURES, k) ? k : 'concrete');
const blockTex = {};   // key -> { map, ready }
function blockTexture(k) {
  if (blockTex[k]) return blockTex[k];
  const t = (blockTex[k] = {});
  t.ready = new Promise((done) => {
    t.map = new THREE.TextureLoader().load(assetUrl('assets/textures/' + TEXTURES[k].file), done, undefined, () => { console.warn('Block texture missing:', k); done(); });
  });
  t.map.colorSpace = THREE.NoColorSpace;
  t.map.wrapS = t.map.wrapT = THREE.RepeatWrapping;
  t.map.anisotropy = 4;
  return t;
}
// give a block's material a texture (its shader is made once; after that only the picture is swapped)
function texturedMaterial(m, k) {
  const { lo, hi, size } = TEXTURES[k = texKey(k)], map = blockTexture(k).map;
  if (m.blockTex) { m.blockTex.uBlockTex.value = map; m.blockTex.uBlockSet.value.set(lo, hi, 1 / size); return m; }
  m.blockTex = { uBlockTex: { value: map }, uBlockSet: { value: new THREE.Vector3(lo, hi, 1 / size) } };
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, m.blockTex);
    sh.vertexShader = sh.vertexShader
      .replace('void main() {', 'varying vec3 vCPos;\nvarying vec3 vCNrm;\nvoid main() {')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
  mat4 cM = modelMatrix;
  #ifdef USE_INSTANCING
    cM = cM * instanceMatrix;
  #endif
  vCPos = position * vec3(length(cM[0].xyz), length(cM[1].xyz), length(cM[2].xyz));
  vCNrm = normal;`);
    sh.fragmentShader = sh.fragmentShader
      .replace('void main() {', 'uniform sampler2D uBlockTex;\nuniform vec3 uBlockSet;\nvarying vec3 vCPos;\nvarying vec3 vCNrm;\nvoid main() {')
      .replace('#include <map_fragment>', `#include <map_fragment>
  {
    vec3 cw = abs(normalize(vCNrm)); cw *= cw; cw *= cw; cw /= cw.x + cw.y + cw.z;
    vec3 cp = vCPos * uBlockSet.z;
    float cg = texture2D(uBlockTex, cp.zy).r * cw.x + texture2D(uBlockTex, cp.xz).r * cw.y + texture2D(uBlockTex, cp.xy).r * cw.z;
    diffuseColor.rgb *= mix(uBlockSet.x, uBlockSet.y, cg);
  }`);
  };
  m.customProgramCacheKey = () => 'canopy-block';
  return m;
}

// ---------------------------------------------------------------- marker looks
const START_COLOR = '#3ddc84', FINISH_COLOR = '#ffc83d';
const SPAWN_ARM_DROP = -1.15;   // radians the spawn preview's arms are lowered from the model's T-pose
// A see-through bubble: clear in the middle and bright at the rim, so it reads as a ball from any side.
function bubbleMaterial(color, strength = 1) {
  return new THREE.ShaderMaterial({
    uniforms: { color: { value: new THREE.Color(color) }, strength: { value: strength } },
    vertexShader: 'varying vec3 vN; varying vec3 vV;\n' +
      'void main() { vec4 mv = modelViewMatrix * vec4(position, 1.0); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }',
    fragmentShader: 'uniform vec3 color; uniform float strength; varying vec3 vN; varying vec3 vV;\n' +
      'void main() { float rim = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.4);\n' +
      '  gl_FragColor = vec4(mix(color, vec3(1.0), rim * 0.5), (0.12 + rim * 0.88) * strength);\n' +
      '  #include <colorspace_fragment>\n}',
    transparent: true, depthWrite: false,
  });
}
// a soft round glow behind a marker
let glowTex = null;
function glowSprite(color, size, opacity = 0.55) {
  if (!glowTex) {
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const g = c.getContext('2d'), r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.3, 'rgba(255,255,255,0.45)'); r.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = r; g.fillRect(0, 0, 128, 128);
    glowTex = new THREE.CanvasTexture(c); glowTex.colorSpace = THREE.SRGBColorSpace;
  }
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color, opacity, transparent: true, depthWrite: false, toneMapped: false }));
  sp.scale.setScalar(size);
  return sp;
}
// a chunky 3D icon (play arrow or star) that spins inside a marker
function iconMesh(kind, color) {
  const sh = new THREE.Shape();
  if (kind === 'play') { sh.moveTo(-0.3, -0.38); sh.lineTo(0.4, 0); sh.lineTo(-0.3, 0.38); sh.closePath(); }
  else for (let i = 0; i < 10; i++) {
    const a = Math.PI / 2 + i * Math.PI / 5, r = i % 2 ? 0.2 : 0.46;
    if (i) sh.lineTo(Math.cos(a) * r, Math.sin(a) * r); else sh.moveTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  const geo = new THREE.ExtrudeGeometry(sh, { depth: 0.12, bevelEnabled: true, bevelThickness: 0.05, bevelSize: 0.05, bevelSegments: 3 });
  geo.center();
  const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.35, roughness: 0.35 }));
  // turned to face whoever is looking (each eye in VR), with a little wobble, so it never shows edge-on
  const at = new THREE.Vector3(), eye = new THREE.Vector3();
  m.userData.wobble = 0;
  m.onBeforeRender = (r, sc, cam) => {
    m.parent.getWorldPosition(at); eye.setFromMatrixPosition(cam.matrixWorld);
    m.rotation.y = Math.atan2(eye.x - at.x, eye.z - at.z) + m.userData.wobble;
    m.updateMatrixWorld();
    m.modelViewMatrix.multiplyMatrices(cam.matrixWorldInverse, m.matrixWorld);
    m.normalMatrix.getNormalMatrix(m.modelViewMatrix);
  };
  return m;
}
// a black and white checkered band around the finish
function checkerBand() {
  const cols = 40, c = document.createElement('canvas'); c.width = cols * 8; c.height = 16;
  const g = c.getContext('2d');
  for (let x = 0; x < cols; x++) for (let y = 0; y < 2; y++) { g.fillStyle = (x + y) % 2 ? '#15171c' : '#ffffff'; g.fillRect(x * 8, y * 8, 8, 8); }
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.magFilter = THREE.NearestFilter; tex.anisotropy = 4;
  return new THREE.Mesh(new THREE.CylinderGeometry(1.02, 1.02, 0.3, 80, 1, true), new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide, toneMapped: false }));
}

function emptyMap() {
  return {
    v: 1,
    shapes: [{ t: 'cube', p: [0, -0.25, 0], q: [0, 0, 0, 1], s: [8, 0.5, 8], c: '#94b0c2' }],
    spawn: { p: [0, 0, 2.5], yaw: 0 },
    start: null,
    end: null,
  };
}

// ---------------------------------------------------------------- maps saved on this device
// Every map you make lives here first (localStorage, so on a Quest it stays on the headset).
// { id, title, map, testMs, testedSig, publishedId, updated }. publishedId: the online copy, if any.
const LOCAL_KEY = 'canopy.localMaps';
const DEVICE = /OculusBrowser|Quest|Pico/i.test(navigator.userAgent) || /Android/i.test(navigator.userAgent) ? 'headset' : 'device';
const LocalMaps = {
  all() {
    let list;
    try { list = JSON.parse(localStorage.getItem(LOCAL_KEY) || 'null'); } catch { list = null; }
    if (!Array.isArray(list)) { list = this.migrate(); this.write(list); }
    return list.sort((a, b) => (b.updated || 0) - (a.updated || 0));
  },
  get(id) { return this.all().find((m) => m.id === id) || null; },
  byPublished(id) { return this.all().find((m) => m.publishedId === id) || null; },
  put(entry) {
    const list = this.all().filter((m) => m.id !== entry.id);
    list.unshift({ ...entry, updated: Date.now() });
    return this.write(list);
  },
  remove(id) { return this.write(this.all().filter((m) => m.id !== id)); },
  write(list) {
    try { localStorage.setItem(LOCAL_KEY, JSON.stringify(list)); return true; } catch { return false; }
  },
  newId() { return 'local-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); },
  blank() { return { id: this.newId(), title: '', map: emptyMap(), testMs: null, testedSig: null, publishedId: null }; },
  // the drafts from before maps were kept as a list
  migrate() {
    const out = [];
    const take = (raw, publishedId = null) => {
      try {
        const d = JSON.parse(raw || 'null');
        if (d?.map) out.push({ id: this.newId(), title: d.title || '', map: d.map, testMs: d.testMs ?? null, testedSig: d.testedSig ?? null, publishedId, updated: Date.now() - out.length });
      } catch { /* ignore */ }
    };
    take(localStorage.getItem(DRAFT_KEY));
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith('canopy.mapEdit.')) take(localStorage.getItem(k), k.slice('canopy.mapEdit.'.length));
    }
    return out;
  },
};
// an id for a block or orb, so friends building together can say which one changed
function newU() { return Math.random().toString(36).slice(2, 10).padEnd(8, '0'); }

function timeAgo(t) {
  const s = Math.max(0, (Date.now() - (t || 0)) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  const d = Math.floor(s / 86400);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

// ================================================================= the map in the scene
// Builds a map's shapes (with colliders) and its spawn / start / finish markers as entities.
class MapWorld {
  constructor(scene, editing) {
    this.scene = scene;
    this.editing = editing;
    this.root = scene.createEntity(editing ? 'Map (editing)' : 'Map');
    this.items = [];          // { kind: 'shape'|'spawn'|'start'|'end', t?, c?, entity, pick: [meshes] }
    this.markers = { spawn: null, start: null, end: null, board: null };
  }

  // a fresh id unless this one is free
  uid(u) {
    this.uids ||= new Set();
    let v = typeof u === 'string' && /^[a-z0-9]{1,12}$/.test(u) && !this.uids.has(u) ? u : newU();
    while (this.uids.has(v)) v = newU();
    this.uids.add(v);
    return v;
  }

  clear() {
    this.uids = new Set();
    for (const it of this.items) { this.dropFx(it); this.scene.destroy(it.entity); }
    this.running = false;
    this.items = [];
    this.markers = { spawn: null, start: null, end: null, board: null };
  }

  destroy() { this.clear(); this.scene.destroy(this.root); }

  load(data) {
    this.clear();
    for (const s of data?.shapes || []) this.addShape(s);
    for (const k of ['spawn', 'start', 'end', 'board']) if (data?.[k]) this.setMarker(k, data[k]);
    for (const o of Array.isArray(data?.orbs) ? data.orbs : []) this.addOrb(o);
  }

  addShape(d) {
    const e = this.scene.createEntity('Shape', this.root);
    const t = SHAPES.includes(d.t) ? d.t : 'cube';
    const mr = e.addComponent('MeshRenderer', { shape: t === 'cube' ? 'box' : t, color: d.c || COLORS[0], roughness: 0.9 });
    if (t === 'cube') e.addComponent('BoxCollider');
    else e.addComponent('MeshCollider');
    const o = e.object;
    o.position.fromArray(d.p || [0, 0, 0]);
    o.quaternion.fromArray(d.q || [0, 0, 0, 1]).normalize();
    o.scale.fromArray(d.s || [1, 1, 1]);
    const it = { kind: 'shape', t, c: d.c || COLORS[0], entity: e, renderer: mr, pick: [mr.mesh], g: Number.isInteger(d.g) ? d.g : null, u: this.uid(d.u) };
    this.items.push(it);
    this.setTexture(it, d.tx);
    this.setMaterial(it, d.m);
    this.setOpacity(it, d.o);
    const mv = Array.isArray(d.mv) && d.mv.length === 3 && d.mv.every(Number.isFinite) ? new THREE.Vector3().fromArray(d.mv) : null;
    this.setMotion(it, mv, d.sp);
    return it;
  }

  get orbs() { return this.items.filter((i) => i.kind === 'orb'); }

  addOrb(d) {
    const e = this.scene.createEntity('Orb', this.root);
    const vis = new THREE.Group();
    const gemGeo = new THREE.OctahedronGeometry(ORB_R * 0.5, 0).scale(1, 1.4, 1);
    const gem = new THREE.Mesh(gemGeo, new THREE.MeshStandardMaterial({ color: ORB_COLOR, emissive: ORB_COLOR, emissiveIntensity: 0.4, roughness: 0.2, flatShading: true }));
    const halo = new THREE.Mesh(new THREE.SphereGeometry(ORB_R, 32, 16), bubbleMaterial(ORB_COLOR, 0.7));
    const glow = glowSprite(ORB_COLOR, ORB_R * 2.4, 0.4);
    const ghost = new THREE.Mesh(gemGeo, ditherMaterial(ORB_COLOR));
    ghost.renderOrder = 60;   // after the things that hide it, so it knows they're in front
    vis.add(glow, gem, halo, ghost);
    e.object.add(vis);
    e.object.position.fromArray(d?.p || [0, 0, 0]);
    const it = { kind: 'orb', entity: e, vis, gem, ghost, pick: [halo], phase: Math.random() * 6.28, g: Number.isInteger(d?.g) ? d.g : null, u: this.uid(d?.u) };
    this.items.push(it);
    return it;
  }

  // A block's material: null (normal), 'slippery', 'bouncy' or 'respawn'. The player's physics
  // reads it from the entity (GorillaPlayer: entity.surface).
  setMaterial(it, m) {
    if (it.kind !== 'shape') return;
    it.m = MATERIALS[m] ? m : null;
    it.entity.surface = it.m;
  }

  setColor(it, c) {
    if (it.kind !== 'shape') return;
    it.c = c;
    it.renderer.color = c;
    it.renderer.apply();
    if (it.fx) this.tintFx(it);
  }

  // What a block looks like under its colour: a key of TEXTURES.
  setTexture(it, k) {
    if (it.kind !== 'shape') return;
    it.tx = texKey(k);
    texturedMaterial(it.renderer.ownMaterial, it.tx);
  }

  // How see-through a block is: o = 1 solid ... 0 invisible (still solid to touch). While you build,
  // an invisible block still shows faintly so you can find it; in a test run and in play it's the real thing.
  setOpacity(it, o) {
    if (it.kind !== 'shape') return;
    it.o = Number.isFinite(Number(o)) ? Math.min(1, Math.max(0, Math.round(Number(o) * 20) / 20)) : 1;
    this.applyLook(it);
  }

  applyLook(it) {
    const shown = (this.editing && !this.running) || this.reveal ? Math.max(it.o, 0.2) : it.o, mr = it.renderer;
    if (mr.opacity === shown && mr.castShadow === it.o > 0.6) return;
    mr.opacity = shown; mr.castShadow = it.o > 0.6;
    mr.apply();
    mr.mesh.visible = shown > 0.001;
  }

  // A moving block: mv is where its second point is (from where it sits), sp its top speed in m/s.
  // null = it stays put.
  setMotion(it, mv, sp = it.sp) {
    if (it.kind !== 'shape') return;
    it.mv = mv && mv.lengthSq() > 1e-4 ? mv.clone() : null;
    it.sp = clampSpeed(sp);
    if (!it.mv && it.home) { it.entity.object.position.copy(it.home); it.home = null; }
    if (!it.mv && it.entity.moveVel) { it.entity.moveVel.set(0, 0, 0); it.entity.moveDelta.set(0, 0, 0); }
    if (this.editing) { if (it.mv) this.makeFx(it); else this.dropFx(it); }
  }

  // staff flying in a map see its invisible blocks faintly, like in the map maker
  setReveal(on) {
    if (this.reveal === !!on) return;
    this.reveal = !!on;
    for (const it of this.items) if (it.kind === 'shape') this.applyLook(it);
  }

  get maxSpeed() { return this.items.reduce((v, it) => (it.mv ? Math.max(v, it.sp) : v), 0); }

  // Move the moving blocks to where they are now. Called once a frame after everything else, so the
  // physics picks up the new places at the start of the next frame. Each one's entity gets
  // moveDelta (how far it moved this frame) and moveVel (its speed): the player rides on those.
  move(now = worldClock()) {
    if (!this.running) { this.running = true; for (const it of this.items) if (it.kind === 'shape') this.applyLook(it); }
    for (const it of this.items) {
      if (!it.mv) continue;
      const e = it.entity, o = e.object, first = !it.home;
      if (first) it.home = o.position.clone();
      const D = it.mv.length(), { s, v } = pathAt(D, it.sp, now);
      const target = it.home.clone().addScaledVector(it.mv, s / D);
      e.moveDelta ||= new THREE.Vector3(); e.moveVel ||= new THREE.Vector3();
      if (first) e.moveDelta.set(0, 0, 0); else e.moveDelta.subVectors(target, o.position);
      e.moveVel.copy(it.mv).multiplyScalar(v / D);
      o.position.copy(target);
    }
  }

  // back to where they were built (the map maker, after a test run)
  stopMoving() {
    if (!this.running) return;
    this.running = false;
    for (const it of this.items) if (it.kind === 'shape') this.applyLook(it);
    for (const it of this.items) {
      if (it.home) { it.entity.object.position.copy(it.home); it.home = null; }
      if (it.entity.moveVel) { it.entity.moveVel.set(0, 0, 0); it.entity.moveDelta.set(0, 0, 0); }
    }
  }

  // Editing: its path as a dashed line with arrows, a see-through copy at the end point (grab it to
  // move the end point) and a faint copy riding along it at its real speed.
  makeFx(it) {
    if (it.fx) return;
    const geo = it.renderer.mesh.geometry, group = new THREE.Group();
    const endMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.38, depthWrite: false, toneMapped: false });
    const end = new THREE.Mesh(geo, endMat);
    end.renderOrder = 6;
    const edgeGeo = new THREE.EdgesGeometry(geo, 30);
    const edges = new THREE.LineSegments(edgeGeo, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, toneMapped: false }));
    end.add(edges);
    const riderMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.2, depthWrite: false, toneMapped: false });
    const rider = new THREE.Mesh(geo, riderMat);
    rider.add(new THREE.LineSegments(edgeGeo, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.35, toneMapped: false })));
    const lineGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -1)]);
    const line = new THREE.Line(lineGeo, new THREE.LineDashedMaterial({ color: 0xffffff, dashSize: 0.22, gapSize: 0.14, transparent: true, opacity: 0.9, toneMapped: false, depthTest: false }));
    line.renderOrder = 7; line.frustumCulled = false;
    const arrowGeo = new THREE.ConeGeometry(0.07, 0.18, 12);
    const arrowMat = new THREE.MeshBasicMaterial({ color: 0xffd24a, toneMapped: false, depthTest: false, transparent: true });
    const arrows = [0, 1, 2].map(() => { const a = new THREE.Mesh(arrowGeo, arrowMat); a.renderOrder = 8; return a; });
    group.add(line, end, rider, ...arrows);
    this.root.object.add(group);
    const pickItem = { kind: 'pathGhost', owner: it, pick: [end] };
    it.fx = { group, end, rider, line, arrows, endMat, riderMat, pickItem, dispose: [endMat, riderMat, edgeGeo, lineGeo, line.material, arrowGeo, arrowMat, edges.material, rider.children[0].material] };
    this.tintFx(it);
  }

  tintFx(it) {
    const c = new THREE.Color(it.c).lerp(new THREE.Color('#ffffff'), 0.35);
    it.fx.endMat.color.copy(c); it.fx.riderMat.color.copy(c);
  }

  dropFx(it) {
    if (!it.fx) return;
    it.fx.group.removeFromParent();
    for (const x of it.fx.dispose) x.dispose();
    it.fx = null;
  }

  updateFx(t) {
    const q = new THREE.Quaternion();
    for (const it of this.items) {
      const f = it.fx;
      if (!f) continue;
      f.group.visible = !this.running;
      if (this.running) continue;
      const o = it.entity.object, D = it.mv.length(), dir = it.mv.clone().divideScalar(D);
      for (const m of [f.end, f.rider]) { m.quaternion.copy(o.quaternion); m.scale.copy(o.scale); }
      f.end.position.copy(o.position).add(it.mv);
      f.rider.position.copy(o.position).addScaledVector(dir, pathAt(D, it.sp, t).s);
      const pos = f.line.geometry.attributes.position;
      pos.setXYZ(0, o.position.x, o.position.y, o.position.z); pos.setXYZ(1, f.end.position.x, f.end.position.y, f.end.position.z);
      pos.needsUpdate = true; f.line.computeLineDistances();
      q.setFromUnitVectors(UP, dir);
      const k = THREE.MathUtils.clamp(D / 4, 0.5, 1.6);
      f.arrows.forEach((a, i) => {
        a.position.copy(o.position).addScaledVector(it.mv, (i + 1) / 4);
        a.quaternion.copy(q); a.scale.setScalar(k);
        a.material.opacity = 0.65 + 0.35 * Math.sin(t * 5 - i * 1.2);
      });
    }
  }


  setMarker(kind, d) {
    let it = this.markers[kind];
    if (!it) {
      const e = this.scene.createEntity({ spawn: 'Spawn Point', start: 'Speedrun Start', end: 'Speedrun Finish', board: 'Leaderboard Spot' }[kind], this.root);
      it = { kind, entity: e, pick: [] };
      if (kind === 'board') {
        // where the map's leaderboard goes. Editing: a preview of it you can select and move.
        if (this.editing) {
          const panel = e.addComponent(BoardPreview);
          it.panel = panel;
          it.pick = [panel.mesh];
        }
      } else if (kind === 'spawn') {
        const pad = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 0.06, 24), new THREE.MeshBasicMaterial({ color: 0x41a6f6, transparent: true, opacity: 0.7, toneMapped: false }));
        pad.position.y = 0.03;
        const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.4, 4).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }));
        arrow.position.set(0, 0.12, -0.3);
        e.object.add(pad, arrow);
        it.pick = [pad, arrow];
        it.visuals = [pad, arrow];
        if (this.editing) this.addSpawnGhost(it);
      } else {
        const color = kind === 'start' ? START_COLOR : FINISH_COLOR;
        const orb = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), bubbleMaterial(color));
        const glow = glowSprite(color, 3.2, 0.45);
        const icon = iconMesh(kind === 'start' ? 'play' : 'star', kind === 'start' ? '#ffffff' : FINISH_COLOR);
        icon.scale.setScalar(1.05);
        e.object.add(glow, icon, orb);
        if (kind === 'end') { it.band = checkerBand(); e.object.add(it.band); }
        it.orb = orb; it.icon = icon; it.glow = glow;
        it.pick = [orb];
      }
      this.markers[kind] = it;
      this.items.push(it);
    }
    const o = it.entity.object;
    o.position.fromArray(d.p || [0, 0, 0]);
    if (kind === 'spawn' || kind === 'board') o.rotation.set(0, d.yaw || 0, 0);
    else { o.quaternion.identity(); o.scale.setScalar(Math.max(0.1, d.r || 0.6)); }
    this.layoutLabel(it);
    return it;
  }

  // keep an orb's label the same size above it whatever the orb's size
  layoutLabel() {}

  // A see-through copy of the player's model standing on the spawn, so you can judge the map's size
  // while you build. It's the size your own avatar is right now (desktop or VR).
  addSpawnGhost(it) {
    const av = findComp(this.scene, 'GorillaAvatar');
    const model = av?.model?.model || 'assets/models/Cool Dude - finished.glb';
    const e = this.scene.createEntity('Spawn Preview', it.entity);
    const mr = e.addComponent('ModelRenderer', { model, castShadow: false });
    e.object.rotation.y = Math.PI;   // the model faces +Z, the spawn faces -Z
    it.ghost = e; it.ghostAvatar = av;
    mr.ready.then(() => {
      const pick = [];
      mr.root?.traverse((o) => {
        if (!o.isMesh) return;
        const tint = (m) => {
          const c = m.clone(); c.transparent = true; c.opacity = 0.5; c.depthWrite = true;
          if (c.color) c.color.lerp(new THREE.Color('#cfe8ff'), 0.5);
          if (c.emissive) { c.emissive.set('#5aa9ff'); c.emissiveIntensity = 0.35; }
          return c;
        };
        o.material = Array.isArray(o.material) ? o.material.map(tint) : tint(o.material);
        o.castShadow = false; o.renderOrder = 5;
        pick.push(o);
      });
      it.pick = [...it.pick, ...pick];
      // arms relaxed down by its sides instead of the model's T-pose
      for (const [name, side] of [[av?.leftUpperArm || 'UpperArm.L', 1], [av?.rightUpperArm || 'UpperArm.R', -1]]) {
        const b = mr.findNode(name);
        if (b) b.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), side * SPAWN_ARM_DROP));
      }
      // stand it on its lowest point (the model's origin isn't at its feet)
      e.object.scale.setScalar(1); e.object.position.set(0, 0, 0); e.object.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(mr.root);
      it.ghostFloor = box.isEmpty() ? 0 : box.min.y - it.entity.object.getWorldPosition(new THREE.Vector3()).y;
    });
  }

  // a friend changed this block: the same block, put the way they have it
  updateShape(it, d) {
    const o = it.entity.object;
    if (it.home) { o.position.copy(it.home); it.home = null; }
    o.position.fromArray(d.p || [0, 0, 0]);
    o.quaternion.fromArray(d.q || [0, 0, 0, 1]).normalize();
    o.scale.fromArray(d.s || [1, 1, 1]);
    if ((d.c || COLORS[0]) !== it.c) this.setColor(it, d.c || COLORS[0]);
    if (texKey(d.tx) !== it.tx) this.setTexture(it, d.tx);
    this.setMaterial(it, d.m);
    this.setOpacity(it, d.o);
    it.g = Number.isInteger(d.g) ? d.g : null;
    const mv = Array.isArray(d.mv) && d.mv.length === 3 && d.mv.every(Number.isFinite) ? new THREE.Vector3().fromArray(d.mv) : null;
    this.setMotion(it, mv, d.sp);
  }

  remove(it) {
    this.uids?.delete(it.u);
    this.dropFx(it);
    this.items = this.items.filter((x) => x !== it);
    if (it.kind in this.markers) this.markers[it.kind] = null;
    this.scene.destroy(it.entity);
  }

  serialize() {
    const out = { v: 1, shapes: [], spawn: null, start: null, end: null };
    const yawOf = (o) => r3(new THREE.Euler().setFromQuaternion(o.quaternion, 'YXZ').y);
    for (const it of this.items) {
      const o = it.entity.object;
      if (it.kind === 'shape') out.shapes.push({ u: it.u, t: it.t, p: (it.home || o.position).toArray().map(r3), q: o.quaternion.toArray().map((v) => Math.round(v * 1e5) / 1e5), s: o.scale.toArray().map(r3), c: it.c, ...(it.tx !== 'concrete' ? { tx: it.tx } : {}), ...(it.m ? { m: it.m } : {}), ...(it.g != null ? { g: it.g } : {}), ...(it.o < 1 ? { o: it.o } : {}), ...(it.mv ? { mv: it.mv.toArray().map(r3), sp: it.sp } : {}) });
      else if (it.kind === 'spawn' || it.kind === 'board') out[it.kind] = { p: o.position.toArray().map(r3), yaw: yawOf(o) };
      else if (it.kind === 'orb') (out.orbs ||= []).push({ u: it.u, p: o.position.toArray().map(r3), ...(it.g != null ? { g: it.g } : {}) });
      else out[it.kind] = { p: o.position.toArray().map(r3), r: r3(o.scale.x) };
    }
    return out;
  }

  // lowest point of the map (falling far below it sends you back to the spawn)
  get bottom() {
    let y = Infinity;
    const box = new THREE.Box3();
    for (const it of this.items) {
      if (it.kind === 'board' || it.kind === 'orb') continue;
      box.setFromObject(it.entity.object);
      let low = box.min.y;
      if (it.mv) low += (it.home ? it.home.y - it.entity.object.position.y : 0) + Math.min(0, it.mv.y);   // the lower end of its path
      if (low < y) y = low;
    }
    return Number.isFinite(y) ? y : 0;
  }

  animate(t) {
    if (this.editing) this.updateFx(worldClock());
    for (const it of this.items) if (it.kind === 'orb') {
      it.vis.position.y = Math.sin(t * 2 + it.phase) * 0.06;
      it.gem.rotation.y = it.ghost.rotation.y = t * 1.6 + it.phase;
    }
    for (const k of ['start', 'end']) {
      const it = this.markers[k];
      if (!it) continue;
      it.icon.userData.wobble = Math.sin(t * 1.6 + (k === 'end' ? 1.5 : 0)) * 0.45;
      it.icon.position.y = Math.sin(t * 2 + (k === 'end' ? 1.5 : 0)) * 0.06;
      it.glow.material.opacity = 0.4 + Math.sin(t * 3) * 0.08;
      if (it.band) { it.band.rotation.y = -t * 0.35; it.band.rotation.z = Math.sin(t * 0.8) * 0.12; }
    }
    const sp = this.markers.spawn;
    if (sp?.ghost && sp.ghostFloor != null) {
      const k = (sp.ghostAvatar?.currentScale || sp.ghostAvatar?.modelScale || 0.5) * (this.ghostRatio || 1);
      sp.ghost.object.scale.setScalar(k);
      sp.ghost.object.position.y = -sp.ghostFloor * k;
    }
  }
}

// ================================================================= timing a run
// Touch START (head or a hand) to start the clock (touching it again restarts it), touch FINISH to stop.
class RunClock {
  constructor(world, player, onFinish) {
    loadRunSounds();
    this.world = world; this.player = player; this.onFinish = onFinish;
    this.running = false; this.t0 = 0; this.last = null; this.best = null;
    this.message = null;      // { text, color, until }
    this.inStart = false;
    this.bottom = world.bottom;
    this.claimed = new Set();   // orbs touched this run
    this.showOrbs();
  }

  // orbs show only during a run, and not once you've touched them
  showOrbs() { for (const o of this.world.orbs) o.entity.object.visible = this.running && !this.claimed.has(o); }

  near(c, r) {
    const p = this.player;
    const pts = [[p.headPosition(), p.headRadius || 0.2], [p.lastHand[0], p.minimumRaycastDistance || 0.05, 0], [p.lastHand[1], p.minimumRaycastDistance || 0.05, 1]];
    return pts.some(([pt, rad, hand]) => pt && !(hand !== undefined && p.isStretched?.(hand)) && pt.distanceTo(c) < r + rad);
  }

  touching(kind) {
    const it = this.world.markers[kind];
    if (!it) return false;
    return this.near(it.entity.object.position, it.entity.object.scale.x);
  }

  get elapsed() { return this.running ? performance.now() - this.t0 : null; }

  // the run's trace: [ms since the start, x, y, z] of your head ~10 times a second, plus each orb touch
  sample(t) { const h = this.player.headPosition(), r = (v) => Math.round(v * 100) / 100; return [Math.round(t), r(h.x), r(h.y), r(h.z)]; }
  record(t) {
    if (t < this.nextSample) return;
    this.trace.push(this.sample(t));
    this.nextSample = t + this.every;
    if (this.trace.length > 5000) {   // a very long run: keep every other sample from here on
      this.trace = this.trace.filter((_, i, a) => i % 2 === 0 || i === a.length - 1);
      this.every *= 2;
    }
  }

  update() {
    const p = this.player;
    if (!p?.lastHand) return;
    const inStart = this.touching('start');
    if (inStart) {
      if (!this.inStart) { runSound('ready', () => beep(520, 0.1)); buzz(p, 0.4, 40); }
      this.running = true;
      this.t0 = performance.now();
      this.trace = [this.sample(0)]; this.hits = []; this.every = 100; this.nextSample = 100;
      this.message = null;
      this.claimed.clear();
      this.showOrbs();
    } else if (this.inStart && this.running) {
      runSound('go', () => beep(880, 0.15));
    }
    this.inStart = inStart;
    if (this.running) {
      const t = performance.now() - this.t0;
      if (!inStart) this.record(t);
      for (const o of this.world.orbs) {
        if (this.claimed.has(o) || !this.near(o.entity.object.position, ORB_R)) continue;
        this.claimed.add(o);
        if (this.hits.length < 500) this.hits.push(this.sample(t));
        o.entity.object.visible = false;
        beep(1175, 0.07, 0.1, 'sine');
      }
    }
    if (this.running && !inStart && this.touching('end')) {
      const ms = Math.round(performance.now() - this.t0);
      const missed = this.world.orbs.length - this.claimed.size;
      this.running = false;
      this.showOrbs();
      if (missed > 0) {   // didn't get every orb: the run doesn't count
        runSound('missed', () => beep(220, 0.2, 0.12, 'triangle'));
        this.message = { text: `Missed ${missed} ${missed === 1 ? 'orb' : 'orbs'}  ·  time not saved`, color: ORANGE, until: performance.now() + 5000 };
        return;
      }
      this.last = ms;
      const pb = this.best === null || ms < this.best;
      if (pb) this.best = ms;
      runSound('finish', () => { beep(660, 0.12); setTimeout(() => beep(990, 0.25), 120); });
      buzz(p, 1, 150);
      this.message = { text: `Finished in ${formatTime(ms)}${pb ? '  ·  new best' : ''}`, color: YELLOW, until: performance.now() + 5000 };
      const end = this.sample(ms), tr = this.trace;
      if (tr.length && tr[tr.length - 1][0] >= ms) tr[tr.length - 1] = end; else tr.push(end);
      this.onFinish?.(ms, pb, { p: tr, o: this.hits });
    }
    // fell off the map, or touched a respawn block: back to the spawn
    if (p.headPosition().y < this.bottom - 25) this.respawn('Fell off');
    else if (p.touchedSurfaces?.has('respawn')) this.respawn('Touched a respawn block');
  }

  respawn(why = null) {
    const sp = this.world.markers.spawn?.entity.object;
    if (!sp) return;
    this.player.teleport(sp.position.clone(), new THREE.Euler().setFromQuaternion(sp.quaternion, 'YXZ').y);
    this.running = false;
    this.inStart = false;
    this.claimed.clear();
    this.showOrbs();
    if (why) this.message = { text: why, color: RED, until: performance.now() + 2000 };
  }

  // text for the timer display
  hudText() {
    if (this.message && this.message.until > performance.now()) return this.message;
    const n = this.world.orbs.length;
    if (this.running) return { text: formatTime(this.elapsed) + (n ? `  ·  ${this.claimed.size}/${n} orbs` : ''), color: '#ffffff' };
    return null;
  }
}

// A small timer / message display that follows your view.
class Hud {
  constructor(player) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = 720; this.canvas.height = 120;
    this.ctx = this.canvas.getContext('2d');
    this.tex = new THREE.CanvasTexture(this.canvas); this.tex.colorSpace = THREE.SRGBColorSpace;
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.21, 0.035), new THREE.MeshBasicMaterial({ map: this.tex, transparent: true, depthTest: false, depthWrite: false, toneMapped: false, fog: false }));
    this.mesh.renderOrder = 999;
    this.mesh.position.set(0, -0.11, -0.45);
    this.mesh.frustumCulled = false;
    this.player = player;
    this.text = null;
    this.attach();
  }
  attach() {
    const cam = this.player?.camComp?.camera;
    if (cam && this.mesh.parent !== cam) cam.add(this.mesh);
  }
  set(msg) {
    this.attach();
    const key = msg ? msg.text + msg.color : '';
    this.mesh.visible = !!msg;
    if (key === this.text) return;
    this.text = key;
    const { ctx, canvas } = this, W = canvas.width, H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    if (!msg) { this.tex.needsUpdate = true; return; }
    const s = Math.min(6.2, PixelFont.fit(msg.text, W - 90, H - 50, 12, 700));
    const tw = PixelFont.measure(msg.text, s, 700);
    const w = Math.min(W - 4, tw + 72), h = H - 16;
    const x = (W - w) / 2, y = 8;
    ctx.fillStyle = 'rgba(12,14,18,0.72)'; roundRect(ctx, x, y, w, h, h / 2); ctx.fill();
    ctx.beginPath(); ctx.arc(x + 30, H / 2, 9, 0, Math.PI * 2); ctx.fillStyle = msg.color; ctx.fill();
    PixelFont.draw(ctx, msg.text, x + 50, H / 2, { scale: s, color: '#eef0f3', weight: 700 });
    this.tex.needsUpdate = true;
  }
  dispose() { this.mesh.removeFromParent(); this.mesh.geometry.dispose(); this.mesh.material.dispose(); this.tex.dispose(); }
}

// Make a panel entity at a world pose (TouchPanel subclasses below are made at runtime).
function spawnPanel(scene, Cls, name, props, pos, lookAt) {
  const e = scene.createEntity(name);
  const comp = e.addComponent(Cls, props);
  e.object.position.copy(pos);
  if (lookAt) {
    const to = lookAt.clone().sub(pos); to.y = 0;
    e.object.rotation.set(0, Math.atan2(to.x, to.z), 0);
  }
  return comp;
}

// ================================================================= a picture of a map
// The whole map from above and behind its spawn, drawn once into a canvas (the map's page in the Play
// menu). Call it from an update: it uses the game's renderer between frames.
async function mapPicture(engine, data, w, h, { shadow = 1024 } = {}) {
  const num = (a, n, d) => (Array.isArray(a) && a.length === n && a.every(Number.isFinite) ? a : d);
  const scene = new THREE.Scene(), trash = [], keep = (x) => { trash.push(x); return x; };
  const geos = {
    cube: () => new THREE.BoxGeometry(1, 1, 1), sphere: () => new THREE.SphereGeometry(0.5, 24, 12), cylinder: () => new THREE.CylinderGeometry(0.5, 0.5, 1, 24), cone: () => new THREE.ConeGeometry(0.5, 1, 24),
    pyramid: () => { const g = new THREE.ConeGeometry(Math.SQRT1_2, 1, 4, 1).rotateY(Math.PI / 4).toNonIndexed(); g.computeVertexNormals(); return g; },
  };
  // blocks of the same kind, texture and see-throughness are drawn together
  const groups = new Map(), pts = [];
  for (const d of data?.shapes || []) {
    const t = SHAPES.includes(d.t) ? d.t : 'cube', o = Number.isFinite(d.o) ? d.o : 1;
    if (o <= 0) continue;
    const m = new THREE.Matrix4().compose(new THREE.Vector3(...num(d.p, 3, [0, 0, 0])), new THREE.Quaternion(...num(d.q, 4, [0, 0, 0, 1])).normalize(), new THREE.Vector3(...num(d.s, 3, [1, 1, 1])));
    const tx = texKey(d.tx), key = t + o + tx;
    if (!groups.has(key)) groups.set(key, { t, o, tx, list: [] });
    groups.get(key).list.push([m, d.c || COLORS[0]]);
    for (let i = 0; i < 8; i++) pts.push(new THREE.Vector3(i & 1 ? 0.5 : -0.5, i & 2 ? 0.5 : -0.5, i & 4 ? 0.5 : -0.5).applyMatrix4(m));
  }
  await Promise.all([...new Set([...groups.values()].map((g) => g.tx))].map((k) => blockTexture(k).ready));
  const made = {}, geo = (t) => (made[t] ||= keep(geos[t]()));
  for (const { t, o, tx, list } of groups.values()) {
    const im = keep(new THREE.InstancedMesh(geo(t), keep(texturedMaterial(new THREE.MeshStandardMaterial({ roughness: 0.9, transparent: o < 1, opacity: o, depthWrite: o === 1 }), tx)), list.length));
    list.forEach(([m, c], i) => { im.setMatrixAt(i, m); im.setColorAt(i, new THREE.Color(c)); });
    im.castShadow = o > 0.6; im.receiveShadow = true; im.frustumCulled = false;
    scene.add(im);
  }
  const ball = (p, r, color) => {
    const m = new THREE.Mesh(geo('sphere'), keep(new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.5, transparent: true, opacity: 0.75 })));
    m.position.fromArray(num(p, 3, [0, 0, 0])); m.scale.setScalar(r * 2); scene.add(m);
    for (const s of [-r, r]) pts.push(m.position.clone().addScalar(s));
  };
  if (data?.start) ball(data.start.p, data.start.r || 0.6, START_COLOR);
  if (data?.end) ball(data.end.p, data.end.r || 0.6, FINISH_COLOR);
  for (const o of Array.isArray(data?.orbs) ? data.orbs : []) ball(o.p, ORB_R, ORB_COLOR);
  if (!pts.length) pts.push(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1));
  // the view: as close as it can be with everything in it
  const cam = new THREE.PerspectiveCamera(32, w / h, 0.1, 1000), yaw = (Number(data?.spawn?.yaw) || 0) + 0.6;
  const dir = new THREE.Vector3(Math.sin(yaw), 0.62, Math.cos(yaw)).normalize();
  const right = new THREE.Vector3().crossVectors(UP, dir).normalize(), up = new THREE.Vector3().crossVectors(dir, right);
  const ty = Math.tan(THREE.MathUtils.degToRad(16)), tx = ty * w / h;
  const at = new THREE.Box3().setFromPoints(pts).getCenter(new THREE.Vector3()), v = new THREE.Vector3();
  let dist = 1;
  for (let k = 0; k < 4; k++) {
    dist = 0.5;
    for (const q of pts) { v.subVectors(q, at); dist = Math.max(dist, v.dot(dir) + Math.abs(v.dot(right)) / tx, v.dot(dir) + Math.abs(v.dot(up)) / ty); }
    // move it to the middle of the picture
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const q of pts) { v.subVectors(q, at); const z = dist - v.dot(dir) + 1e-3, x = v.dot(right) / z, y = v.dot(up) / z; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    at.addScaledVector(right, (x0 + x1) / 2 * dist * 0.7).addScaledVector(up, (y0 + y1) / 2 * dist * 0.7);
  }
  const r3d = pts.reduce((a, q) => Math.max(a, q.distanceTo(at)), 1);
  dist *= 1.12;
  cam.position.copy(at).addScaledVector(dir, dist); cam.up.copy(UP); cam.lookAt(at);
  cam.near = Math.max(0.05, dist - r3d * 1.2); cam.far = dist + r3d * 1.5; cam.updateProjectionMatrix(); cam.updateMatrixWorld(true);
  // the light of the Map scene, and its sky
  scene.add(new THREE.HemisphereLight('#d4e8ff', '#5d6b45', 1.3));
  const sun = new THREE.DirectionalLight('#fff4e0', 2.6);
  sun.position.copy(at).addScaledVector(right, -r3d * 0.9).addScaledVector(UP, r3d * 1.6).addScaledVector(dir, r3d * 0.5); sun.target.position.copy(at);
  sun.castShadow = true; sun.shadow.mapSize.set(shadow, shadow); sun.shadow.normalBias = r3d * 0.004;
  Object.assign(sun.shadow.camera, { left: -r3d, right: r3d, top: r3d, bottom: -r3d, near: 0.01, far: r3d * 4 }); sun.shadow.camera.updateProjectionMatrix();
  scene.add(sun, sun.target);
  const sky = document.createElement('canvas'); sky.width = 4; sky.height = 128;
  const sg = sky.getContext('2d'), grad = sg.createLinearGradient(0, 0, 0, 128);
  grad.addColorStop(0, '#2f6fe0'); grad.addColorStop(1, '#b3dcff'); sg.fillStyle = grad; sg.fillRect(0, 0, 4, 128);
  const bg = keep(new THREE.CanvasTexture(sky)); bg.colorSpace = THREE.SRGBColorSpace; scene.background = bg;

  const r = engine.renderer, rt = keep(new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples: 4 })), out = keep(new THREE.WebGLRenderTarget(w, h)), pass = keep(new OutputPass());
  const prev = r.getRenderTarget(), xrWas = r.xr.enabled, auto = r.shadowMap.autoUpdate, need = r.shadowMap.needsUpdate;
  try {
    try {
      r.xr.enabled = false; r.shadowMap.autoUpdate = true;
      r.setRenderTarget(rt); r.clear(); r.render(scene, cam);
      pass.render(r, out, rt);
    } finally { r.xr.enabled = xrWas; r.shadowMap.autoUpdate = auto; r.shadowMap.needsUpdate = need; r.setRenderTarget(prev); }
    const px = new Uint8Array(w * h * 4);
    await r.readRenderTargetPixelsAsync(out, 0, 0, w, h, px);
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d'), img = g.createImageData(w, h), row = w * 4;
    for (let y = 0; y < h; y++) img.data.set(px.subarray((h - 1 - y) * row, (h - y) * row), y * row);   // GPU rows run bottom-up
    g.putImageData(img, 0, 0);
    return c;
  } finally { for (const x of trash) x.dispose(); sun.dispose(); }
}

// ================================================================= Map Browser
// PLAY: one page that scrolls: a featured map at the top (a staff pick, its picture slowly moving),
// then Playing now, Staff Picks, Recently played, New and Most played. Each tile has a picture of
// the map, how many times it was played and who is in it now. Pressing one opens its page (a picture
// of it, your best time, who made it, Play and Report; staff can make it a staff pick there).
// CREATE: your maps, saved on this device and published, with New map.
const HERO_H = 80, HERO_PIC = 132;              // the featured map (layout units) and its picture's width
const THUMBS = new Map();                        // pictures of maps: key -> canvas (null: being made, or none)
const SCENES_SEEN = new Map();                   // map id -> its scene (for the pictures)
export class MapBrowser extends TouchPanel {
  static category = 'Speedrun';
  static allowMultiple = false;
  static props = {
    width: { type: 'number', default: 1.8, min: 0.4, max: 10, step: 0.01 },
    height: { type: 'number', default: 1.2, min: 0.3, max: 10, step: 0.01 },
    openFromMenu: { type: 'bool', default: true, tooltip: 'Hidden until the Menu Screen\'s PLAY (all maps) or CREATE (your maps) is pressed. Put both on the same screen. Off = always showing all maps' },
    ...TouchPanel.panelProps,
  };

  onAttach() {
    this.view = 'all'; this.cat = null; this.catScroll = 0; this.maps = []; this.picks = []; this.heroIdx = 0; this.heroT = performance.now(); this.mine = []; this.saved = []; this.scroll = 0; this.scrollTarget = 0;
    this.page = null;   // the map whose page is open
    this.status = ''; this.loading = false; this.confirm = null; this.busy = false; this.counts = {};
    super.onAttach();
    this.open = !this.openFromMenu;
    this.mesh.visible = this.open;
  }

  get menuScreen() { return this.entity.getComponent('MenuScreen') || findComp(this.scene, 'MenuScreen'); }

  start() {
    super.start();
    this._onMenu = (e) => {
      if (!this.openFromMenu) return;
      const b = e.detail?.button;
      if (b === 'play') this.show('all'); else if (b === 'create') this.show('mine');
    };
    window.addEventListener('menu-button', this._onMenu);
    // desktop: the mouse wheel scrolls the list you're looking at
    this._onWheel = (e) => {
      const p = this.findPlayer();
      if (!this.open || this.confirm || this.page || (p && p._uiAim !== this)) return;
      this.scrollTo(this.scrollTarget + e.deltaY * (e.deltaMode === 1 ? 12 : 0.25));
    };
    window.addEventListener('wheel', this._onWheel, { passive: true });
    this.ship = new ShipHost(this);
    const want = window.canopyOpenBrowser;
    window.canopyOpenBrowser = false;
    if (want) this.show(want === 'mine' ? 'mine' : 'all');
    else if (this.open) this.show('all');
  }

  // take over the panel (the Menu Screen's buttons come back with Menu)
  show(view = 'all') {
    const menu = this.menuScreen;
    if (menu && this.openFromMenu) { menu.enabled = false; menu.mesh.visible = false; menu.reticle.visible = false; }
    this.open = true;
    this.view = view;
    this.cat = null;
    this.scroll = this.scrollTarget = 0;
    this.confirm = null; this.page = null;
    this.mesh.visible = true;
    this.handLock = [true, true];     // the hand that pressed the menu button doesn't also press a map
    this._poked = [true, true];
    this.listen();
    this.fetch();
  }

  hide() {
    const menu = this.menuScreen;
    this.open = false;
    if (this.hero3d) this.hero3d.mesh.visible = false;
    this.mesh.visible = false;
    this.reticle.visible = false;
    if (menu) { menu.enabled = true; menu.mesh.visible = true; menu.handLock = [true, true]; menu._poked = [true, true]; menu.loading = false; menu.draw(); }
    const p = this.findPlayer();
    if (p && p._uiAim === this) { p._uiAim = null; p.uiReach = [null, null]; }
  }

  update(dt) {
    this.ship?.update(dt);
    if (!this.open) return;
    super.update(dt);
    const sec = dt > 1 ? dt / 1000 : dt || 1 / 60;
    // VR: either thumbstick scrolls while you stand at the browser
    const p = this.findPlayer();
    if (this.page) this.updatePage();
    this.updatePictures(p);
    // the featured map changes every 7 seconds
    if (this.view === 'all' && !this.cat && !this.page && !this.confirm && this.featured.length > 1 && performance.now() - this.heroT > 7000) {
      this.heroT = performance.now(); this.heroIdx = (this.heroIdx + 1) % this.featured.length;
      this.layout(); this.draw();
    }
    this.updateHero();
    if (p?.vr && !this.confirm && !this.page) {
      const head = this.toLocal(p.headPosition());
      if (head.z > 0 && head.z < 3 && Math.abs(head.x) < this.width) {
        for (const i of [0, 1]) {
          const y = p.gripFor(i)?.userData.source?.gamepad?.axes?.[3] ?? 0;
          if (Math.abs(y) > 0.25) this.scrollTo(this.scrollTarget + y * sec * 170);
        }
      }
    }
    // glide to where it's scrolling
    const d = this.scrollTarget - this.scroll;
    if (Math.abs(d) > 0.05) {
      this.scroll = Math.abs(d) < 0.3 ? this.scrollTarget : this.scroll + d * Math.min(1, sec * 14);
      this.layout(); this.draw();
    }
  }

  // ---------------------------------------------------------------- the scrolling list
  get listTop() { return this.view === 'all' ? 36 : 40; }
  get listBottom() { return this.canvas.height - 12 - 26; }
  get grid() {   // the Play view: square tiles
    const W = this.canvas.width, listW = W - 24 - 12, gap = 6;
    const cols = Math.max(2, Math.round((listW + gap) / 58));
    const size = (listW - gap * (cols - 1)) / cols;
    return { cols, gap, size, tall: Math.round(size * 1.2) };
  }
  get contentHeight() {
    const n = this.list.length;
    if (!n) return 0;
    if (this.view === 'all') return this.plan.height;
    return n * 37 - 5;
  }

  // ---------------------------------------------------------------- the Play page's parts
  get picked() { return new Set(this.picks || []); }
  // the featured map: the staff picks in turn (none yet: the three most played)
  get featured() {
    const by = new Map(this.maps.map((m) => [m.id, m])), picks = (this.picks || []).map((id) => by.get(id)).filter(Boolean);
    return picks.length ? picks : this.maps.slice(0, 3);
  }
  get featuredMap() { const f = this.featured; return f.length ? f[this.heroIdx % f.length] : null; }
  live(m) { return this.counts?.[m.id] || 0; }
  get sections() {
    const maps = this.maps, by = new Map(maps.map((m) => [m.id, m])), cols = this.grid.cols, out = [];
    const now = maps.filter((m) => this.live(m)).sort((a, b) => this.live(b) - this.live(a));
    const picks = (this.picks || []).map((id) => by.get(id)).filter(Boolean);
    const recent = playedMaps().map((id) => by.get(id)).filter(Boolean);
    const fresh = [...maps].sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
    if (picks.length) out.push({ key: 'picks', title: 'Staff Picks', icon: 'star', all: picks });
    if (recent.length) out.push({ key: 'recent', title: 'Recently played', icon: 'clock', all: recent });
    if (now.length) out.push({ key: 'now', title: 'Playing now', icon: 'person', all: now });
    if (maps.length > cols) out.push({ key: 'new', title: 'New', icon: 'plus', all: fresh });
    out.push({ key: 'all', title: 'Most played', icon: 'trophy', all: [...maps].sort((a, b) => (Number(b.plays) || 0) - (Number(a.plays) || 0) || this.live(b) - this.live(a)) });
    // two rows each; a section with more opens on its own to show the rest
    for (const s of out) { s.more = s.all.length > cols * 2; s.maps = this.cat === s.key ? s.all : s.all.slice(0, cols * 2); }
    return this.cat ? out.filter((s) => s.key === this.cat) : out;
  }
  get catSection() { return this.cat ? this.sections[0] || null : null; }
  // where everything goes, from the top of the list
  get plan() {
    const { cols, gap, tall } = this.grid, out = { hero: null, sections: [], height: 0 };
    if (!this.maps.length) return out;
    let y = 0;
    if (this.featuredMap && !this.cat) { out.hero = 0; y = HERO_H + 9; }
    for (const s of this.sections) {
      const head = this.cat ? 0 : 15;   // a section on its own has its name at the top of the page
      out.sections.push({ ...s, y, tiles: y + head, bare: !!this.cat });
      y += head + Math.ceil(s.maps.length / cols) * (tall + gap) - gap + 9;
    }
    out.height = y - 9;
    return out;
  }
  get maxScroll() { return Math.max(0, this.contentHeight - (this.listBottom - this.listTop)); }
  scrollTo(y, now = false) {
    this.scrollTarget = Math.max(0, Math.min(this.maxScroll, y));
    if (now) { this.scroll = this.scrollTarget; this.layout(); this.draw(); }
  }
  // put an element in the list: its rect is cut to the visible part (that's what you can press)
  place(els, e, [x, y, w, h]) {
    const top = this.listTop, bottom = this.listBottom;
    const y0 = Math.max(y, top), y1 = Math.min(y + h, bottom);
    if (y1 - y0 < 2) return;
    els.push({ ...e, full: [x, y, w, h], rect: [x, y0, w, y1 - y0] });
  }

  // the scrollbar: drag it (a finger in VR, the mouse on desktop)
  onDrag(e, x, y) {
    if (e.id !== 'scrollbar') return;
    const [, ty, , th] = e.rect, view = this.listBottom - this.listTop, total = this.contentHeight;
    const thumb = Math.max(14, th * view / Math.max(view, total));
    const u = Math.max(0, Math.min(1, (y - ty - thumb / 2) / Math.max(1, th - thumb)));
    this.scrollTo(u * this.maxScroll, true);
  }

  listen() {
    if (this._offs) return;
    const net = (this.net = this.engine.network);
    net.connect('');
    if (net.lobby) net.leave();
    this.counts = net.mapCounts();
    let pending = false;
    this._offs = [
      net.on('directory', () => {
        if (pending) return;
        pending = true;
        setTimeout(() => { pending = false; this.counts = net.mapCounts(); if (this.view === 'all') this.layout(); this.draw(); }, 300);
      }),
      net.on('status', () => this.draw()),
    ];
  }

  onDetach() {
    if (this.hero3d) { const h = this.hero3d; h.mesh.removeFromParent(); h.mesh.geometry.dispose(); h.mat.dispose(); h.alpha.dispose(); h.tex?.dispose(); this.hero3d = null; }
    this.page = null; this.ship?.dispose(); for (const off of this._offs || []) off(); window.removeEventListener('menu-button', this._onMenu); window.removeEventListener('wheel', this._onWheel); super.onDetach(); }

  async fetch() {
    this.saved = LocalMaps.all();
    this.loading = true; this.status = '';
    this.layout(); this.draw();
    try {
      if (this.view === 'mine') {
        const crews = getFriends(this.engine).rpc('crew_list').catch((err) => { console.warn(err.message); return this.crews || []; });
        this.mine = (await this.engine.cloud.rpc('list_my_maps', { p_player: this.engine.profile.id })) || [];
        this.crews = (await crews) || [];
      }
      else {
        try {
          const r = await this.engine.cloud.rpc('browse_maps');
          this.maps = r?.maps || []; this.picks = r?.picks || [];
        } catch (err) {   // an older database: no plays or staff picks yet
          if (!/browse_maps/.test(err.message)) throw err;
          this.maps = ((await this.engine.cloud.rpc('list_maps', { p_sort: 'popular', p_limit: 100, p_offset: 0 })) || []).map((m) => ({ ...m, plays: Number(m.runners) || 0 }));
          this.picks = [];
        }
      }
    } catch (err) {
      this.status = `Couldn't load maps: ${err.message}`;
    }
    this.loading = false;
    this.order();
    this.scrollTo(this.scrollTarget, true);
  }

  get list() { return this.view !== 'mine' ? this.maps : this.myMaps; }

  // your maps in one list: everything saved on this device, plus published maps with no copy here
  get myMaps() {
    const crews = this.crews || [], byCrew = new Map(crews.map((c) => [c.id, c]));
    const localCrew = new Set(this.saved.map((m) => m.crewId).filter(Boolean));
    // crew maps with no copy here (a friend's, or yours from another device)
    const shared = crews.filter((c) => !localCrew.has(c.id)).map((c) => ({ id: 'crew:' + c.id, remote: true, crewOnly: true, crew: c, title: c.title,
      publishedId: c.role === 'owner' ? c.published_id || null : null, updated: Date.parse(c.updated_at) || 0, shapeCount: Number(c.shapes) || 0 }));
    const here = new Set([...this.saved, ...shared].map((m) => m.publishedId).filter(Boolean));
    const online = new Map(this.mine.map((m) => [m.id, m]));
    const out = [...this.saved.map((m) => ({ ...m, crew: m.crewId ? byCrew.get(m.crewId) || null : null })), ...shared]
      .map((m) => ({ ...m, online: m.publishedId ? online.get(m.publishedId) || null : null }));
    for (const m of this.mine) if (!here.has(m.id)) {
      out.push({ id: 'online:' + m.id, remote: true, title: m.title, publishedId: m.id, online: m, updated: Date.parse(m.updated_at || m.created_at) || 0, shapeCount: Number(m.shapes) || 0 });
    }
    return out.sort((a, b) => (b.updated || 0) - (a.updated || 0));
  }

  order() {}

  // ---------------------------------------------------------------- pictures of the maps
  // Drawn one at a time as they come into view (the featured map's first), and kept while the game runs.
  thumbKey(m, hero) { return `${m.id}:${m.shapes ?? ''}${hero ? ':hero' : ''}`; }
  updatePictures(p) {
    if (this._picBusy || this.view !== 'all' || this.page || this.confirm || !this.maps.length) return;
    if (performance.now() < (this._picAt || 0)) return;
    const want = [], f = this.cat ? null : this.featuredMap;
    if (f) want.push({ map: f, hero: true });
    for (const e of this.elements) if (e.tile && e.map) want.push({ map: e.map });
    const todo = want.filter((w) => !THUMBS.has(this.thumbKey(w.map, w.hero)));
    if (!todo.length) return;
    // the maps themselves first, a few at a time
    const need = [...new Set(todo.map((w) => w.map.id))].filter((id) => !SCENES_SEEN.has(id)).slice(0, 12);
    if (need.length) {
      this._picBusy = true;
      this.engine.cloud.rpc('map_scenes', { p_ids: need })
        .then((rows) => { for (const x of rows || []) if (x?.id) SCENES_SEEN.set(x.id, x.scene || null); for (const id of need) if (!SCENES_SEEN.has(id)) SCENES_SEEN.set(id, null); })
        .catch((err) => { console.warn('Map pictures:', err.message); this._picAt = performance.now() + 15000; })
        .finally(() => { this._picBusy = false; });
      return;
    }
    const w = todo[0], key = this.thumbKey(w.map, w.hero), scene = SCENES_SEEN.get(w.map.id);
    THUMBS.set(key, null);
    if (!scene) return;
    const { size } = this.grid, [pw, ph] = w.hero ? [HERO_PIC * 3, (HERO_H - 8) * 3] : [Math.round(size * 3.2), Math.round(size * 0.62 * 3.2)];
    this._picBusy = true;
    const { testMs, ...map } = scene;
    mapPicture(this.engine, map, pw, ph, { shadow: w.hero ? 1024 : 512 })
      .then((c) => { THUMBS.set(key, c); if (this.open && this.view === 'all' && !this.page) this.draw(); })
      .catch((err) => console.warn('Map picture:', err.message))
      .finally(() => { this._picBusy = false; this._picAt = performance.now() + (p?.vr ? 220 : 60); });
  }

  // The featured map's picture is its own little screen over the panel, so it can drift slowly
  // without redrawing the panel.
  updateHero() {
    const f = this.featuredMap, r = this.heroPic, pic = f && THUMBS.get(this.thumbKey(f, true));
    const show = this.open && this.view === 'all' && !this.cat && !this.page && !this.confirm && r && pic;
    if (!show) { if (this.hero3d) this.hero3d.mesh.visible = false; return; }
    const o = this.hero3d || this.makeHero(), key = this.thumbKey(f, true);
    if (o.key !== key) {
      o.tex?.dispose();
      o.tex = new THREE.CanvasTexture(pic); o.tex.colorSpace = THREE.SRGBColorSpace; o.tex.anisotropy = 4;
      o.mat.map = o.tex; o.mat.needsUpdate = true; o.key = key; o.born = performance.now();
    }
    const [x, y, w, h] = r, top = this.listTop, bottom = this.listBottom, y0 = Math.max(y, top), y1 = Math.min(y + h, bottom);
    if (y1 - y0 < 1) { o.mesh.visible = false; return; }
    const CW = this.canvas.width, CH = this.canvas.height;
    o.mesh.position.set(((x + w / 2) / CW - 0.5) * this.width, (0.5 - (y0 + y1) / 2 / CH) * this.height, 0.003);
    o.mesh.scale.set(w / CW * this.width, (y1 - y0) / CH * this.height, 1);
    // drift across the picture, cut to the part of it that's in the list
    const fy0 = (y0 - y) / h, fy1 = (y1 - y) / h, z = 0.84, t = performance.now() / 1000;
    const ox = (1 - z) * (0.5 + 0.5 * Math.sin(t * 0.21)), oy = (1 - z) * (0.5 + 0.4 * Math.sin(t * 0.16 + 1.3));
    o.tex.repeat.set(z, z * (fy1 - fy0)); o.tex.offset.set(ox, oy + z * (1 - fy1));
    o.alpha.repeat.set(1, fy1 - fy0); o.alpha.offset.set(0, 1 - fy1);
    o.mat.opacity = Math.min(1, (performance.now() - o.born) / 450);
    o.mesh.visible = true;
  }
  makeHero() {
    const a = document.createElement('canvas'); a.width = HERO_PIC * 2; a.height = (HERO_H - 8) * 2;
    const g = a.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, a.width, a.height);
    g.fillStyle = '#fff'; g.beginPath(); g.roundRect(0, 0, a.width, a.height, 14); g.fill();
    const alpha = new THREE.CanvasTexture(a);
    const mat = new THREE.MeshBasicMaterial({ toneMapped: false, fog: false, transparent: true, alphaMap: alpha, depthWrite: false, opacity: 0 });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
    mesh.renderOrder = 1; mesh.visible = false;
    this.object.add(mesh);
    return (this.hero3d = { mesh, mat, alpha, tex: null, key: null, born: 0 });
  }

  playNow(m) { pickMap({ id: m.id, title: m.title, author: m.author }); this.go(SCENES.play); }


  // ---------------------------------------------------------------- one map's page
  openPage(map) {
    const pg = (this.page = { map, info: null, error: '', pic: null, drawing: false, stage: null, first: 0, reported: false, sending: false, note: '', picked: this.picked.has(map.id), picking: false, pickNote: '' });
    this.engine.cloud.rpc('map_page', { p_map: map.id, p_player: this.engine.profile.id })
      .then((info) => { if (info) pg.info = info; else pg.error = "This map isn't online anymore"; })
      .catch((err) => { pg.error = `Couldn't load it: ${err.message}`; })
      .finally(() => this.refreshPage(pg));
  }
  // redraw, if that page is still the open one
  refreshPage(pg) { if (this.page === pg) { this.layout(); this.draw(); } }

  updatePage() {
    const pg = this.page, v = this.engine.friends?.version;
    if (pg.info && !pg.drawing) {
      pg.drawing = true;
      const [, , w, h] = this.pictureBox;
      mapPicture(this.engine, pg.info.scene, w * 3, h * 3).then((c) => { pg.pic = c; })
        .catch((err) => { console.warn('Map picture:', err.message); pg.error = "Couldn't draw this map"; })
        .finally(() => this.refreshPage(pg));
    }
    if (v !== this._fv) { this._fv = v; this.draw(); }   // a profile picture arrived
  }

  get pictureBox() { return [12, 40, 180, 134]; }
  get makers() { const { info, map } = this.page; return info?.makers || [{ name: map.author || 'someone', color: map.author_color, role: 'owner' }]; }

  layoutPage(els, W, H, pad) {
    const pg = this.page, by = H - pad - 32;
    els.push({ id: 'pgback', icon: 'back', color: GREY, rect: [pad, 10, 30, 22] });
    if (pg.stage === 'report') {
      const half = (W - pad * 2 - 8) / 2;
      MAP_REASONS.forEach((r, i) => els.push({ id: 'reason:' + i, reason: r, label: r, color: mix(RED, PALETTE.slate, 0.45), rect: [pad + (i % 2) * (half + 8), 62 + Math.floor(i / 2) * 54, half, 46], disabled: pg.sending }));
      return;
    }
    const n = this.makers.length;
    if (n > 4) {
      els.push({ id: 'mkprev', icon: 'back', color: GREY, rect: [W - pad - 46, 77, 21, 14], disabled: pg.first <= 0 });
      els.push({ id: 'mknext', icon: 'next', color: GREY, rect: [W - pad - 21, 77, 21, 14], disabled: pg.first + 4 >= n });
    }
    els.push({ id: 'play', label: 'Play', icon: 'play', color: mix(GREEN, PALETTE.slate, 0.15), rect: [pad, by, 180, 32] });
    let rx = pad + 188;
    if (getMod(this.engine).admin) {   // staff: put it in Staff Picks (or take it out)
      const pw = (W - pad - rx - 6) / 2;
      els.push({ id: 'pgpick', label: pg.picking ? '…' : pg.picked ? 'Picked' : 'Pick', icon: pg.picking ? null : 'star', color: pg.picked ? mix(YELLOW, PALETTE.slate, 0.55) : GREY, rect: [rx, by, pw, 32], disabled: pg.picking });
      rx += pw + 6;
    }
    els.push({ id: 'pgreport', label: pg.reported ? 'Reported' : 'Report', icon: pg.reported ? 'check' : 'flag', color: GREY, rect: [rx, by, W - pad - rx, 32], disabled: pg.reported });
  }

  drawPage(ctx, W, H) {
    const pad = 12, pg = this.page, { map, info } = pg;
    this.text(pg.stage === 'report' ? `Report ${map.title || 'this map'}` : map.title || 'Untitled', pad + 38, 21.5, { size: 8.5, weight: 700, maxWidth: W - pad * 2 - 40 });
    if (pg.stage === 'report') {
      this.text(pg.sending ? 'Sending…' : pg.note || 'Why? Pick one. An admin will check it.', pad, 48, { size: 4.8, weight: 500, color: pg.note ? '#ff8a8f' : LIGHT, maxWidth: W - pad * 2 });
    } else {
      // the map
      const [bx, by, bw, bh] = this.pictureBox;
      ctx.fillStyle = '#0b0c0f'; roundRect(ctx, bx, by, bw, bh, 8); ctx.fill();
      if (pg.pic) { ctx.save(); roundRect(ctx, bx, by, bw, bh, 8); ctx.clip(); ctx.drawImage(pg.pic, bx, by, bw, bh); ctx.restore(); }
      else this.text(pg.error || 'Loading the map…', bx + bw / 2, by + bh / 2, { size: 4.6, weight: 600, align: 'center', color: LIGHT, maxWidth: bw - 16 });
      ctx.strokeStyle = 'rgba(0,0,0,0.5)'; ctx.lineWidth = 1.4; roundRect(ctx, bx, by, bw, bh, 8); ctx.stroke();
      // your best time
      const x = bx + bw + 8, w = W - pad - x, best = info?.best_ms;
      this.caption('Your best', x, 45);
      const tw = this.text(best ? formatTime(best) : info ? 'No time yet' : pg.error ? '--' : '…', x, 59, { size: best ? 9 : 6, weight: 700, color: best ? PALETTE.white : LIGHT, maxWidth: w - 26 });
      if (best) this.text(`#${info.rank}`, x + tw + 6, 60, { size: 5.4, weight: 700, color: info.rank === 1 ? YELLOW : LIGHT });
      // who made it
      const list = this.makers;
      this.caption('Made by', x, 84);
      if (pg.pickNote) this.text(pg.pickNote, x, H - pad - 38, { size: 3.8, weight: 600, color: '#ff8a8f', maxWidth: w });
      else if (pg.picked) { drawIcon(ctx, 'star', x + 3.5, H - pad - 38, 6); this.text('Staff pick', x + 9, H - pad - 38, { size: 4, weight: 700, color: YELLOW }); }
      list.slice(pg.first, pg.first + 4).forEach((m, i) => {
        const y = 94 + i * 20;
        ctx.fillStyle = 'rgba(255,255,255,0.045)'; roundRect(ctx, x, y, w, 18.5, 5); ctx.fill();
        drawFace(this, x + 10, y + 9.2, 6.6, m.color, m.id, m.pic);
        const two = list.length > 1;
        this.text(m.name || 'Player', x + 21, y + (two ? 6.4 : 9.4), { size: 4.8, weight: 700, maxWidth: w - 25 });
        if (two) this.text(m.role === 'owner' ? 'Owner' : 'Crew', x + 21, y + 13.6, { size: 3.4, weight: 600, color: m.role === 'owner' ? YELLOW : LIGHT });
      });
    }
    for (const e of this.elements) this.drawButton(e, { disabled: e.disabled });
  }

  async togglePick() {
    const pg = this.page;
    if (!pg || pg.picking) return;
    pg.picking = true; pg.pickNote = ''; this.refreshPage(pg);
    try {
      const on = !!(await getMod(this.engine).rpc('admin_staff_pick', { p_map: pg.map.id, p_on: !pg.picked }));
      pg.picked = on;
      this.picks = on ? [pg.map.id, ...this.picks.filter((x) => x !== pg.map.id)] : this.picks.filter((x) => x !== pg.map.id);
      this.heroIdx = 0;
    } catch (err) { pg.pickNote = `Couldn't change it: ${err.message}`; }
    pg.picking = false; this.refreshPage(pg);
  }

  async reportMap(reason) {
    const pg = this.page;
    pg.sending = true; pg.note = ''; this.refreshPage(pg);
    try {
      await getFriends(this.engine).rpc('report_map', { p_map: pg.map.id, p_reason: reason });
      pg.reported = true; pg.stage = null;
    } catch (err) { pg.note = `Couldn't send it: ${err.message}`; }
    pg.sending = false; this.refreshPage(pg);
  }

  layout() {
    const W = this.canvas.width, H = this.canvas.height, pad = 12, els = [];
    if (this.page) { this.layoutPage(els, W, H, pad); this.elements = els; return; }
    if (this.confirm) {
      const dw = 236, dh = 100, dx = (W - dw) / 2, dy = (H - dh) / 2, bw = (dw - 36) / 2;
      els.push({ id: 'cancel', label: 'Cancel', color: GREY, rect: [dx + 12, dy + dh - 32, bw, 22] });
      const leave = this.confirm.kind === 'leave';
      els.push({ id: 'reallydelete', label: this.busy ? (leave ? 'Leaving…' : 'Deleting…') : leave ? 'Leave' : 'Delete', color: RED, rect: [dx + 24 + bw, dy + dh - 32, bw, 22], disabled: this.busy });
      this.elements = els;
      return;
    }
    // header
    els.push({ id: 'refresh', icon: 'refresh', color: GREY, rect: [W - pad - 22, 11, 22, 20] });
    if (this.view !== 'all') {
      els.push({ id: 'newmap', label: 'New map', icon: 'plus', color: BLUE, rect: [W - pad - 22 - 6 - 82, 11, 82, 20] });
    }
    // footer
    const fy = H - pad - 20;
    if (this.cat && !this.catSection) this.cat = null;   // its maps are gone (no one playing now)
    els.push({ id: 'back', label: this.cat ? 'Back' : 'Menu', icon: 'back', color: GREY, rect: [pad, fy, 64, 20] });
    // scrollbar (only when there's more than fits)
    const top = this.listTop, listW = W - pad * 2 - 12;
    if (this.maxScroll > 0) els.push({ id: 'scrollbar', drag: true, scrollbar: true, rect: [W - pad - 7, top, 7, this.listBottom - top] });
    // the list, moved up by the scroll
    const y0 = top - this.scroll;
    this.heroPic = null;
    if (this.view === 'all') {
      const { cols, gap, size, tall } = this.grid, plan = this.plan, f = this.featuredMap;
      if (plan.hero !== null && f && !this.cat) {
        const hy = y0 + plan.hero;
        this.heroPic = [pad + 4, hy + 4, HERO_PIC, HERO_H - 8];
        this.place(els, { id: 'heroplay', map: f, label: 'Play', icon: 'play', color: mix(GREEN, PALETTE.slate, 0.15) }, [pad + HERO_PIC + 14, hy + HERO_H - 27, 66, 21]);
        this.place(els, { id: 'map:hero:' + f.id, map: f, hero: true }, [pad, hy, listW, HERO_H]);
      }
      for (const s of plan.sections) {
        if (!s.bare) this.place(els, { id: 'sec:' + s.key, section: s, button: s.more }, [pad, y0 + s.y, listW, 13]);
        s.maps.forEach((m, i) => {
          const c = i % cols, r = Math.floor(i / cols);
          this.place(els, { id: `map:${s.key}:${m.id}`, map: m, tile: true }, [pad + c * (size + gap), y0 + s.tiles + r * (tall + gap), size, tall]);
        });
      }
    } else {
      const rh = 32;
      this.list.forEach((m, i) => {
        const y = y0 + i * (rh + 5);
        if (m.crew?.role === 'editor') this.place(els, { id: 'leave:' + m.id, local: m, label: 'Leave', color: mix(RED, PALETTE.slate, 0.55) }, [pad + listW - 6 - 40, y + 6, 40, rh - 12]);
        else this.place(els, { id: 'sdel:' + m.id, local: m, icon: 'trash', color: mix(RED, PALETTE.slate, 0.55) }, [pad + listW - 6 - 26, y + 6, 26, rh - 12]);
        this.place(els, { id: 'open:' + m.id, local: m, label: 'Open', icon: 'edit', color: GREY }, [pad + listW - 6 - (m.crew?.role === 'editor' ? 40 : 26) - 6 - 58, y + 6, 58, rh - 12]);
        this.place(els, { id: 'srow:' + m.id, local: m, button: false }, [pad, y, listW, rh]);
      });
    }
    this.elements = els;
  }

  drawContent(ctx, W, H) {
    if (this.page) { this.drawPage(ctx, W, H); return; }
    const pad = 12;
    const cat = this.view === 'all' ? this.catSection : null;
    const title = this.view === 'mine' ? 'My maps' : cat ? cat.title : 'Play';
    const tw = this.text(title, pad, 21, { size: 9, weight: 700 });
    if (this.view === 'mine') {   // what the two symbols mean
      let x = pad + tw + 10;
      x += this.statusIcon(x + 5, 21.5, true, 4.5) + 3; x += this.text('Published', x + 7, 21.5, { size: 4.2, weight: 500, color: LIGHT }) + 15;
      this.statusIcon(x + 5, 21.5, false, 4.5); this.text(`Only on this ${DEVICE}`, x + 13, 21.5, { size: 4.2, weight: 500, color: LIGHT });
    }
    if (cat) {
      const note = cat.key === 'picks' ? 'chosen by staff' : cat.key === 'recent' ? `on this ${DEVICE}` : cat.key === 'new' ? 'newest first' : cat.key === 'all' ? 'most played first' : '';
      this.text(`${cat.all.length} ${cat.all.length === 1 ? 'map' : 'maps'}${note ? '  ·  ' + note : ''}`, pad + tw + 9, 21.5, { size: 4.6, weight: 500, color: LIGHT });
    } else if (this.view === 'all') {
      const online = Object.values(this.counts || {}).reduce((a, b) => a + b, 0);
      const sub = this.net?.status === 'online' ? `${online} playing now` : this.net?.status === 'connecting' ? 'Connecting…' : 'Offline';
      if (online > 0) { ctx.beginPath(); ctx.arc(pad + tw + 10, 21, 2.2, 0, Math.PI * 2); ctx.fillStyle = GREEN; ctx.fill(); }
      this.text(sub, pad + tw + (online > 0 ? 16 : 9), 21.5, { size: 4.6, weight: 500, color: online > 0 ? '#7dffb8' : LIGHT });
      if (this.maps.length) this.text(`${this.maps.length} ${this.maps.length === 1 ? 'map' : 'maps'}`, W - pad - 28, 21.5, { size: 4.4, weight: 500, align: 'right', color: LIGHT });
    }

    // the list, cut off above and below (rows first, then the buttons on them)
    ctx.save();
    ctx.beginPath(); ctx.rect(0, this.listTop - 1, W, this.listBottom - this.listTop + 2); ctx.clip();
    // drawn where they sit in the whole list, then moved by the scroll: their hand-cut edges stay put
    const off = this.listTop - this.scroll;
    ctx.translate(0, off);
    for (const e of this.elements) {
      if (!e.full) continue;
      const full = { ...e, rect: [e.full[0], e.full[1] - off, e.full[2], e.full[3]] };
      if (e.id.startsWith('srow:')) this.drawSavedRow(full);
    }
    const under = (e) => (e.hero || e.id.startsWith('srow:') ? 0 : 1);
    for (const e of [...this.elements].sort((a, b) => under(a) - under(b))) {
      if (!e.full || e.id.startsWith('srow:')) continue;
      const full = { ...e, rect: [e.full[0], e.full[1] - off, e.full[2], e.full[3]] };
      if (e.tile) this.drawMapTile(full);
      else if (e.hero) this.drawHero(full);
      else if (e.section) this.drawSection(full);
      else this.drawButton(full, { disabled: e.disabled });
    }
    ctx.restore();
    for (const e of this.elements) {
      if (e.full) continue;
      if (e.scrollbar) { this.drawScrollbar(e); continue; }
      this.drawButton(e, { disabled: e.disabled });
    }
    // how many
    if (!this.confirm && this.list.length && this.view !== 'all') this.text(`${this.list.length} ${this.list.length === 1 ? 'map' : 'maps'}`, W - pad, H - pad - 10, { size: 4.4, align: 'right', color: LIGHT, weight: 500 });

    // empty / loading / error
    if (!this.confirm && !this.list.length) {
      const cy = (this.listTop + this.listBottom) / 2;
      let head, body;
      if (this.loading) { head = 'Loading maps…'; body = ''; }
      else if (this.status) { head = 'Something went wrong'; body = this.status; }
      else if (this.view === 'mine') { head = 'No maps yet'; body = 'Press New map to start building.'; }
      else { head = 'No maps yet'; body = 'Press Create on the menu to build the first one.'; }
      this.text(head, W / 2, cy - 5, { size: 6, weight: 700, align: 'center', maxWidth: W - 40 });
      if (body) this.text(body, W / 2, cy + 8, { size: 4.4, weight: 500, align: 'center', color: LIGHT, maxWidth: W - 40 });
    }
    if (this.confirm) this.drawConfirm(ctx, W, H);
  }

  // a map's own colour (from its id), for while its picture is being drawn
  mapHue(m) { let hash = 0; for (const ch of String(m.id)) hash = (hash * 31 + ch.charCodeAt(0)) | 0; return Math.round(Math.abs(hash) * 137.508) % 360; }

  // a picture of the map in a box (cut to fill it), or its colour until the picture is ready
  drawPicture(m, x, y, w, h, r, hero, hot) {
    const { ctx } = this, pic = THUMBS.get(this.thumbKey(m, hero));
    ctx.save(); roundRect(ctx, x, y, w, h, r, 0); ctx.clip();
    if (pic) {
      const k = Math.max(w / pic.width, h / pic.height), dw = pic.width * k, dh = pic.height * k;
      ctx.drawImage(pic, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
      if (hot) { ctx.fillStyle = 'rgba(255,255,255,0.1)'; ctx.fillRect(x, y, w, h); }
    } else {
      const hue = this.mapHue(m), g = ctx.createLinearGradient(0, y, 0, y + h);
      g.addColorStop(0, `hsl(${hue}, 50%, ${hot ? 50 : 44}%)`); g.addColorStop(1, `hsl(${hue}, 45%, ${hot ? 34 : 28}%)`);
      ctx.fillStyle = g; ctx.fillRect(x, y, w, h);
      drawIcon(ctx, 'map', x + w / 2, y + h / 2, Math.min(w, h) * 0.38, null, 0.35);
    }
    ctx.restore();
  }
  // a little dark pill on a picture: an icon and a number
  pill(x, y, icon, str, color, right = false) {
    const { ctx } = this, s = 3.3, tw = PixelFont.measure(str, s / PixelFont.CAP, 700), w = tw + 11.5;
    const px = right ? x - w : x;
    ctx.fillStyle = 'rgba(8,10,14,0.72)'; roundRect(ctx, px, y - 4.6, w, 9.2, 4.6, 0); ctx.fill();
    drawIcon(ctx, icon, px + 5, y, 5);
    this.text(str, px + 9, y, { size: s, weight: 700, color });
    return w;
  }

  // A map as a tile: its picture, with how many times it was played, who is in it now and a star if
  // staff picked it, then its name (shrunk and wrapped onto two lines to fit) and who made it.
  drawMapTile(e) {
    const [x, y, w, h] = e.rect, m = e.map, { ctx } = this;
    const hot = this.hover === e.id, flash = this.flash?.id === e.id && this.flash.until > performance.now(), pick = this.picked.has(m.id);
    this.box(x, y, w, h, { fill: flash ? tone(PALETTE.slate, 0.16) : hot ? tone(PALETTE.slate, 0.08) : PALETTE.slate, edge: hot ? PALETTE.white : pick ? mix(YELLOW, PALETTE.ink, 0.35) : PALETTE.ink, radius: 8 });
    const ph = Math.round(w * 0.62), px = x + 2.5, py = y + 2.5, pw = w - 5;
    this.drawPicture(m, px, py, pw, ph, 6, false, hot);
    // on the picture: played (bottom left), playing now (top right), staff pick or new (top left)
    this.pill(px + 2, py + ph - 6.5, 'play', shortCount(Number(m.plays) || 0), PALETTE.white);
    const n = this.live(m);
    if (n) this.pill(px + pw - 2, py + 6.5, 'person', String(n), '#7dffb8', true);
    if (pick) {
      ctx.beginPath(); ctx.arc(px + 6.5, py + 6.5, 5, 0, Math.PI * 2); ctx.fillStyle = 'rgba(8,10,14,0.72)'; ctx.fill();
      drawIcon(ctx, 'star', px + 6.5, py + 6.5, 6);
    } else if (Date.now() - Date.parse(m.created_at || 0) < 3 * 86400e3) {
      ctx.fillStyle = mix(BLUE, '#000000', 0.1); roundRect(ctx, px + 2, py + 2, 16, 8, 4, 0); ctx.fill();
      this.text('NEW', px + 10, py + 6, { size: 2.9, weight: 700, align: 'center' });
    }
    // the name, as big as fits on two lines
    const bh = ph;
    const area = { w: w - 8, top: y + bh + 6, bottom: y + h - 10 };
    const fit = this.fitLines(m.title || 'Untitled', area.w, 4.4, 2.8, 2, area.bottom - area.top);
    const lh = fit.size * 1.5, cy = (area.top + area.bottom) / 2 - (fit.lines.length - 1) * lh / 2;
    fit.lines.forEach((t, i) => this.text(t, x + w / 2, cy + i * lh, { size: fit.size, weight: 700, align: 'center' }));
    // who made it
    const by = y + h - 6;
    const aw = PixelFont.measure(m.author || 'someone', 3 / PixelFont.CAP, 500);
    const bw = Math.min(aw, w - 16);
    ctx.beginPath(); ctx.arc(x + w / 2 - bw / 2 - 3, by, 1.5, 0, Math.PI * 2); ctx.fillStyle = m.author_color || LIGHT; ctx.fill();
    this.text(m.author || 'someone', x + w / 2 + 1.5, by, { size: 3, weight: 500, align: 'center', color: LIGHT, maxWidth: w - 14 });
  }

  // the featured map: big, with its picture drifting (its own screen, see updateHero), who made it,
  // its plays, who's in it, and Play
  drawHero(e) {
    const [x, y, w, h] = e.rect, m = e.map, { ctx } = this, pick = this.picked.has(m.id);
    const hot = this.hover === e.id;
    const g = ctx.createLinearGradient(x, y, x + w, y + h);
    g.addColorStop(0, tone(PALETTE.slate, hot ? 0.1 : 0.05)); g.addColorStop(1, mix(PALETTE.slate, `hsl(${this.mapHue(m)}, 45%, 30%)`, 0.35));
    ctx.fillStyle = g; roundRect(ctx, x, y, w, h, 9); ctx.fill();
    ctx.strokeStyle = pick ? mix(YELLOW, PALETTE.slate, 0.35) : hot ? PALETTE.white : 'rgba(255,255,255,0.08)'; ctx.lineWidth = 1.2; roundRect(ctx, x + 0.6, y + 0.6, w - 1.2, h - 1.2, 8.5); ctx.stroke();
    this.drawPicture(m, x + 4, y + 4, HERO_PIC, h - 8, 7, true, false);   // under the moving picture (seen while it loads)
    const tx = x + HERO_PIC + 14, tw = x + w - 8 - tx;
    const tag = pick ? 'Staff pick' : 'Most played';
    drawIcon(ctx, pick ? 'star' : 'trophy', tx + 3, y + 11, 6.5);
    this.text(tag.toUpperCase(), tx + 9, y + 11.2, { size: 3.8, weight: 700, color: pick ? YELLOW : '#ffb347', tracking: 0.5 });
    const fit = this.fitLines(m.title || 'Untitled', tw, 8, 5, 2, 22);
    const lh = fit.size * 1.3;
    fit.lines.forEach((t, i) => this.text(t, tx, y + 24 + i * lh, { size: fit.size, weight: 700, maxWidth: tw }));
    const ay = y + 24 + (fit.lines.length - 1) * lh + fit.size + 3.5;
    ctx.beginPath(); ctx.arc(tx + 2, ay, 1.8, 0, Math.PI * 2); ctx.fillStyle = m.author_color || LIGHT; ctx.fill();
    this.text(`by ${m.author || 'someone'}`, tx + 6, ay, { size: 4.2, weight: 600, color: LIGHT, maxWidth: tw - 6 });
    // played, and who's in it now
    const sy = y + h - 16.5, plays = Number(m.plays) || 0, n = this.live(m);
    let sx = tx + 74;
    drawIcon(ctx, 'play', sx + 3, sy, 5.5); sx += this.text(`${shortCount(plays)} ${plays === 1 ? 'play' : 'plays'}`, sx + 8, sy, { size: 4, weight: 700 }) + 14;
    if (n) {
      ctx.beginPath(); ctx.arc(sx + 2, sy, 2, 0, Math.PI * 2); ctx.fillStyle = GREEN; ctx.fill();
      this.text(`${n} playing`, sx + 6, sy, { size: 4, weight: 700, color: '#7dffb8', maxWidth: x + w - 8 - sx - 6 });
    }
    // which one of the featured maps this is
    const f = this.featured;
    if (f.length > 1) {
      const i0 = this.heroIdx % f.length;
      f.forEach((_, i) => { ctx.beginPath(); ctx.arc(x + w - 8 - (f.length - 1 - i) * 5.5, y + 10, i === i0 ? 1.8 : 1.3, 0, Math.PI * 2); ctx.fillStyle = i === i0 ? PALETTE.white : 'rgba(255,255,255,0.3)'; ctx.fill(); });
    }
  }

  // a heading over a part of the Play page
  drawSection(e) {
    const [x, y] = e.rect, s = e.section, { ctx } = this;
    drawIcon(ctx, s.icon, x + 4, y + 6.5, 7);
    const tw = this.text(s.title, x + 11, y + 6.8, { size: 5.6, weight: 700 });
    if (s.key === 'now') { ctx.beginPath(); ctx.arc(x + 11 + tw + 5, y + 6.5, 2, 0, Math.PI * 2); ctx.fillStyle = GREEN; ctx.fill(); }
    const right = x + e.rect[2];
    if (s.more) {   // the whole header opens the section; this shows that it does
      const str = `See all ${s.all.length}`, sz = 3.9, w = PixelFont.measure(str, sz / PixelFont.CAP, 700) + 21;
      ctx.fillStyle = 'rgba(255,255,255,0.1)'; roundRect(ctx, right - w, y + 0.5, w, 12, 6, 0); ctx.fill();
      this.text(str, right - w + 6, y + 6.8, { size: sz, weight: 700 });
      drawIcon(ctx, 'next', right - 7.5, y + 6.5, 5);
      return;
    }
    const note = s.key === 'all' ? `${s.all.length} ${s.all.length === 1 ? 'map' : 'maps'}` : s.key === 'picks' ? 'chosen by staff' : s.key === 'recent' ? `on this ${DEVICE}` : '';
    if (note) this.text(note, right, y + 7, { size: 3.8, weight: 500, align: 'right', color: LIGHT });
  }

  // Wrap text into at most maxLines lines of width maxW, as big as fits (between max and min size).
  fitLines(str, maxW, max, min, maxLines, maxH) {
    const words = String(str).trim().split(/\s+/);
    const width = (t, size) => PixelFont.measure(t, size / PixelFont.CAP, 700);
    const wrap = (size) => {
      const lines = [];
      for (const w of words) {
        const last = lines[lines.length - 1];
        if (last !== undefined && width(last + ' ' + w, size) <= maxW) lines[lines.length - 1] = last + ' ' + w;
        else lines.push(w);
      }
      return lines;
    };
    for (let size = max; size >= min; size -= 0.2) {
      const lines = wrap(size);
      const tall = lines.length * size * 1.5;
      if (lines.length <= maxLines && tall <= maxH + size * 0.5 && lines.every((l) => width(l, size) <= maxW)) return { size, lines };
    }
    // still too long: the smallest size, the rest cut with '…'
    const lines = wrap(min);
    const out = lines.slice(0, maxLines);
    if (lines.length > maxLines) out[maxLines - 1] = out[maxLines - 1] + ' ' + lines.slice(maxLines).join(' ');
    return { size: min, lines: out.map((l) => PixelFont.clip(l, maxW, min / PixelFont.CAP, 700)) };
  }

  drawScrollbar(e) {
    const [x, y, w, h] = e.rect, { ctx } = this, view = this.listBottom - this.listTop, total = this.contentHeight;
    const thumb = Math.max(14, h * view / Math.max(view, total));
    const ty = y + (h - thumb) * (this.maxScroll ? this.scroll / this.maxScroll : 0);
    const hot = this.hover === e.id;
    ctx.fillStyle = 'rgba(0,0,0,0.3)'; roundRect(ctx, x, y, w, h, w / 2, 0); ctx.fill();
    ctx.fillStyle = hot ? PALETTE.white : 'rgba(255,255,255,0.5)'; roundRect(ctx, x + 1, ty + 1, w - 2, thumb - 2, (w - 2) / 2, 0); ctx.fill();
  }

  // published: a filled blue circle with a check. Only on this device: an empty ring.
  statusIcon(cx, cy, published, r = 5) {
    const { ctx } = this;
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
    if (published) {
      ctx.fillStyle = PALETTE.blue; ctx.fill();
      ctx.beginPath(); ctx.moveTo(cx - r * 0.45, cy + r * 0.02); ctx.lineTo(cx - r * 0.1, cy + r * 0.38); ctx.lineTo(cx + r * 0.5, cy - r * 0.35);
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = Math.max(0.9, r * 0.26); ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.stroke();
    } else {
      ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = Math.max(0.9, r * 0.22); ctx.stroke();
    }
    return r * 2;
  }

  drawSavedRow(e) {
    const [x, y, w, h] = e.rect, m = e.local;
    this.box(x, y, w, h, { fill: PALETTE.slate, radius: 7 });
    const published = !!(m.publishedId || m.crew?.published_id);
    this.statusIcon(x + 14, y + h / 2, published, 5.5);
    const named = m.title?.trim();
    this.text(named || 'Untitled map', x + 26, y + 11.5, { size: 5.8, weight: 700, maxWidth: w - 140, color: named ? PALETTE.white : LIGHT });
    const shapes = m.remote ? m.shapeCount : m.map?.shapes?.length || 0;
    const crewText = m.crew ? (m.crew.role === 'owner' ? `Your crew of ${m.crew.members?.length || 1}` : `${m.crew.owner_name}'s map  ·  you're in the crew`) : m.crewId ? 'Shared with friends' : null;
    const bits = [crewText || (published ? 'Published' : `Only on this ${DEVICE}`), `${shapes} ${shapes === 1 ? 'shape' : 'shapes'}`];
    if (m.online?.best_ms) bits.push(`best ${formatTime(m.online.best_ms)}`);
    else bits.push(`edited ${timeAgo(m.updated)}`);
    this.text(bits.join('  ·  '), x + 26, y + 22.5, { size: 4.2, weight: 500, color: LIGHT, maxWidth: w - 140 });
  }

  drawMineRow(e) {
    const [x, y, w, h] = e.rect, m = e.map;
    this.box(x, y, w, h, { fill: PALETTE.slate, radius: 7 });
    this.text(m.title || 'Untitled', x + 10, y + 11.5, { size: 5.8, weight: 700, maxWidth: w - 120 });
    const bits = [`${m.shapes || 0} shapes`, `${m.runners || 0} ${Number(m.runners) === 1 ? 'runner' : 'runners'}`];
    if (m.best_ms) bits.push(`best ${formatTime(m.best_ms)}`);
    this.text(bits.join('  ·  '), x + 10, y + 22.5, { size: 4.2, weight: 500, color: LIGHT, maxWidth: w - 120 });
  }

  drawConfirm(ctx, W, H) {
    ctx.fillStyle = 'rgba(5,6,8,0.62)';
    roundRect(ctx, 0, 0, W, H, 12); ctx.fill();
    const dw = 236, dh = 100, dx = (W - dw) / 2, dy = (H - dh) / 2;
    this.box(dx, dy, dw, dh, { fill: PALETTE.slate, radius: 10, edge: 'rgba(255,255,255,0.12)' });
    const c = this.confirm, dw2 = 236;
    const lines = c.kind === 'leave' ? [`You can't open it anymore unless ${c.owner || 'the owner'} invites you again.`, '']
      : c.kind === 'crew' ? ['Your crew loses it too.', "This can't be undone."]
      : c.kind === 'local'
        ? [`It's removed from this ${DEVICE}${c.crewId ? ' and from your crew' : ''}.`, "This can't be undone."]
        : [`It's taken offline for everyone, with its leaderboard, and removed from this ${DEVICE}.`, "This can't be undone."];
    this.text(c.kind === 'leave' ? `Leave the crew for “${c.title?.trim() || 'Untitled map'}”?` : `Delete “${c.title?.trim() || 'Untitled map'}”?`, dx + 14, dy + 17, { size: 6.2, weight: 700, maxWidth: dw2 - 28 });
    this.text(lines[0], dx + 14, dy + 33, { size: 4.2, weight: 500, color: LIGHT, maxWidth: dw2 - 28 });
    this.text(c.error || lines[1], dx + 14, dy + 44, { size: 4.2, weight: 500, color: this.confirm.error ? '#ff8a8f' : LIGHT, maxWidth: dw - 28 });
    for (const e of this.elements) this.drawButton(e, { disabled: e.disabled });
  }

  onPress(e) {
    const id = e.id;
    if (id === 'refresh') { this.fetch(); return; }
    if (id === 'back' && this.cat) { this.cat = null; this.layout(); this.scrollTo(this.catScroll, true); return; }
    if (id === 'back') { if (this.openFromMenu) this.hide(); else this.go(SCENES.menu); }
    else if (id.startsWith('sec:') && e.section?.more && !this.cat) { this.catScroll = this.scrollTarget; this.cat = e.section.key; this.layout(); this.scrollTo(0, true); return; }
    else if (id === 'newmap') this.openMaker({ mode: 'new' });
    else if (id.startsWith('edit:')) this.openMaker({ mode: 'edit', id: e.map.id, title: e.map.title });
    else if (id.startsWith('open:')) this.openMaker(e.local.crewOnly ? { mode: 'crew', id: e.local.crew.id } : e.local.remote ? { mode: 'edit', id: e.local.publishedId, title: e.local.title } : { mode: 'local', localId: e.local.id });
    else if (id.startsWith('leave:')) this.confirm = { kind: 'leave', crewId: e.local.crew.id, owner: e.local.crew.owner_name, title: e.local.title };
    else if (id.startsWith('del:')) this.confirm = { kind: 'online', id: e.map.id, title: e.map.title };
    else if (id.startsWith('sdel:')) this.confirm = { kind: e.local.publishedId ? 'online' : e.local.crewOnly ? 'crew' : 'local', id: e.local.publishedId || e.local.id, localId: e.local.remote ? null : e.local.id, crewId: e.local.crew?.role === 'owner' ? e.local.crew.id : e.local.crewId || null, title: e.local.title };
    else if (id === 'cancel') this.confirm = null;
    else if (id === 'reallydelete') this.deleteMap();
    else if (id === 'heroplay' && e.map) { this.playNow(e.map); return; }
    else if (e.map && id.startsWith('map:')) this.openPage(e.map);
    else if (id === 'pgpick') this.togglePick();
    // a map's page
    else if (id === 'pgback') { if (this.page.stage) { this.page.stage = null; this.page.note = ''; } else this.page = null; }
    else if (id === 'play') { const m = this.page.map; pickMap({ id: m.id, title: m.title, author: m.author }); this.go(SCENES.play); }
    else if (id === 'pgreport') this.page.stage = 'report';
    else if (id.startsWith('reason:')) this.reportMap(e.reason);
    else if (id === 'mkprev' || id === 'mknext') this.page.first = Math.max(0, this.page.first + (id === 'mknext' ? 4 : -4));
    this.layout();
  }

  async deleteMap() {
    const c = this.confirm;
    if (!c || this.busy) return;
    this.busy = true; c.error = null;
    this.layout(); this.draw();
    try {
      const f = getFriends(this.engine);
      if (c.kind === 'leave') { await f.rpc('crew_leave', { p_map: c.crewId }); this.crews = (this.crews || []).filter((x) => x.id !== c.crewId); }
      else if (c.crewId) { await f.rpc('crew_delete', { p_map: c.crewId }).catch((err) => { if (!/crew/.test(err.message)) throw err; }); this.crews = (this.crews || []).filter((x) => x.id !== c.crewId); }
      if (c.kind === 'leave' || c.kind === 'crew') { /* done */ }
      else if (c.kind === 'local') LocalMaps.remove(c.id);
      else {
        const p = await ensureProfileOnline(this.engine);
        await this.engine.cloud.rpc('delete_map', { p_player: p.id, p_secret: p.secret, p_map: c.id });
        this.mine = this.mine.filter((m) => m.id !== c.id);
        if (c.localId) LocalMaps.remove(c.localId);
        const copy = LocalMaps.byPublished(c.id);
        if (copy) LocalMaps.remove(copy.id);
      }
      this.saved = LocalMaps.all();
      this.confirm = null;
      this.scrollTo(this.scrollTarget, true);
    } catch (err) {
      c.error = `Couldn't delete: ${err.message}`;
    }
    this.busy = false;
    this.layout(); this.draw();
  }

  openMaker(open) {
    window.canopyMakerOpen = open;
    this.go(SCENES.create);
  }

  go(path) {
    if (this.leaving) return;
    this.leaving = true;
    setTimeout(() => this.engine.loadScene(path, { title: path === SCENES.create ? 'Map maker' : '' }).catch((err) => { this.leaving = false; console.error(err.message); }), 150);
  }
}

// ================================================================= Leaderboard (in a map)
// Add it to an entity in the Map scene and move it where you want it with the editor's gizmo.
// With no Leaderboard in the scene, one is put next to each map's spawn point.
export class Leaderboard extends TouchPanel {
  static category = 'Speedrun';
  static allowMultiple = false;
  static props = {
    width: { type: 'number', default: 1.5, min: 0.2, max: 10, step: 0.05 },
    height: { type: 'number', default: 1.1, min: 0.2, max: 10, step: 0.05 },
    followSpawn: { type: 'bool', default: false, label: 'Follow Spawn', tooltip: "Move next to each map's spawn point when a map loads. Off: it stays where you put it in the editor." },
    ...TouchPanel.panelProps,
  };

  onAttach() { this.rows = []; this.page = 0; this.owner = null; this.status = 'Loading…'; super.onAttach(); }

  get pages() { return Math.max(1, Math.ceil(this.rows.length / 10)); }

  layout() {
    const W = this.canvas.width, H = this.canvas.height, pad = 12, fy = H - pad - 20;
    this.elements = [
      { id: 'prev', icon: 'back', color: GREY, rect: [W - pad - 46, 45, 20, 16], disabled: this.page <= 0 },
      { id: 'next', icon: 'next', color: GREY, rect: [W - pad - 20, 45, 20, 16], disabled: this.page >= this.pages - 1 },
      { id: 'respawn', label: 'Respawn', icon: 'refresh', color: GREY, rect: [W - pad - 64 - 6 - 78, fy, 78, 20] },
      { id: 'leave', label: 'Leave', icon: 'back', color: GREY, rect: [W - pad - 64, fy, 64, 20] },
    ];
  }

  drawContent(ctx, W, H) {
    const o = this.owner, pad = 12;
    this.text(o?.title || 'Map', pad, 18, { size: 9, weight: 700, maxWidth: W - 130 });
    this.text(o?.author ? `by ${o.author}` : '', pad, 31, { size: 4.4, weight: 500, color: LIGHT, maxWidth: W - 130 });
    // which server you're on
    const net = o ? this.engine.network : null, L = net?.lobby;   // (no owner = the editor's preview)
    const inMap = o?.mapId ? net.mapCounts()[o.mapId] || (L ? L.count : 0) : 0;
    const serverText = L ? `Server ${L.code}  ·  ${L.count}/${L.max}` : !net ? 'Server' : net.status === 'online' ? 'Joining a server…' : 'Offline';
    const sw = this.text(serverText, W - pad, 18, { size: 4.6, weight: 600, align: 'right', color: L ? PALETTE.white : LIGHT });
    ctx.beginPath(); ctx.arc(W - pad - sw - 6, 18, 2, 0, Math.PI * 2); ctx.fillStyle = L ? GREEN : LIGHT; ctx.fill();
    if (L) this.text(`${inMap} in this map`, W - pad, 31, { size: 4.2, weight: 500, align: 'right', color: LIGHT });

    // the board
    this.caption('Top 50', pad, 53);
    this.text(`${this.page + 1} / ${this.pages}`, W - pad - 52, 53, { size: 4.2, weight: 500, align: 'right', color: LIGHT });
    const top = 64, rh = 12.6, me = o ? this.engine.profile.id : null;
    const list = this.rows.slice(this.page * 10, this.page * 10 + 10);
    if (!list.length) {
      this.text(this.status || 'No runs yet', W / 2, top + 50, { size: 5.5, weight: 700, align: 'center' });
      if (!this.status) this.text('Touch the green orb to start the clock.', W / 2, top + 63, { size: 4.3, weight: 500, align: 'center', color: LIGHT });
    }
    const medal = ['#f0c04a', '#c9d1dc', '#d39062'];
    list.forEach((r, i) => {
      const y = top + i * rh;
      if (r.player_id === me) {
        ctx.fillStyle = 'rgba(240,192,74,0.13)'; roundRect(ctx, pad - 4, y, W - pad * 2 + 8, rh - 1, 4); ctx.fill();
        ctx.fillStyle = this.accent; roundRect(ctx, pad - 4, y + 2, 1.6, rh - 5, 0.8); ctx.fill();
      } else if (i % 2) { ctx.fillStyle = 'rgba(255,255,255,0.025)'; roundRect(ctx, pad - 4, y, W - pad * 2 + 8, rh - 1, 4); ctx.fill(); }
      const cy = y + rh / 2 - 0.5;
      this.text(String(r.rank), pad + 12, cy, { size: 4.6, weight: 700, align: 'right', color: medal[r.rank - 1] || LIGHT });
      ctx.beginPath(); ctx.arc(pad + 21, cy, 2.2, 0, Math.PI * 2); ctx.fillStyle = r.color || '#ffffff'; ctx.fill();
      this.text(r.name || 'Player', pad + 28, cy, { size: 4.6, weight: 600, maxWidth: W - 130 });
      this.text(formatTime(r.time_ms), W - pad, cy, { size: 4.6, weight: 600, align: 'right' });
    });
    // you
    const mine = this.rows.find((r) => r.player_id === me);
    const clock = o?.clock, fy = H - pad - 10;
    if (mine) {
      this.caption('Your best', pad, fy - 5);
      this.text(`${formatTime(mine.time_ms)}  ·  #${mine.rank}`, pad, fy + 4, { size: 5.2, weight: 700 });
    } else if (clock?.best) {
      this.caption('Your best', pad, fy - 5);
      this.text(formatTime(clock.best), pad, fy + 4, { size: 5.2, weight: 700 });
    }
    for (const e of this.elements) this.drawButton(e, { disabled: e.disabled });
  }

  onPress(e) {
    if (e.id === 'prev') this.page = Math.max(0, this.page - 1);
    else if (e.id === 'next') this.page = Math.min(this.pages - 1, this.page + 1);
    else if (e.id === 'respawn') this.owner?.clock?.respawn();
    else if (e.id === 'leave') this.owner?.leave();
    this.layout();
  }
}

const LeaderboardPanel = Leaderboard;

// The map maker's stand-in for a map's leaderboard: looks like one, does nothing.
class BoardPreview extends Leaderboard {
  onAttach() {
    super.onAttach();
    this.status = 'Top times show up here';
    this.material.side = THREE.DoubleSide;
    this.layout(); this.draw();
  }
  update() {}
}

// ================================================================= moderation (engine.mod)
// Bans, mutes, reports and admin commands. The database decides everything: an admin is a player
// listed in the admins table (checked with their secret), so a name alone gives no powers.
// Every few seconds the game tells the database where you are (mod_poll) and gets back your
// ban/mute and any admin commands for you. Players in your lobby are looked up (peer_info) to
// know who they really are, and whether they are muted or banned (their voice and body are then
// cut on your side too). After an admin command the admin's game pings the lobby so everyone
// checks at once instead of waiting for the next poll.
const REPORT_REASONS = ['Bullying', 'Toxicity', 'Inappropriate behavior', 'Racism'];
const MAP_REASONS = ['Inappropriate', 'Offensive', 'Broken', 'Spam'];
const LENGTHS = [['10 min', 10], ['1 hour', 60], ['1 day', 1440], ['1 week', 10080], ['30 days', 43200], ['Forever', null]];
const MUTED_KEY = 'canopy.mutedPlayers';
const BAN_RED = '#ff5d66';
function fmtLeft(s) {
  if (s === null || s === undefined) return 'Permanent';
  s = Math.max(0, Math.round(s));
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${h}h left` : h ? `${h}h ${m}m left` : m ? `${m}m ${s % 60}s left` : `${s}s left`;
}
function ago(iso) {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  return !(s >= 60) ? 'just now' : s < 3600 ? `${Math.floor(s / 60)}m ago` : s < 86400 ? `${Math.floor(s / 3600)}h ago` : `${Math.floor(s / 86400)}d ago`;
}
const where = (o) => (o ? `${o.title || 'a map'}  ·  server ${o.lobby || '?'}` : 'Offline');

export function getMod(engine) { return (engine.mod ||= new Moderation(engine)); }

class Moderation {
  constructor(engine) {
    this.engine = engine;
    this.admin = false; this.ban = null; this.mute = null; this.statusAt = 0;
    this.last = null; this.seen = new Set();
    this.peers = new Map();          // peer id -> { id, name, color, admin, muted, banned }
    this.mapId = null;
    this.onAction = null;            // the map handles commands (kick, summon, close, map removed)
    this.overview = null; this.overviewAt = 0;
    this.version = 0;                // goes up whenever something shown in the menus changes
    try { this.localMuted = new Set(JSON.parse(localStorage.getItem(MUTED_KEY)) || []); } catch { this.localMuted = new Set(); }
    this.mutedPeers = new Set();     // muted before we knew who they are
    this.firstSeen = new Map();      // peer -> when we first saw them on the server
    this.peerInfoOk = false;         // the last look-up worked (so a missing player really didn't check in)
    this.watched = new Map();        // peer -> recent positions, for the speed check
    this._t = 0; this._ping = 0;
    const net = engine.network;
    // a server mute wins over the mic button; when it ends you get back your own choice
    const setMuted = net.setMuted.bind(net);
    this._setMuted = setMuted; this._selfMuted = !!net._muted;
    net.setMuted = (m) => { this._selfMuted = !!m; setMuted(!!m || !!this.mute); };
    net.on('lobby', () => this.soon(400));
    net.on('peer-join', () => { setTimeout(() => this.refreshPeers(), 2500); setTimeout(() => this.refreshPeers(), 9000); this.changed(); });
    net.on('peer-leave', (id) => { id = String(id); this.peers.delete(id); this.firstSeen.delete(id); this.watched.delete(id); this.changed(); });
  }

  changed() { this.version++; }
  left(s) { return s?.left === null || s?.left === undefined ? null : Math.max(0, s.left - (performance.now() - this.statusAt) / 1000); }
  soon(ms = 0) { clearTimeout(this._soon); this._soon = setTimeout(() => this.poll(), ms); }
  // someone in the lobby says an admin did something: check now (at most once a second)
  ping() { const now = performance.now(); if (now - this._ping < 1000) return; this._ping = now; this.soon(150); }
  pingAll() { try { this.engine.network.sendMessage({ t: 'mod-ping' }); } catch { /* not in a lobby */ } }
  tick(dt) {
    this._t += dt;
    if (this._t > (this.admin ? 6 : 8)) { this._t = 0; this.poll(); }
    // a timed ban/mute ran out: check (the database has the last word)
    for (const s of [this.ban, this.mute]) if (s && this.left(s) === 0 && performance.now() - this.statusAt > 1500) { this.soon(0); break; }
  }

  async rpc(name, args = {}) {
    await this.engine.cloud.ready;
    if (!this.engine.cloud.enabled) throw new Error('Offline');
    const p = await ensureProfileOnline(this.engine);
    return this.engine.cloud.rpc(name, { p_id: p.id, p_secret: p.secret, ...args });
  }

  async poll() {
    if (this.busy) { this.again = true; return; }
    this.busy = true;
    try {
      const net = this.engine.network, L = net.lobby;
      const r = await this.rpc('mod_poll', { p_peer: net.connected && net.id ? String(net.id) : null, p_lobby: L?.code || null, p_map: this.mapId || null, p_after: this.last });
      const was = JSON.stringify([this.admin, this.ban, this.mute]);
      this.admin = !!r.admin; this.role = r.role || null; this.ban = r.ban || null; this.mute = r.mute || null; this.statusAt = performance.now();
      this.last = Math.max(this.last ?? 0, Number(r.last) || 0);
      if (JSON.stringify([this.admin, this.ban, this.mute]) !== was) this.changed();
      this.applyMute();
      for (const a of r.actions || []) {
        if (this.seen.has(a.id)) continue;
        this.seen.add(a.id);
        try { this.onAction?.(a); } catch (err) { console.error(err); }
      }
      await this.refreshPeers();
    } catch (err) {
      console.warn('Moderation:', err.message);
    } finally {
      this.busy = false;
      if (this.again) { this.again = false; this.soon(300); }
    }
  }

  // a server mute: your microphone stays off until it ends
  applyMute() {
    const net = this.engine.network, want = !!this.mute || this._selfMuted;
    if (!!net._muted === want) return;
    if (net._mic) this._setMuted(want); else net._muted = want;   // voice not started yet: it starts muted
  }

  async refreshPeers() {
    const ids = this.engine.network.readyPeers.map((p) => String(p.id));
    for (const id of ids) if (!this.firstSeen.has(id)) this.firstSeen.set(id, performance.now());
    if (!ids.length) { if (this.peers.size) { this.peers.clear(); this.changed(); } return; }
    try {
      const list = (await this.engine.cloud.rpc('peer_info', { p_peers: ids })) || [];
      this.peerInfoOk = true;
      const next = new Map(list.map((x) => [String(x.peer), x]));
      if (JSON.stringify([...next]) !== JSON.stringify([...this.peers])) { this.peers = next; this.changed(); }
    } catch { this.peerInfoOk = false; /* try again next time */ }
  }

  // your own mute list (players you don't want to hear), kept on this device
  isMuted(peer) { const i = this.peers.get(peer); return this.mutedPeers.has(peer) || (!!i && this.localMuted.has(i.id)); }
  toggleMute(peer) {
    const i = this.peers.get(peer), on = !this.isMuted(peer);
    if (on) this.mutedPeers.add(peer); else this.mutedPeers.delete(peer);
    if (i) { if (on) this.localMuted.add(i.id); else this.localMuted.delete(i.id); }
    try { localStorage.setItem(MUTED_KEY, JSON.stringify([...this.localMuted].slice(-500))); } catch { /* full */ }
    this.changed();
    return on;
  }
  silenced(peer) { const i = this.peers.get(peer); return !!(i?.muted || i?.banned) || this.isMuted(peer) || this.unverified(peer) || !!this.engine.friends?.isBlocked(i?.id); }
  hidden(peer) { return !!this.peers.get(peer)?.banned || this.unverified(peer); }
  // on the server for a while but never checked in with the game's database (a modified or very old
  // copy of the game, e.g. dodging a ban): hidden and silent
  unverified(peer) {
    if (this.peers.has(peer) || !this.peerInfoOk) return false;
    const t = this.firstSeen.get(peer);
    return t !== undefined && performance.now() - t > 25000;
  }

  // other players' movement (from their position updates): faster than the game allows (a launch off
  // something bouncy at the biggest player size, plus what falling can add), again and again = report it
  watch(peer, x, y, z) {
    if (this.relaxed) return;                 // the map maker: everyone flies
    const now = performance.now();
    let w = this.watched.get(peer);
    if (!w) this.watched.set(peer, (w = { pts: [], hmax: y, strikes: [], reported: false }));
    const last = w.pts[w.pts.length - 1];
    if (last && now - last.t < 400 && Math.hypot(x - last.x, y - last.y, z - last.z) > 15) { w.pts = []; w.hmax = y; }   // a teleport (respawn, admin): start over
    w.pts.push({ t: now, x, y, z });
    w.hmax = Math.max(w.hmax, y);
    while (w.pts.length > 2 && now - w.pts[1].t >= 1000) w.pts.shift();
    const a = w.pts[0], dt = (now - a.t) / 1000;
    if (dt < 1 || dt > 3) { if (dt > 3) w.pts = [w.pts[w.pts.length - 1]]; return; }
    const d = Math.hypot(x - a.x, y - a.y, z - a.z), launch = 6.5 * 3 * 1.5, g = 9.8 * 1.5;
    const lim = 1.3 * (Math.sqrt(launch * launch + 2 * g * Math.max(0, w.hmax - Math.min(a.y, y))) + (this.platSpeed || 0)) * dt + 2;
    if (d > lim) { w.strikes.push(now); w.pts = [w.pts[w.pts.length - 1]]; w.speed = Math.round(d / dt); }
    w.strikes = w.strikes.filter((t) => now - t < 20000);
    const info = this.peers.get(peer);
    if (w.strikes.length >= 3 && !w.reported && info && !info.admin) {
      w.reported = true;
      this.rpc('report_player', { p_peer: peer, p_reason: 'Cheating', p_detail: `Seen moving ${w.speed} m/s (auto)` }).catch(() => { w.reported = false; });
    }
  }

  // Staff (the owner and mods). A mod's tools don't work on staff: only the owner can do that (the
  // database refuses it either way; this just greys the buttons out).
  isStaff(id) {
    if (!id) return false;
    if ((this.overview?.staff || []).includes(id)) return true;
    for (const p of this.peers.values()) if (p.id === id && p.admin) return true;
    return false;
  }
  canTouch(id) { return !id || this.role === 'owner' || !this.isStaff(id); }

  async loadOverview() {
    if (!this.admin || this._loading) return;
    this._loading = true;
    try { this.overview = await this.rpc('admin_overview'); this.overviewAt = performance.now(); this.overviewError = ''; }
    catch (err) { this.overviewError = err.message; this.overviewAt = performance.now(); }
    finally { this._loading = false; this.changed(); }
  }

  // an admin command, then tell the lobby to check right away
  async adminCall(name, args) {
    const r = await this.rpc(name, args);
    this.pingAll();
    this.loadOverview();
    setTimeout(() => this.refreshPeers(), 1200);
    return r;
  }
}

// ================================================================= friends
// Your friends, friend requests, blocks and notifications (Supabase: friends_poll and co.). One per
// game, kept across scenes. It checks in every few seconds while the game is open: that's what makes
// you show as online to your friends (unless you picked "Show me as offline").
const NOTE_POP_KEY = 'canopy.friendNotePopped', NOTE_READ_KEY = 'canopy.friendNoteRead';
export function getFriends(engine) { return (engine.friends ||= new Friends(engine)); }

class Friends {
  constructor(engine) {
    this.engine = engine;
    this.me = { appear_offline: false, joinable: true };
    this.friends = []; this.requests = []; this.invites = []; this.sent = new Set(); this.blocked = []; this.notes = [];
    this.loaded = false; this.error = ''; this.version = 0;
    this.place = 'ship';               // ship, map or maker: what your friends see
    this.queue = [];                   // notifications waiting to pop up
    this.search = { q: '', results: [], busy: false, error: '', seq: 0 };
    const num = (k) => { const v = Number(localStorage.getItem(k)); return Number.isFinite(v) && v > 0 ? v : null; };
    this.popped = num(NOTE_POP_KEY);   // null: first time on this device (old notifications don't pop up)
    this.read = num(NOTE_READ_KEY) || 0;
    this._t = 99;
    this._timer = setInterval(() => this.tick(), 1000);
  }

  changed() { this.version++; }
  tick() { if (document.hidden) return; if (++this._t >= 8) { this._t = 0; this.poll(); } }
  soon() { this._t = 99; }

  async rpc(name, args = {}) {
    await this.engine.cloud.ready;
    if (!this.engine.cloud.enabled) throw new Error('Offline');
    const p = await ensureProfileOnline(this.engine);
    return this.engine.cloud.rpc(name, { p_id: p.id, p_secret: p.secret, ...args });
  }

  async poll() {
    if (this.busy) { this.again = true; return; }
    this.busy = true;
    try {
      this.apply(await this.rpc('friends_poll', { p_place: this.place }));
      this.loaded = true; this.error = '';
    } catch (err) {
      this.error = err.message;
    } finally {
      this.busy = false; this.changed();
      if (this.again) { this.again = false; this.poll(); }
    }
  }

  apply(r) {
    this.me = r?.me || this.me;
    this.friends = r?.friends || []; this.requests = r?.requests || []; this.sent = new Set(r?.sent || []);
    this.blocked = r?.blocked || []; this.notes = r?.notes || []; this.invites = r?.invites || [];
    const top = this.notes.reduce((m, n) => Math.max(m, Number(n.id) || 0), 0);
    if (this.popped === null) this.popped = top;
    else {
      const now = performance.now();
      for (const n of [...this.notes].reverse()) {
        if (Number(n.id) <= this.popped) continue;
        if (n.kind === 'request' && !this.requests.some((q) => q.id === n.other)) continue;   // already answered
        if (n.kind === 'invite' && !this.invites.some((q) => q.map === n.map)) continue;
        this.queue.push({ ...n, got: now });
      }
    }
    this.popped = Math.max(this.popped, top);
    try { localStorage.setItem(NOTE_POP_KEY, String(this.popped)); } catch { /* full */ }
  }

  // the next notification to pop up (ones that waited too long are dropped)
  nextPopup() {
    const now = performance.now();
    while (this.queue.length && now - this.queue[0].got > 20000) this.queue.shift();
    return this.queue.shift() || null;
  }

  // the Notifications tab: friend requests waiting for you, then who accepted yours
  get items() {
    return [...this.requests.map((r) => ({ type: 'request', ...r })), ...this.invites.map((r) => ({ type: 'invite', ...r })), ...this.notes.filter((n) => n.kind === 'accepted').map((n) => ({ type: 'accepted', id: n.other, name: n.name, color: n.color, at: n.at, nid: Number(n.id) }))];
  }
  get unread() { return this.requests.length + this.invites.length + this.notes.filter((n) => n.kind === 'accepted' && Number(n.id) > this.read).length; }
  markRead() {
    const top = this.notes.reduce((m, n) => Math.max(m, Number(n.id) || 0), 0);
    if (top <= this.read) return;
    this.read = top;
    try { localStorage.setItem(NOTE_READ_KEY, String(top)); } catch { /* full */ }
    this.changed();
  }

  friend(id) { return this.friends.find((f) => f.id === id) || null; }
  // a player's published maps: { list (null while loading), error }
  mapsOf(id) {
    this._maps ||= new Map();
    let m = this._maps.get(id);
    if (!m) this._maps.set(id, (m = { list: null, error: '', at: -Infinity, busy: false }));
    if (!m.busy && performance.now() - m.at > 60000) {
      m.busy = true;
      this.engine.cloud.rpc('list_my_maps', { p_player: id })
        .then((r) => { m.list = r || []; m.error = ''; })
        .catch((err) => { m.error = err.message; if (!m.list) m.list = null; })
        .finally(() => { m.busy = false; m.at = performance.now(); this.changed(); });
    }
    return m;
  }
  isBlocked(id) { return !!id && this.blocked.some((b) => b.id === id); }
  canJoin(f) { return !!(f?.online && f.joinable && f.where?.map); }

  // ---------------------------------------------------------------- actions (then check again)
  async request(id) {
    const r = await this.rpc('friend_request', { p_target: id });
    if (r === 'sent') this.sent.add(id); else this.requests = this.requests.filter((q) => q.id !== id);
    this.changed(); this.poll();
    return r;
  }
  async respond(id, accept) {
    const r = await this.rpc('friend_respond', { p_from: id, p_accept: accept });
    this.requests = this.requests.filter((q) => q.id !== id); this.changed(); this.poll();
    return r;
  }
  async respondCrew(map, accept) {
    const r = await this.rpc('crew_respond', { p_map: map, p_accept: accept });
    this.invites = this.invites.filter((q) => q.map !== map); this.changed(); this.poll();
    return r;
  }
  async unfriend(id) {
    await this.rpc('unfriend', { p_target: id });
    this.friends = this.friends.filter((f) => f.id !== id); this.changed(); this.poll();
  }
  async block(id, on) {
    await this.rpc('set_block', { p_target: id, p_block: on });
    if (on) { this.friends = this.friends.filter((f) => f.id !== id); this.requests = this.requests.filter((q) => q.id !== id); }
    else this.blocked = this.blocked.filter((b) => b.id !== id);
    this.search.results = this.search.results.filter((x) => x.id !== id);
    this.changed(); this.poll();
    this.engine.mod?.changed();
  }
  async setting(args) {
    this.me = await this.rpc('set_friend_settings', args) || this.me;
    this.changed();
  }
  async find(q) {
    const s = this.search, seq = ++s.seq;
    s.q = q; s.busy = true; s.error = ''; this.changed();
    try {
      const r = q.trim() ? await this.rpc('search_players', { p_query: q }) : [];
      if (seq === s.seq) s.results = r || [];
    } catch (err) { if (seq === s.seq) { s.results = []; s.error = err.message; } }
    finally { if (seq === s.seq) { s.busy = false; this.changed(); } }
  }
}

// ================================================================= profile pictures
// 420 x 420 JPEGs taken with the photo camera (Profile > Change picture). Kept in memory once
// loaded; the friends list says which version each player has, so a new one is fetched when it changes.
const PHOTO = 420;
class Avatars {
  constructor(engine) { this.engine = engine; this.cache = new Map(); this.wait = new Set(); }
  // a player's picture (an <img> once loaded), or null. v: their picture's version (null: none)
  get(id, v) {
    if (!id || !v) return null;
    let a = this.cache.get(id);
    if (!a) this.cache.set(id, (a = { v: 0, img: null, want: 0, failed: -Infinity }));
    if (a.v !== v && a.want !== v && performance.now() - a.failed > 30000) {
      a.want = v; this.wait.add(id);
      clearTimeout(this._t); this._t = setTimeout(() => this.fetch(), 60);
    }
    return a.v === v ? a.img : a.img;   // the old one until the new one arrives
  }
  async fetch() {
    const ids = [...this.wait].slice(0, 40);
    for (const id of ids) this.wait.delete(id);
    if (this.wait.size) this._t = setTimeout(() => this.fetch(), 60);
    if (!ids.length) return;
    try {
      const rows = (await this.engine.cloud.rpc('get_avatars', { p_ids: ids })) || [];
      for (const id of ids) {
        const r = rows.find((x) => x.id === id), a = this.cache.get(id);
        if (r) this.show(id, r.jpeg, r.v); else { a.v = a.want; a.img = null; }
      }
    } catch (err) {
      for (const id of ids) { const a = this.cache.get(id); a.want = 0; a.failed = performance.now(); }
    }
    this.changed();
  }
  show(id, jpeg, v) {
    const img = new Image();
    img.onload = () => {
      let a = this.cache.get(id);
      if (!a) this.cache.set(id, (a = { v: 0, img: null, want: 0, failed: -Infinity }));
      a.img = img; a.v = v; a.want = v;
      this.changed();
    };
    img.src = jpeg;
  }
  changed() { this.engine.friends?.changed(); }
}
function getAvatars(engine) { return (engine.avatars ||= new Avatars(engine)); }
// a player's profile picture in a circle on a panel, or their colour while they have none
function drawFace(panel, x, y, r, color, id, v) {
  const { ctx } = panel, img = getAvatars(panel.engine).get(id, v);
  if (img) { ctx.save(); ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.clip(); ctx.drawImage(img, x - r, y - r, r * 2, r * 2); ctx.restore(); return; }
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fillStyle = color || '#ffffff'; ctx.fill();
}

// A camera for your profile picture: it floats in front of you looking back at you. VR: grab it with
// a grip to move it (it keeps looking at you) and pull the trigger while holding it to take the photo.
// What it sees shows on the menu and on its little screens, 15 times a second.
class PhotoCam {
  constructor(engine, scene, player) {
    this.engine = engine; this.scene = scene; this.player = player;
    this.camera = new THREE.PerspectiveCamera(50, 1, 0.03, 4000);
    this.rtScene = new THREE.WebGLRenderTarget(PHOTO, PHOTO, { type: THREE.HalfFloatType, samples: 4 });
    this.rtOut = new THREE.WebGLRenderTarget(PHOTO, PHOTO);
    this.output = new OutputPass();
    this.pixels = new Uint8Array(PHOTO * PHOTO * 4);
    const canvas = () => { const c = document.createElement('canvas'); c.width = c.height = PHOTO; return c; };
    this.flip = canvas(); this.flipCtx = this.flip.getContext('2d'); this.image = this.flipCtx.createImageData(PHOTO, PHOTO);
    this.live = canvas(); this.liveCtx = this.live.getContext('2d');
    this.frame = 0; this.acc = 1; this.reading = false;
    this.pos = null; this.quat = new THREE.Quaternion(); this.anchor = null; this.held = null;
    this.gripOn = [false, false]; this.trigWas = [false, false];
    this.makeBody();
  }

  get scale() { return this.player?.playerScale || 1; }

  makeBody() {
    const g = new THREE.Group();
    const dark = new THREE.MeshStandardMaterial({ color: 0x2b2f38, roughness: 0.5, metalness: 0.2 });
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.065, 0.045), dark);
    const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.022, 0.025, 20).rotateX(Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x0b0c0f, roughness: 0.2, metalness: 0.6 }));
    lens.position.z = -0.034;
    const glass = new THREE.Mesh(new THREE.CircleGeometry(0.015, 20).rotateY(Math.PI), new THREE.MeshBasicMaterial({ color: 0x3a6ff0 }));
    glass.position.z = -0.047;
    const flash = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.012, 0.004), new THREE.MeshBasicMaterial({ color: 0xfff3c4 }));
    flash.position.set(0.032, 0.02, -0.024);
    // two little screens: one on the back, one on top facing the lens (a selfie screen, mirrored)
    this.screenTex = new THREE.CanvasTexture(this.live); this.screenTex.colorSpace = THREE.SRGBColorSpace;
    const screenMat = new THREE.MeshBasicMaterial({ map: this.screenTex, toneMapped: false });
    const back = new THREE.Mesh(new THREE.PlaneGeometry(0.05, 0.05), screenMat);
    back.position.set(0, 0, 0.0235);
    const top = new THREE.Mesh(new THREE.PlaneGeometry(0.05, 0.05), screenMat);
    top.rotation.y = Math.PI; top.scale.x = -1;
    top.position.set(0, 0.062, -0.01);
    const hinge = new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.056, 0.004), dark);
    hinge.position.set(0, 0.062, -0.0075);
    this.glow = new THREE.Mesh(new THREE.BoxGeometry(0.115, 0.08, 0.06), new THREE.MeshBasicMaterial({ color: 0xffffff, wireframe: true, transparent: true, opacity: 0.7, toneMapped: false }));
    this.glow.visible = false;
    g.add(box, lens, glass, flash, back, hinge, top, this.glow);
    this.scene.three.add(g);
    this.body = g;
  }

  update(dt) {
    const p = this.player;
    if (!p?._started) return;
    this.grab();
    this.aim(dt);
    // VR: the trigger of the hand holding it takes the photo
    for (let i = 0; i < 2; i++) {
      const v = p.gripFor?.(i)?.userData.source?.gamepad?.buttons?.[0]?.value ?? 0, on = v > 0.6;
      if (on && !this.trigWas[i] && this.held === i) this.onShutter?.();
      this.trigWas[i] = on;
    }
    this.acc += dt;
    if (this.acc >= 1 / 15 && !this.reading) { this.acc = 0; this.shoot(); }
  }

  grab() {
    const p = this.player;
    if (!p.vr || !this.pos) { this.release(); return; }
    const reach = 0.2 * this.scale;
    let near = false;
    for (let i = 0; i < 2; i++) {
      const v = p.gripFor?.(i)?.userData.source?.gamepad?.buttons?.[1]?.value ?? 0;
      const was = this.gripOn[i];
      this.gripOn[i] = was ? v > 0.35 : v > 0.6;
      const hand = p.currentHandPosition(i);
      const close = hand && hand.distanceTo(this.pos) < reach;
      if (close) near = true;
      if (this.gripOn[i] && !was && close && this.held === null) this.held = i;
      if (this.held === i && !this.gripOn[i]) this.release();
    }
    p.cameraHeld = [this.held === 0, this.held === 1];
    this.glow.visible = near || this.held !== null;
  }

  release() {
    if (this.held !== null) this.anchor = this.pos?.clone() || null;
    this.held = null;
    if (this.player) this.player.cameraHeld = [false, false];
    if (this.glow) this.glow.visible = false;
  }

  aim(dt) {
    const p = this.player, s = this.scale, up = new THREE.Vector3(0, 1, 0);
    const head = p.headPosition(), hq = p.headQuat?.clone() || new THREE.Quaternion();
    const target = head.clone().addScaledVector(up, -0.03 * s);
    const lookAt = (from) => new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(from, target, up));
    let pos, kp;
    if (this.held !== null) {
      const hand = p.currentHandPosition(this.held);
      pos = hand.clone().addScaledVector(head.clone().sub(hand).normalize(), -0.05 * s); kp = 40;
      this.anchor = pos.clone();
    } else if (this.anchor) { pos = this.anchor; kp = 40; }
    else {
      const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(hq); fwd.y = 0;
      if (fwd.lengthSq() < 1e-4) fwd.set(0, 0, -1);
      fwd.normalize();
      // desktop: a little to the side so it isn't in the middle of your view
      const side = p.vr ? 0 : 0.16;
      pos = head.clone().addScaledVector(fwd, (p.vr ? 0.55 : 0.7) * s).addScaledVector(new THREE.Vector3(-fwd.z, 0, fwd.x), side * s).addScaledVector(up, 0.04 * s);
      kp = 8;
    }
    if (!this.pos) { this.pos = pos.clone(); this.quat.copy(lookAt(pos)); }
    this.pos.lerp(pos, 1 - Math.exp(-dt * kp));
    this.quat.slerp(lookAt(this.pos), 1 - Math.exp(-dt * 12));
    const c = this.camera;
    c.position.copy(this.pos); c.quaternion.copy(this.quat);
    c.near = 0.03 * s; c.updateProjectionMatrix(); c.updateMatrixWorld(true);
    this.body.position.copy(this.pos); this.body.quaternion.copy(this.quat); this.body.scale.setScalar(s);
  }

  // one frame of what the camera sees (without the camera, the menu or anything stuck to your view)
  shoot() {
    const r = this.engine.renderer, xr = r.xr, three = this.scene.three, p = this.player;
    const hidden = [];
    const hide = (o) => { if (o && o.visible) { o.visible = false; hidden.push(o); } };
    hide(this.body);
    for (const e of this.scene.entities()) for (const c of e.components) {
      if (c instanceof MapMenu && c.mesh) { hide(c.mesh); hide(c.reticle); }
    }
    for (const ch of this.engine.getMainCamera?.()?.children || []) hide(ch);
    for (const ch of p.camComp?.camera?.children || []) hide(ch);
    const avatars = [];
    for (const e of this.scene.entities()) for (const c of e.components) if (c.typeName === 'GorillaAvatar' && !c.remoteSource) avatars.push(c);
    const heads = avatars.map((a) => a.head?.scale.x ?? 1);
    for (const a of avatars) { a.showArmsOnly?.(false); a.head?.scale.setScalar(1); }
    const prev = r.getRenderTarget(), xrWas = xr.enabled, shadows = r.shadowMap.autoUpdate;
    try {
      xr.enabled = false;
      r.shadowMap.autoUpdate = false;
      r.setRenderTarget(this.rtScene); r.clear();
      r.render(three, this.camera);
      this.output.render(r, this.rtOut, this.rtScene);
    } catch (err) {
      console.warn('Photo camera:', err.message);
    } finally {
      xr.enabled = xrWas; r.shadowMap.autoUpdate = shadows; r.setRenderTarget(prev);
      for (const o of hidden) o.visible = true;
      avatars.forEach((a, i) => { a.showArmsOnly?.(a.armsOnlyInFirstPerson && (p.firstPerson || p.uiFirstPerson)); a.head?.scale.setScalar(heads[i]); });
    }
    this.reading = true;
    r.readRenderTargetPixelsAsync(this.rtOut, 0, 0, PHOTO, PHOTO, this.pixels)
      .then(() => {
        if (this.disposed) return;
        this.image.data.set(this.pixels);
        this.flipCtx.putImageData(this.image, 0, 0);
        const c = this.liveCtx;
        c.save(); c.scale(1, -1); c.drawImage(this.flip, 0, -PHOTO); c.restore();   // GPU rows run bottom-up
        this.screenTex.needsUpdate = true;
        this.frame++;
      })
      .catch((err) => console.warn('Photo camera:', err.message))
      .finally(() => { this.reading = false; });
  }

  // the photo: a copy of the last frame
  take() {
    if (!this.frame) return null;
    const c = document.createElement('canvas'); c.width = c.height = PHOTO;
    c.getContext('2d').drawImage(this.live, 0, 0);
    return c;
  }

  dispose() {
    this.disposed = true;
    this.release();
    this.body.removeFromParent();
    this.body.traverse((o) => { o.geometry?.dispose(); o.material?.dispose?.(); });
    this.screenTex.dispose(); this.rtScene.dispose(); this.rtOut.dispose(); this.output.dispose?.();
  }
}

// a photo as a JPEG small enough to keep online
function photoJpeg(canvas) {
  for (const q of [0.85, 0.75, 0.62, 0.5, 0.38]) {
    const url = canvas.toDataURL('image/jpeg', q);
    if (url.length <= 115000) return url;
  }
  return null;
}

// What a friend is doing, for their row and their profile.
function friendStatus(f) {
  if (!f?.online) return ['Offline', LIGHT];
  if (f.where?.map) return [`Playing ${f.where.title || 'a map'}`, GREEN];
  return [{ ship: 'On the spaceship', maker: 'Building a map', map: 'In a map' }[f.place] || 'Online', GREEN];
}

// ================================================================= building a map with friends (a crew)
// The owner invites friends (Map tab > Invite friends). Everyone in the crew can open it from My maps
// and build at the same time: the maker joins a server just for that map, and each change goes to the
// others as the blocks that changed (by id). The map is also kept online (crew_maps) for everyone
// between sessions. Only the owner can publish or delete it; the others can leave the crew.
const CREW_CHUNK = 12000;
const crewLobby = (id) => 'c' + String(id).replace(/[^0-9a-f]/gi, '');

// a map's parts by id, as text (to see what changed)
function mapIndex(m) {
  const out = { shapes: new Map(), orbs: new Map(), mk: {} };
  for (const x of m.shapes || []) if (x.u) out.shapes.set(x.u, JSON.stringify(x));
  for (const x of m.orbs || []) if (x.u) out.orbs.set(x.u, JSON.stringify(x));
  for (const k of ['spawn', 'start', 'end', 'board']) out.mk[k] = m[k] ? JSON.stringify(m[k]) : null;
  return out;
}
// what changed from a to b (indexes): { set, del, oset, odel, mk } or null
function mapDiff(a, b) {
  const ops = {};
  const side = (A, B, set, del) => {
    for (const [u, j] of B) if (A.get(u) !== j) (ops[set] ||= []).push(JSON.parse(j));
    for (const u of A.keys()) if (!B.has(u)) (ops[del] ||= []).push(u);
  };
  side(a.shapes, b.shapes, 'set', 'del');
  side(a.orbs, b.orbs, 'oset', 'odel');
  for (const k of Object.keys(b.mk)) if (a.mk[k] !== b.mk[k]) (ops.mk ||= {})[k] = b.mk[k] ? JSON.parse(b.mk[k]) : null;
  return Object.keys(ops).length ? ops : null;
}
// a friend's changes made to a saved copy of the map (the undo history), so undo only undoes yours
function patchMap(m, ops) {
  if (!m) return m;
  const fix = (list, set, del) => {
    const out = (list || []).filter((x) => !del?.includes(x.u));
    for (const d of set || []) { const i = out.findIndex((x) => x.u === d.u); if (i >= 0) out[i] = d; else out.push(d); }
    return out;
  };
  m.shapes = fix(m.shapes, ops.set, ops.del);
  if (ops.oset || ops.odel) m.orbs = fix(m.orbs, ops.oset, ops.odel);
  for (const [k, v] of Object.entries(ops.mk || {})) m[k] = v;
  return m;
}

class Crew {
  // info: from crew_get / crew_create: { id, key, role, owner, owner_name, title, members, published_id }
  constructor(maker, info) {
    this.maker = maker; this.engine = maker.engine; this.info = info;
    this.id = info.id; this.key = info.key; this.role = info.role;
    this.members = [...(info.members || [])];
    this.since = Date.now() + Math.random();   // who opened it first (they send the map to the others)
    this.synced = false; this.here = new Map(); this.invited = new Set(); this.parts = new Map(); this.seq = 0;
  }
  get owner() { return this.role === 'owner'; }
  get net() { return this.engine.network; }
  get lobby() { return crewLobby(this.id); }
  isMember(id) { return this.members.some((m) => m.id === id); }
  changed() { this.onChange?.(); }

  start() {
    const net = this.net;
    this.rebase();
    this.loadBase = this.base; this.loadTitle = this.maker.title;   // the map as it was opened (to merge with a friend's)
    this.offs = [
      net.on('message', (peer, msg) => this.onMessage(String(peer), msg)),
      net.on('peer-join', (peer) => this.hello(String(peer))),
      net.on('peer-leave', (peer) => { this.here.delete(String(peer)); this.changed(); }),
    ];
    try {
      net.connect('')?.catch?.((err) => console.warn('Crew:', err.message));
      if (net.lobby && net.lobby.map !== this.lobby) net.leave();
      net.joinPublic(this.lobby);
    } catch (err) { console.warn('Crew:', err.message); }
    for (const p of net.readyPeers || []) this.hello(String(p.id));
    // talk to each other while you build
    try { findComp(this.maker.scene, 'GorillaNetwork')?.startVoice(); } catch (err) { console.warn(err.message); }
  }

  stop({ save = true } = {}) {
    if (this.stopped) return;
    this.stopped = true;
    clearTimeout(this._lt); clearTimeout(this._saveT);
    for (const off of this.offs || []) off();
    if (save && !this.lost) { try { this.flushLocal(); } catch { /* gone */ } if (this.dirty) this.saveServer(); }
    try { if (this.net.lobby?.map === this.lobby) this.net.leave(); } catch { /* ignore */ }
  }

  // ---------------------------------------------------------------- sending
  send(obj, to = null) {
    const full = { t: 'crew', k: this.key, ...obj }, text = JSON.stringify(full);
    if (text.length <= CREW_CHUNK) { this.net.sendMessage(full, to); return; }
    const id = ++this.seq, n = Math.ceil(text.length / CREW_CHUNK);
    for (let i = 0; i < n; i++) this.net.sendMessage({ t: 'crew', k: this.key, op: 'part', id, i, n, d: text.slice(i * CREW_CHUNK, (i + 1) * CREW_CHUNK) }, to);
  }

  me() { const p = this.engine.profile; return { pid: p.id, name: p.name }; }
  hello(peer) { this.send({ op: 'hello', since: this.since, ...this.me() }, peer); }

  // what you just changed, to the others (a moment after each change)
  local() {
    if (this.stopped || this.lost || this._lt) return;
    this._lt = setTimeout(() => { this._lt = null; this.flushLocal(); }, 120);
  }
  flushLocal() {
    clearTimeout(this._lt); this._lt = null;
    if (this.stopped && !this.dirty && !this.base) return;
    const m = this.maker, now = mapIndex(m.world.serialize()), ops = mapDiff(this.base, now);
    const title = m.title !== this.baseTitle ? m.title : undefined;
    this.base = now; this.baseTitle = m.title;
    if (!ops && title === undefined) return;
    if (!this.stopped) this.send({ op: 'ops', ops: ops || {}, title });
    this.dirty = true;
    this.saveSoon();
  }
  rebase() { this.base = mapIndex(this.maker.world.serialize()); this.baseTitle = this.maker.title; }

  // ---------------------------------------------------------------- receiving
  onMessage(peer, m) {
    if (m?.t !== 'crew' || m.k !== this.key || this.stopped) return;
    if (m.op === 'part') {
      const key = peer + ':' + m.id;
      let p = this.parts.get(key);
      if (!p) this.parts.set(key, (p = { n: m.n, got: 0, d: [] }));
      if (p.d[m.i] === undefined) { p.d[m.i] = String(m.d || ''); p.got++; }
      if (p.got < p.n) return;
      this.parts.delete(key);
      try { this.handle(peer, JSON.parse(p.d.join(''))); } catch (err) { console.warn('Crew:', err.message); }
      return;
    }
    this.handle(peer, m);
  }

  handle(peer, m) {
    if (m.op === 'hello') {
      this.here.set(peer, { id: m.pid, name: String(m.name || 'Player').slice(0, 24) });
      if (m.pid && !this.isMember(m.pid)) this.members.push({ id: m.pid, name: m.name, role: 'editor' });
      // you were here first: send them the map as it is now
      if (this.since < m.since) this.send({ op: 'snap', since: this.since, scene: this.maker.world.serialize(), title: this.maker.title }, peer);
      this.changed();
    } else if (m.op === 'snap') {
      // from someone who opened it before you: theirs is the map, with anything you did before you met put back on top
      if (this.synced || !(m.since < this.since)) return;
      this.synced = true;
      const mk = this.maker, mine = mapDiff(this.loadBase, mapIndex(mk.world.serialize()));
      const myTitle = mk.title !== this.loadTitle ? mk.title : undefined;
      mk.loadShared(m.scene, m.title);
      if (mine || myTitle !== undefined) mk.applyShared(mine || {}, myTitle);
      this.rebase();
      if (mine || myTitle !== undefined) { this.send({ op: 'ops', ops: mine || {}, title: myTitle }); this.dirty = true; this.saveSoon(); }
      this.changed();
    } else if (m.op === 'ops') {
      this.flushLocal();                      // yours go first, so theirs don't swallow them
      this.maker.applyShared(m.ops || {}, m.title);
      this.rebase();
      this.changed();
    }
  }

  // ---------------------------------------------------------------- kept online
  saveSoon() { clearTimeout(this._saveT); this._saveT = setTimeout(() => this.saveServer(), 2500); }
  async saveServer() {
    clearTimeout(this._saveT);
    if (this.lost) return;
    const m = this.maker, scene = m.world.serialize(), title = m.title.trim();
    this.dirty = false;
    try {
      await getFriends(this.engine).rpc('crew_save', { p_map: this.id, p_title: title, p_scene: scene });
      this.savedAt = Date.now();
    } catch (err) {
      if (/crew/.test(err.message)) { this.lost = true; m.info?.("This map isn't shared with you anymore", ORANGE, 5000); this.changed(); }
      else { this.dirty = true; if (!this.stopped) this.saveSoon(); }
    }
  }
}

// ================================================================= the friend pop-up
// A friend request or an accepted request, at the top of your view for 3 seconds.
// a coin, for the coins you have (the shop's panels draw the same one)
function drawCoin(ctx, x, y, r) {
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fillStyle = '#e5a91d'; ctx.fill();
  ctx.beginPath(); ctx.arc(x, y - r * 0.08, r * 0.78, 0, Math.PI * 2); ctx.fillStyle = '#ffd75e'; ctx.fill();
  ctx.fillStyle = '#e5a91d'; ctx.fillRect(x - r * 0.12, y - r * 0.5, r * 0.24, r * 0.9);
}
const formatCoins = (n) => (Number(n) || 0).toLocaleString('en-US');

class FriendPopup {
  constructor(player) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = 760; this.canvas.height = 150;
    this.ctx = this.canvas.getContext('2d');
    this.tex = new THREE.CanvasTexture(this.canvas); this.tex.colorSpace = THREE.SRGBColorSpace;
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.24, 0.24 * 150 / 760), new THREE.MeshBasicMaterial({ map: this.tex, transparent: true, depthTest: false, depthWrite: false, toneMapped: false, fog: false }));
    this.mesh.renderOrder = 999;
    this.mesh.position.set(0, 0.085, -0.45);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.player = player;
    this.cur = null;
  }
  attach() {
    const cam = this.player?.camComp?.camera;
    if (cam && this.mesh.parent !== cam) cam.add(this.mesh);
  }
  update(friends) {
    this.attach();
    const now = performance.now();
    if (this.cur && now < this.cur.until) return;
    const n = this.player?.engine?.wardrobe?.takeNote?.() || friends?.nextPopup();
    if (!n) { if (this.cur) { this.cur = null; this.mesh.visible = false; } return; }
    this.cur = { ...n, until: now + (n.kind === 'coins' ? 5000 : 3000) };
    this.draw(n);
    this.mesh.visible = true;
  }
  draw(n) {
    const { ctx, canvas } = this, W = canvas.width, H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    const x = 6, y = 6, w = W - 12, h = H - 12;
    ctx.fillStyle = 'rgba(12,14,18,0.9)'; roundRect(ctx, x, y, w, h, 30); ctx.fill();
    ctx.strokeStyle = n.kind === 'accepted' ? GREEN : n.kind === 'invite' ? BLUE : YELLOW; ctx.lineWidth = 5; roundRect(ctx, x + 2.5, y + 2.5, w - 5, h - 5, 28); ctx.stroke();
    if (n.kind === 'coins') drawCoin(ctx, x + 62, H / 2, 32);
    else {
      ctx.beginPath(); ctx.arc(x + 62, H / 2, 30, 0, Math.PI * 2); ctx.fillStyle = n.color || '#ffffff'; ctx.fill();
      ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.stroke();
    }
    const tx = x + 118, maxW = w - 140;
    const s1 = Math.min(5.2, PixelFont.fit(n.name || 'Player', maxW, 40, 12, 700));
    PixelFont.draw(ctx, n.name || 'Player', tx, H / 2 - 22, { scale: s1, color: '#ffffff', weight: 700 });
    const line = n.kind === 'coins' ? 'Open the menu to claim 500 coins' : n.kind === 'accepted' ? 'accepted your friend request' : n.kind === 'invite' ? `invited you to build ${n.title?.trim() || 'a map'}` : 'sent you a friend request';
    const s2 = Math.min(3.6, PixelFont.fit(line, maxW, 30, 12, 600));
    PixelFont.draw(ctx, line, tx, H / 2 + 24, { scale: s2, color: n.kind === 'accepted' ? '#9fe8b8' : n.kind === 'invite' ? '#a9cdff' : '#ffe08a', weight: 600 });
    this.tex.needsUpdate = true;
  }
  dispose() { this.mesh.removeFromParent(); this.mesh.geometry.dispose(); this.mesh.material.dispose(); this.tex.dispose(); }
}

// ================================================================= the spaceship's menu
// The same menu as in maps (menu button / Y, desktop M or Tab), with Profile, Notifications and
// Friends. Run by the Map Browser, which is always on the spaceship.
class ShipHost {
  constructor(browser) {
    this.engine = browser.engine; this.scene = browser.scene;
    this.isShip = true; this.menu = null; this.mod = null;
    this.friends = getFriends(this.engine);
    this.friends.place = 'ship'; this.friends.soon();
    const mod = getMod(this.engine);          // who you are (the owner's crown and the mods' badge): asked once here
    mod.mapId = null; mod.soon(600);
  }
  update() {
    const p = (this.player ||= findComp(this.scene, 'GorillaPlayer'));
    if (!p || !p._started) return;
    this.popup ||= new FriendPopup(p);
    if (this.menuPressed()) this.toggleMenu();
    if (this.menu) this.placeMenu();
    this.popup.update(this.friends);
  }
  menuPressed() { return SpeedrunMap.prototype.menuPressed.call(this); }
  toggleMenu() { SpeedrunMap.prototype.toggleMenu.call(this); }
  closeMenu() { SpeedrunMap.prototype.closeMenu.call(this); }
  placeMenu(panel = this.menu) { SpeedrunMap.prototype.placeMenu.call(this, panel); }
  // a friend's server: load their map and join it
  joinFriend(f) {
    const w = f?.where;
    if (!w?.map) { this.menu?.say(f?.place === 'maker' ? 'They are building a map' : 'They are on the spaceship', LIGHT); return; }
    this.playMap(w.map, w.title, w.lobby);
  }
  // a map from someone's profile (a public server on it), or a given server
  playMap(id, title, code = null) {
    if (this.leaving) return;
    this.leaving = true;
    this.closeMenu();
    window.canopyJoin = { code: code || null, pos: null };
    pickMap({ id, title: title || 'Map', author: '' });
    setTimeout(() => this.engine.loadScene(SCENES.play).catch((err) => { this.leaving = false; console.error(err.message); }), 150);
  }
  dispose() { this.closeMenu(); this.popup?.dispose(); }
}

// ================================================================= the ban screen
// Shown instead of the game while you're banned: why, and how long is left.
class BanPanel extends TouchPanel {
  static props = {
    width: { type: 'number', default: 0.5 },
    height: { type: 'number', default: 0.3 },
    ...TouchPanel.panelProps,
  };

  onAttach() {
    this.owner = null;
    super.onAttach();
    const m = this.material;
    m.transparent = false; m.alphaTest = 0.5; m.depthTest = true; m.depthFunc = THREE.AlwaysDepth; m.depthWrite = true;
    this.mesh.renderOrder = 900; this.reticle.renderOrder = 901;
  }

  layout() {
    const W = this.canvas.width, H = this.canvas.height;
    this.elements = [{ id: 'home', label: 'Back to spaceship', icon: 'house', color: GREY, rect: [W / 2 - 75, H - 12 - 24, 150, 24] }];
  }

  update(dt) {
    super.update(dt);
    const s = Math.floor(performance.now() / 1000);
    if (s !== this._s) { this._s = s; this.draw(); }
  }

  drawFrame(ctx, W, H) {
    ctx.fillStyle = '#3b0f14'; roundRect(ctx, 2.5, 2.5, W - 5, H - 5, 12, 2.2); ctx.fill();
    ctx.strokeStyle = BAN_RED; ctx.lineWidth = 2.4; roundRect(ctx, 3.5, 3.5, W - 7, H - 7, 11, 2.2); ctx.stroke();
  }

  drawContent(ctx, W) {
    const mod = this.owner?.mod, b = mod?.ban;
    this.text('YOU ARE BANNED', W / 2, 30, { size: 12, weight: 700, align: 'center', color: BAN_RED });
    this.text(b?.reason ? `Reason: ${b.reason}` : 'No reason was given', W / 2, 54, { size: 5.2, weight: 600, align: 'center', maxWidth: W - 30 });
    const left = mod ? mod.left(b) : null;
    this.text(left === null ? 'Permanent ban' : fmtLeft(left), W / 2, 78, { size: 9, weight: 700, align: 'center', color: '#ffd3d6' });
    this.text("You can't play online until it ends.", W / 2, 99, { size: 4.4, weight: 500, align: 'center', color: '#e7a3a8' });
    for (const e of this.elements) this.drawButton(e);
  }

  onPress(e) { if (e.id === 'home') this.owner?.leave(); }
}

// ================================================================= the in-map menu (menu button)
// Opens on a home page with Respawn and Leave map and a big button for each page: Leaderboard (top 5,
// Report map), Players (everyone on this server: add, mute, report), Profile, Notifications, Friends
// and, for staff, Admin (which has its own buttons for reports, bans, times and tools). Every page has its
// name at the top and a back button in the top left corner.
class MapMenu extends TouchPanel {
  static props = {
    width: { type: 'number', default: 0.52 },
    height: { type: 'number', default: 0.385 },
    ...TouchPanel.panelProps,
  };

  onAttach() {
    this.owner = null;
    this.screen = 'home'; this.sub = null; this.view = null; this.page = 0; this.toast = null; this.shift = true;
    super.onAttach();
    // drawn over the world; your hands still show in front of it
    const m = this.material;
    m.transparent = false; m.alphaTest = 0.5;
    m.depthTest = true; m.depthFunc = THREE.AlwaysDepth; m.depthWrite = true;
    this.mesh.renderOrder = 900;
    this.reticle.renderOrder = 901;
    // desktop: type a ban reason on the keyboard too
    this._onKey = (e) => {
      if (this.view?.type === 'search') {
        if (e.key === 'Backspace') this.typeSearch(null);
        else if (e.key.length === 1 && /[A-Za-z0-9 _.\-]/.test(e.key)) this.typeSearch(e.key);
        else return;
        e.preventDefault(); return;
      }
      if (this.view?.type !== 'sanction') return;
      if (e.key === 'Backspace') this.view.reason = this.view.reason.slice(0, -1);
      else if (e.key.length === 1 && this.view.reason.length < 120) this.view.reason += e.key;
      else return;
      e.preventDefault(); this.layout(); this.draw();
    };
    window.addEventListener('keydown', this._onKey);
  }

  onDetach() { this.stopPhoto(); window.removeEventListener('keydown', this._onKey); clearTimeout(this._searchT); super.onDetach(); }

  get mod() { return this.owner?.mod || null; }
  get net() { return this.engine.network; }
  get typing() { return this.view?.type === 'sanction' || this.view?.type === 'search'; }
  say(text, color = GREEN) { this.toast = { text, color, until: performance.now() + 2800 }; this.layout(); this.draw(); }
  go(view) { this.view = view; this.vpage = 0; this.layout(); this.draw(); }
  openPage(screen) {
    this.screen = screen; this.sub = null; this.view = null; this.page = 0;
    this.stopPhoto();
    if (screen === 'admin') this.mod?.loadOverview();
    if (screen === 'players') this.mod?.refreshPeers();
    if (screen === 'notes') this.friends?.markRead();
    if (screen === 'profile' || screen === 'notes' || screen === 'friends') this.friends?.poll();
    this.layout(); this.draw();
  }
  // the back button: one step back, ending at the home page
  goBack() {
    const v = this.view;
    if (v) {
      if (v.type === 'photo') this.stopPhoto();
      this.view = v.cancel || v.back || null; this.vpage = 0;
      this.layout(); this.draw();
    } else if (this.sub) { this.sub = null; this.page = 0; this.layout(); this.draw(); }
    else this.openPage('home');
  }
  async run(fn, done) {
    if (this.busy) return;
    this.busy = true; this.layout(); this.draw();
    try { const r = await fn(); if (done) this.say(typeof done === 'function' ? done(r) : done); }
    catch (err) { this.say(err.message.slice(0, 60), RED); }
    finally { this.busy = false; this.layout(); this.draw(); }
  }

  update(dt) {
    super.update(dt);
    const o = this.owner, now = performance.now();
    let key = `${this.mod?.version}|${this.net.readyPeers.length}|${this.toast && this.toast.until > now}`;
    if (this.screen === 'map' && o?.clock?.running) key += '|' + Math.floor(o.clock.elapsed / 100);
    if (this.screen === 'admin' || this.view?.type === 'player') key += '|' + Math.floor(now / 1000);
    key += '|' + (this.friends?.version ?? '');
    const wr = this.engine.wardrobe;
    if (wr && this.screen === 'home' && !this.view) key += `|${wr.coins}|${wr.canClaim}|${wr.busy}|${wr.error}|${Math.floor(now / 30000)}`;
    if (this.view?.type === 'search') key += '|' + Math.floor(now / 500);
    if (this.photo) { this.photo.update(dt); if (this.view?.type !== 'photo') this.stopPhoto(); else key += '|' + this.photo.frame; }
    if (this.screen === 'notes' && !this.view && this.friends?.unread) this.friends.markRead();
    if (key !== this._key) { this._key = key; this.layout(); this.draw(); }
    if (this.screen === 'admin' && now - (this.mod?.overviewAt || 0) > 10000) this.mod?.loadOverview();
  }

  // ------------------------------------------------------------------ who's here
  players() {
    const netComp = this.owner?.netComp, prof = this.engine.profile;
    const list = [{ self: true, name: prof.name, color: prof.color, info: { id: prof.id, admin: this.mod?.admin, role: this.mod?.role } }];
    for (const p of this.net.readyPeers) {
      const peer = String(p.id), info = this.mod?.peers.get(peer) || null, prof2 = netComp?.profiles.get(p.id) || netComp?.profiles.get(peer);
      list.push({ peer, info, name: info?.name || prof2?.name || p.name || 'Player', color: info?.color || prof2?.color || '#ffffff', unverified: !!this.mod?.unverified(peer) });
    }
    return list;
  }
  sanctionOf(playerId, kind) { return this.mod?.overview?.sanctions?.find((s) => s.player_id === playerId && s.kind === kind) || null; }

  // ------------------------------------------------------------------ layout
  // (a press can close the menu, and a reply can arrive after it closed: nothing to draw then)
  draw() { if (this.engine) super.draw(); }
  layout() {
    if (!this.engine) return;
    const W = this.canvas.width, H = this.canvas.height, pad = 12, els = [];
    if (this.view || this.screen !== 'home') els.push({ id: 'back', icon: 'back', color: GREY, rect: [pad, 9, 30, 22] });
    els.push({ id: 'close', icon: 'close', color: GREY, rect: [W - pad - 26, 9, 26, 22] });
    if (this.view) this.layoutView(els, W, H, pad);
    else if (this.screen === 'home') {
      const wr = this.engine.wardrobe;
      if (wr?.canClaim) els.push({ id: 'claim', label: wr.busy === 'claim' ? 'Claiming…' : 'Claim 500', icon: 'plus', color: GREEN, rect: [W - pad - 26 - 6 - 78, 9, 78, 22], disabled: !!wr.busy });
      const bh = this.owner?.isShip ? 0 : 28;
      this.layoutCards(els, W, bh ? H - bh - 8 : H, pad, this.homePages());
      if (bh) {
        const y = H - pad - bh, half = (W - pad * 2 - 8) / 2;
        els.push({ id: 'respawn', label: 'Respawn', icon: 'refresh', color: GREY, rect: [pad, y, half, bh] });
        els.push({ id: 'leave', label: 'Leave map', icon: 'back', color: mix(RED, PALETTE.slate, 0.35), rect: [pad + half + 8, y, half, bh] });
      }
    }
    else if (this.screen === 'map') this.layoutMap(els, W, H, pad);
    else if (this.screen === 'players') this.layoutPlayers(els, W, H, pad);
    else if (this.screen === 'profile') this.layoutProfile(els, W, H, pad);
    else if (this.screen === 'notes') this.layoutNotes(els, W, H, pad);
    else if (this.screen === 'friends') this.layoutFriends(els, W, H, pad);
    else this.layoutAdmin(els, W, H, pad);
    if (this.busy) for (const e of els) if (e.id !== 'close' && !(e.id === 'back' && !this.view)) e.disabled = true;
    this.elements = els;
  }

  // the big buttons on the home page
  homePages() {
    const social = [['page:profile', 'Profile', 'person'], ['page:notes', 'Notifications', 'bell'], ['page:friends', 'Friends', 'friends']];
    if (this.owner?.isShip) return social;
    const pages = [['page:map', 'Leaderboard', 'trophy'], ['page:players', `Players ${this.net.readyPeers.length + 1}`, 'game']];
    if (this.mod?.admin) pages.push(['page:admin', 'Admin', 'gear']);
    return [...pages, ...social];
  }

  // big buttons that fill the page: 3 = one under the other, 5 = 2 then 3, 6 = 3 then 3
  layoutCards(els, W, H, pad, items) {
    const rows = items.length <= 3 ? items.map((it) => [it]) : [items.slice(0, items.length - 3), items.slice(-3)];
    const gap = 8, top = 40, h = (H - pad - top - gap * (rows.length - 1)) / rows.length;
    rows.forEach((row, r) => {
      const w = (W - pad * 2 - gap * (row.length - 1)) / row.length;
      row.forEach(([id, label, icon], i) => els.push({ id, label, icon, card: true, color: GREY, rect: [pad + i * (w + gap), top + r * (h + gap), w, h] }));
    });
  }

  layoutMap(els, W, H, pad) {
    if (this.owner?.mapId) els.push({ id: 'reportmap', label: 'Report map', icon: 'flag', color: GREY, rect: [W - pad - 80, 38, 80, 18] });
  }

  layoutPlayers(els, W, H, pad) {
    const all = this.players(), per = 6, pages = Math.max(1, Math.ceil(all.length / per));
    this._rowLeft = null;
    this.page = Math.min(this.page, pages - 1);
    const admin = !!this.mod?.admin;
    all.slice(this.page * per, this.page * per + per).forEach((p, i) => {
      if (p.self) return;
      const y = 38 + i * 28 + 3;
      let x = W - pad;
      if (admin) { x -= 46; els.push({ id: 'padmin:' + p.peer, peer: p.peer, label: 'Admin', icon: 'gear', color: mix(BLUE, PALETTE.slate, 0.3), rect: [x, y, 46, 20] }); x -= 4; }
      x -= 50; els.push({ id: 'preport:' + p.peer, peer: p.peer, label: 'Report', icon: 'flag', color: GREY, rect: [x, y, 50, 20] }); x -= 4;
      const muted = this.mod?.isMuted(p.peer);
      x -= 54; els.push({ id: 'pmute:' + p.peer, peer: p.peer, label: muted ? 'Unmute' : 'Mute', icon: 'mic', color: muted ? mix(RED, PALETTE.slate, 0.3) : GREY, rect: [x, y, 54, 20] }); x -= 4;
      // friends: add them (or accept their request) right from here
      const fid = p.info?.id, fr = this.friends;
      if (fid && fr && !fr.isBlocked(fid)) {
        const st = fr.friend(fid) ? 'friends' : fr.sent.has(fid) ? 'sent' : fr.requests.some((q) => q.id === fid) ? 'accept' : 'add';
        const look = { friends: ['Friends', 'check', mix(GREEN, PALETTE.slate, 0.55)], sent: ['Sent', 'check', GREY], accept: ['Accept', 'plus', mix(GREEN, PALETTE.slate, 0.25)], add: ['Add', 'plus', mix(BLUE, PALETTE.slate, 0.3)] }[st];
        x -= 44; els.push({ id: 'pfriend:' + p.peer, peer: p.peer, fid, label: look[0], icon: look[1], color: look[2], rect: [x, y, 44, 20], disabled: st === 'friends' || st === 'sent' });
      }
      this._rowLeft = Math.min(this._rowLeft ?? W, x);
    });
    if (pages > 1) this.pager(els, W, H, pad, pages);
  }

  pager(els, W, H, pad, pages, y = H - pad - 16) {
    els.push({ id: 'prev', icon: 'back', color: GREY, rect: [W / 2 - 50, y, 24, 16], disabled: this.page <= 0 });
    els.push({ id: 'next', icon: 'next', color: GREY, rect: [W / 2 + 26, y, 24, 16], disabled: this.page >= pages - 1 });
    this._pages = pages;
  }

  adminLists() {
    const ov = this.mod?.overview || {};
    return { reports: ov.players || [], maps: ov.maps || [], bans: [...(ov.sanctions || []).map((s) => ({ s })), ...(ov.banned_maps || []).map((m) => ({ m }))], times: this.owner?.rows || [] };
  }

  layoutAdmin(els, W, H, pad) {
    const L = this.adminLists();
    if (!this.sub) {
      this.layoutCards(els, W, H, pad, [['sub:reports', `Player reports ${L.reports.length}`, 'flag'], ['sub:maps', `Map reports ${L.maps.length}`, 'map'], ['sub:bans', `Bans ${L.bans.length}`, 'skull'], ['sub:times', 'Times', 'clock'], ['sub:tools', 'Tools', 'hammer']]);
      return;
    }
    const top = 40;
    if (this.sub === 'tools') {
      const o = this.owner, half = (W - pad * 2 - 6) / 2;
      els.push({ id: 'fly', label: 'Fly', icon: 'move', color: GREY, selected: o?.adminFly === 'fly', rect: [pad, top, half, 34] });
      els.push({ id: 'noclip', label: 'Noclip fly', icon: 'move', color: GREY, selected: o?.adminFly === 'noclip', rect: [pad + half + 6, top, half, 34] });
      els.push({ id: 'closeserver', label: 'Close this server', icon: 'stop', color: mix(RED, PALETTE.slate, 0.25), rect: [pad, top + 42, half, 34], disabled: !this.net.lobby });
      els.push({ id: 'refresh', label: 'Refresh', icon: 'refresh', color: GREY, rect: [pad + half + 6, top + 42, half, 34] });
      if (o?.mapId) {
        const locked = !this.mod?.canTouch(o.authorId);
        els.push({ id: 'banthismap', label: o.banned ? 'Unban this map' : 'Ban this map', icon: 'flag', color: mix(RED, PALETTE.slate, 0.25), rect: [pad, top + 84, half, 34], disabled: locked });
        els.push({ id: 'delthismap', label: 'Delete this map', icon: 'trash', color: RED, rect: [pad + half + 6, top + 84, half, 34], disabled: locked });
      }
      return;
    }
    const list = L[this.sub], per = this.sub === 'times' ? 7 : 6, rh = this.sub === 'times' ? 23 : 27;
    const pages = Math.max(1, Math.ceil(list.length / per));
    this.page = Math.min(this.page, pages - 1);
    list.slice(this.page * per, this.page * per + per).forEach((item, i) => {
      const n = this.page * per + i, y = top + i * rh;
      if (this.sub === 'reports') els.push({ id: 'rep:' + n, n, rect: [pad - 4, y, W - pad * 2 + 8, rh - 2], invisible: true });
      else if (this.sub === 'maps') els.push({ id: 'mapr:' + n, n, rect: [pad - 4, y, W - pad * 2 + 8, rh - 2], invisible: true });
      else if (this.sub === 'bans') els.push({ id: 'lift:' + n, n, label: item.s ? (item.s.kind === 'ban' ? 'Unban' : 'Unmute') : 'Unban', color: GREY, rect: [W - pad - 50, y + 3.5, 50, 18], disabled: !this.mod?.canTouch(item.s ? item.s.player_id : item.m?.author_id) });
      else if (this.sub === 'times') els.push({ id: 'deltime:' + n, n, label: 'Delete', icon: 'trash', color: mix(RED, PALETTE.slate, 0.3), rect: [W - pad - 52, y + 2, 52, 17], disabled: !this.mod?.canTouch(item.player_id) });
    });
    if (pages > 1) this.pager(els, W, H, pad, pages);
  }

  layoutView(els, W, H, pad) {
    if (['friend', 'search', 'blocked'].includes(this.view.type)) { this.layoutSocialView(els, W, H, pad); return; }
    if (this.view.type === 'photo') { this.layoutPhoto(els, W, H, pad); return; }
    const v = this.view, half = (W - pad * 2 - 8) / 2, third = (W - pad * 2 - 12) / 3, full = W - pad * 2, by = H - pad - 28;
    if (v.type === 'report' || v.type === 'mapreport') {
      (v.type === 'report' ? REPORT_REASONS : MAP_REASONS).forEach((r, i) => {
        els.push({ id: 'reason:' + i, reason: r, label: r, color: mix(RED, PALETTE.slate, 0.45), rect: [pad + (i % 2) * (half + 8), 58 + Math.floor(i / 2) * 54, half, 46] });
      });
    } else if (v.type === 'player') {
      const t = v.target, here = !!(t.peer && this.net.peers.get(t.peer)), known = !!t.id;
      const ban = this.sanctionOf(t.id, 'ban'), mute = this.sanctionOf(t.id, 'mute'), locked = !this.mod?.canTouch(t.id);
      const row = (y, items) => items.forEach((it, i) => els.push({ ...it, rect: [pad + i * (third + 6), y, third, 34] }));
      row(54, [
        { id: 'kick', label: 'Kick', icon: 'back', color: mix(RED, PALETTE.slate, 0.35), disabled: !known || locked },
        { id: 'tpme', label: 'TP to me', icon: 'pin', color: GREY, disabled: !known || !this.net.lobby || locked },
        { id: 'tpthem', label: 'TP to them', icon: 'person', color: GREY, disabled: !here && !t.online },
      ]);
      row(96, [
        mute ? { id: 'unmute', label: 'Unmute', icon: 'mic', color: GREY, sanction: mute, disabled: locked } : { id: 'mute', label: 'Mute…', icon: 'mic', color: mix(ORANGE, PALETTE.slate, 0.3), disabled: !known || locked },
        ban ? { id: 'unban', label: 'Unban', icon: 'check', color: GREY, sanction: ban, disabled: locked } : { id: 'ban', label: 'Ban…', icon: 'skull', color: RED, disabled: !known || locked },
        { id: 'deltimes', label: 'Delete times', icon: 'trash', color: GREY, disabled: !known || locked || !this.owner?.rows?.some((r) => r.player_id === t.id) },
      ]);
      row(138, [{ id: 'delpic', label: 'Remove picture', icon: 'trash', color: GREY, disabled: !known || locked }]);
    } else if (v.type === 'sanction') {
      const lw = (W - pad * 2 - 5 * 4) / 6;
      LENGTHS.forEach(([label, min], i) => els.push({ id: 'len:' + i, min, label, color: GREY, selected: v.minutes === min && v.picked, rect: [pad + i * (lw + 4), 46, lw, 19] }));
      const top = 94, kh = 17, kgap = 3, kw = (W - pad * 2 - kgap * 9) / 10;
      KEYS.forEach((keys, r) => {
        const off = (10 - keys.length) * (kw + kgap) / 2 - (r === 3 ? (kw + kgap) * 0.75 : 0);
        [...keys].forEach((ch, c) => {
          const label = /[A-Z]/.test(ch) && !this.shift ? ch.toLowerCase() : ch;
          els.push({ id: 'key:' + label, key: label, label, color: GREY, rect: [pad + off + c * (kw + kgap), top + r * (kh + kgap), kw, kh] });
        });
        if (r === 3) els.push({ id: 'del', label: '←', color: GREY, rect: [pad + off + keys.length * (kw + kgap), top + r * (kh + kgap), kw * 1.5 + kgap, kh] });
      });
      const y = top + 4 * (kh + kgap);
      els.push({ id: 'shift', label: this.shift ? 'ABC' : 'abc', color: GREY, rect: [pad, y, kw * 2 + kgap, kh] });
      els.push({ id: 'key: ', key: ' ', label: 'space', color: GREY, rect: [pad + (kw + kgap) * 2, y, kw * 8 + kgap * 7, kh] });
      els.push({ id: 'dosanction', label: v.kind === 'ban' ? 'Ban' : 'Mute', icon: v.kind === 'ban' ? 'skull' : 'mic', color: RED, rect: [pad, by, full, 28], disabled: !v.picked });
    } else if (v.type === 'repdetail' || v.type === 'mapdetail') {
      const g = v.group, list = g.reports || [], per = 5, pages = Math.max(1, Math.ceil(list.length / per));
      this.vpage = Math.min(this.vpage || 0, pages - 1);
      if (v.type === 'repdetail') list.slice(this.vpage * per, this.vpage * per + per).forEach((r, i) => {
        if (r.online) els.push({ id: 'joinrep:' + (this.vpage * per + i), r, label: 'Join', icon: 'person', color: mix(GREEN, PALETTE.slate, 0.3), rect: [W - pad - 40, 55 + i * 20 + 1.5, 40, 15] });
      });
      if (pages > 1) {
        els.push({ id: 'vprev', icon: 'back', color: GREY, rect: [W - pad - 52, 36, 24, 15], disabled: this.vpage <= 0 });
        els.push({ id: 'vnext', icon: 'next', color: GREY, rect: [W - pad - 24, 36, 24, 15], disabled: this.vpage >= pages - 1 });
      }
      const row = (y, items) => items.forEach((it, i) => els.push({ ...it, rect: [pad + i * (third + 6), y, third, 28] }));
      const locked = !this.mod?.canTouch(v.type === 'repdetail' ? g.id : g.author_id);
      if (v.type === 'repdetail') {
        const ban = this.sanctionOf(g.id, 'ban'), mute = this.sanctionOf(g.id, 'mute');
        row(by - 34, [
          { id: 'jointhem', label: 'Join them', icon: 'person', color: mix(GREEN, PALETTE.slate, 0.3), disabled: !g.online },
          mute ? { id: 'unmute', label: 'Unmute', icon: 'mic', color: GREY, sanction: mute, disabled: locked } : { id: 'mute', label: 'Mute…', icon: 'mic', color: mix(ORANGE, PALETTE.slate, 0.3), disabled: locked },
          ban ? { id: 'unban', label: 'Unban', icon: 'check', color: GREY, sanction: ban, disabled: locked } : { id: 'ban', label: 'Ban…', icon: 'skull', color: RED, disabled: locked },
        ]);
      } else {
        row(by - 34, [
          { id: 'gomap', label: 'Go to map', icon: 'play', color: mix(GREEN, PALETTE.slate, 0.3), disabled: g.id === this.owner?.mapId },
          { id: g.banned ? 'unbanmap' : 'banmap', label: g.banned ? 'Unban map' : 'Ban map', icon: 'flag', color: mix(RED, PALETTE.slate, 0.25), disabled: locked },
          { id: 'delmap', label: 'Delete map', icon: 'trash', color: RED, disabled: locked },
        ]);
      }
      els.push({ id: 'dismiss', label: 'Dismiss reports', icon: 'check', color: GREY, rect: [pad, by, full, 28], disabled: locked });
    } else if (v.type === 'confirm') {
      els.push({ id: 'cancel', label: 'Cancel', color: GREY, rect: [pad, by, half, 28] });
      els.push({ id: 'yes', label: v.yes || 'Yes', icon: v.icon, color: RED, rect: [pad + half + 8, by, half, 28] });
    }
  }

  // ------------------------------------------------------------------ drawing
  drawContent(ctx, W, H) {
    const pad = 12;
    const title = this.pageTitle();
    if (title) this.text(title, this.elements.some((e) => e.id === 'back') ? pad + 38 : pad + 2, 20.5, { size: 8, weight: 700, maxWidth: W - pad * 2 - 38 - 34 });
    if (this.view) this.drawView(ctx, W, H, pad);
    else if (this.screen === 'home') this.drawCoins(ctx, W, pad);
    else if (this.screen === 'map') this.drawMap(ctx, W, H, pad);
    else if (this.screen === 'players') this.drawPlayers(ctx, W, H, pad);
    else if (this.screen === 'profile') this.drawProfile(ctx, W, H, pad);
    else if (this.screen === 'notes') this.drawNotes(ctx, W, H, pad);
    else if (this.screen === 'friends') this.drawFriends(ctx, W, H, pad);
    else if (this.screen === 'admin') this.drawAdmin(ctx, W, H, pad);
    for (const e of this.elements) if (e.card) this.drawCard(e); else if (!e.invisible) this.drawButton(e, { disabled: e.disabled, selected: e.selected });
    // how many notifications you haven't seen, on the Notifications button
    const unread = this.friends?.unread || 0, nt = this.elements.find((e) => e.id === 'page:notes');
    if (unread && nt) {
      const [x, y, w] = nt.rect, label = unread > 9 ? '9+' : String(unread), bx = x + w - 13, by = y + 13;
      this.dot(ctx, bx, by, RED, 8);
      this.text(label, bx, by + 0.4, { size: 5.6, weight: 700, align: 'center' });
    }
    if (this._pages > 1 && this.elements.some((e) => e.id === 'prev')) this.text(`${this.page + 1} / ${this._pages}`, W / 2, H - pad - 8, { size: 4.4, weight: 600, align: 'center', color: LIGHT });
    const t = this.toast;
    if (t && t.until > performance.now()) {
      const w = Math.min(W - 40, PixelFont.measure(t.text, 5 / PixelFont.CAP, 600) + 24), x = (W - w) / 2, y = H / 2 - 12;
      ctx.fillStyle = 'rgba(7,8,10,0.94)'; roundRect(ctx, x, y, w, 24, 8); ctx.fill();
      ctx.strokeStyle = t.color; ctx.lineWidth = 1.6; roundRect(ctx, x, y, w, 24, 8); ctx.stroke();
      this.text(t.text, W / 2, y + 12, { size: 5, weight: 600, align: 'center', maxWidth: w - 16 });
    }
  }

  // the name at the top of the page you're on
  // your coins at the top of the home page, left of Claim (or how long until you can)
  drawCoins(ctx, W, pad) {
    const wr = this.engine.wardrobe;
    if (!wr || wr.coins === null || wr.coins === undefined) return;
    const claim = this.elements.find((e) => e.id === 'claim'), right = claim ? claim.rect[0] - 6 : W - pad - 26 - 6;
    const str = formatCoins(wr.coins), tw = this.text(str, -999, -999, { size: 6, weight: 700 }), w = tw + 21;
    ctx.fillStyle = 'rgba(0,0,0,0.35)'; roundRect(ctx, right - w, 10, w, 20, 10); ctx.fill();
    drawCoin(ctx, right - w + 10, 20, 5.4);
    this.text(str, right - tw - 6, 20.5, { size: 6, weight: 700, color: '#ffd75e' });
    if (!claim && wr.claimWait) {
      const min = Math.max(1, Math.ceil(wr.claimWait / 60)), h = Math.floor(min / 60), m = min % 60;
      this.text(`+500 in ${h ? (m ? `${h}h ${m}m` : `${h}h`) : `${m}m`}`, right - w - 6, 20.5, { size: 4.2, weight: 500, align: 'right', color: LIGHT });
    }
    else if (wr.error && !wr.busy) this.text(wr.error, right - w - 6, 20.5, { size: 4.2, weight: 500, align: 'right', color: '#ff8a8f' });
  }

  pageTitle() {
    const v = this.view;
    if (v) {
      switch (v.type) {
        case 'report': return `Report ${v.name}`;
        case 'mapreport': return `Report ${this.owner?.title || 'this map'}`;
        case 'player': return v.target.name;
        case 'sanction': return `${v.kind === 'ban' ? 'Ban' : 'Mute'} ${v.target.name}`;
        case 'repdetail': return `${v.group.name}  ·  ${v.group.count} ${v.group.count === 1 ? 'report' : 'reports'}`;
        case 'mapdetail': return v.group.title;
        case 'friend': return 'Friend';
        case 'search': return 'Find players';
        case 'blocked': return 'Blocked players';
        case 'photo': return v.stage === 'review' ? 'Keep it?' : 'Profile picture';
        default: return '';
      }
    }
    if (this.sub) return { reports: 'Player reports', maps: 'Map reports', bans: 'Bans', times: 'Times', tools: 'Tools' }[this.sub];
    return { home: 'Menu', map: 'Leaderboard', players: `Players ${this.net.readyPeers.length + 1}`, profile: 'Profile', notes: 'Notifications', friends: 'Friends', admin: 'Admin' }[this.screen];
  }

  // a big button: the icon over the name, or beside it when the button is wide
  drawCard(e) {
    const [x, y, w, h] = e.rect, { ctx } = this;
    const hot = !e.disabled && this.hover === e.id, flash = this.flash?.id === e.id && this.flash.until > performance.now();
    this.box(x, y, w, h, { fill: hot && !flash ? tone(e.color, 0.1) : e.color, pressed: flash, edge: hot ? PALETTE.white : PALETTE.ink, radius: 9 });
    const cy = y + h / 2 + (flash ? 1.5 : 0), a = e.disabled ? 0.4 : 1, color = e.disabled ? LIGHT : PALETTE.white;
    if (w > h * 2.5) {
      drawIcon(ctx, e.icon, x + 38, cy, 30, color, a);
      this.text(e.label, x + 68, cy, { size: 10, weight: 700, color, maxWidth: w - 100 });
    } else {
      drawIcon(ctx, e.icon, x + w / 2, cy - 11, 32, color, a);
      this.text(e.label, x + w / 2, cy + 20, { size: 7, weight: 700, color, align: 'center', maxWidth: w - 10 });
    }
  }

  rowBg(ctx, W, pad, y, h, i, fill) {
    ctx.fillStyle = fill || (i % 2 ? 'rgba(255,255,255,0.035)' : 'rgba(0,0,0,0)');
    roundRect(ctx, pad - 4, y, W - pad * 2 + 8, h, 4); ctx.fill();
  }
  dot(ctx, x, y, color, r = 2.4) { ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fillStyle = color || '#ffffff'; ctx.fill(); }
  face(ctx, x, y, r, color, id, v) { drawFace(this, x, y, r, color, id, v); }

  drawMap(ctx, W, H, pad) {
    const o = this.owner;
    const L = this.net.lobby;
    this.text(L ? `Server ${L.code}  ·  ${L.count}/${L.max} players` : o?.author ? `by ${o.author}` : '', pad, 47, { size: 4.8, weight: 500, color: LIGHT, maxWidth: W - 110 });
    const rows = o?.rows || [], me = this.engine.profile.id, top = 66, rh = 24;
    this.caption('Top 5', pad, top);
    if (!rows.length) this.text(o?.boardStatus || 'No runs yet. Touch the green orb to start the clock.', W / 2, top + 40, { size: 4.6, weight: 600, align: 'center', color: LIGHT, maxWidth: W - 30 });
    const medal = ['#f0c04a', '#c9d1dc', '#d39062'];
    rows.slice(0, 5).forEach((r, i) => {
      const y = top + 6 + i * rh, cy = y + rh / 2 - 0.5;
      this.rowBg(ctx, W, pad, y, rh - 1.5, i, r.player_id === me ? 'rgba(240,192,74,0.13)' : null);
      this.text(String(r.rank), pad + 10, cy, { size: 5, weight: 700, align: 'right', color: medal[r.rank - 1] || LIGHT });
      this.dot(ctx, pad + 19, cy, r.color);
      this.text(r.name || 'Player', pad + 26, cy, { size: 5, weight: 600, maxWidth: W - 110 });
      this.text(formatTime(r.time_ms), W - pad, cy, { size: 5, weight: 600, align: 'right' });
    });
    const c = o?.clock, mine = rows.find((r) => r.player_id === me), y = H - pad - 7;
    const left = o?.adminFly ? 'Flying (runs are off)' : c?.running ? `This run  ${formatTime(c.elapsed)}` : 'Not running';
    this.text(left, pad, y, { size: 4.6, weight: 600, color: c?.running ? PALETTE.white : LIGHT });
    const best = mine ? `Your best  ${formatTime(mine.time_ms)}  ·  #${mine.rank}` : c?.best ? `Your best  ${formatTime(c.best)}` : '';
    if (best) this.text(best, W - pad, y, { size: 4.6, weight: 600, align: 'right' });
  }

  drawPlayers(ctx, W, H, pad) {
    const all = this.players(), per = 6;
    if (all.length === 1) this.text(this.net.lobby ? 'Nobody else is on this server yet.' : 'Not on a server.', W / 2, 120, { size: 4.8, weight: 600, align: 'center', color: LIGHT });
    all.slice(this.page * per, this.page * per + per).forEach((p, i) => {
      const y = 38 + i * 28, cy = y + 13;
      this.rowBg(ctx, W, pad, y, 26, i, p.self ? 'rgba(240,192,74,0.10)' : null);
      this.dot(ctx, pad + 4, cy, p.color, 3);
      let x = pad + 12;
      const end = p.self ? W - pad : (this._rowLeft ?? W - pad) - 4;
      x += this.text(p.name, x, cy, { size: 5.2, weight: 700, maxWidth: Math.max(30, Math.min(p.self ? 140 : 96, end - x - 4)) }) + 5;
      const tag = (label, color) => { if (x + PixelFont.measure(label, 3.8 / PixelFont.CAP, 700) > end) return; x += this.text(label, x, cy, { size: 3.8, weight: 700, color }) + 5; };
      if (p.self) tag('YOU', LIGHT);
      if (p.info?.admin) tag(p.info.role === 'owner' ? 'OWNER' : p.info.role === 'mod' ? 'MOD' : 'STAFF', YELLOW);
      if (p.info?.muted) tag('MUTED', ORANGE);
      if (p.info?.banned) tag('BANNED', BAN_RED);
      if (p.unverified) tag('UNVERIFIED', BAN_RED);
      else if (!p.self && !p.info && this.mod) tag('…', LIGHT);
    });
  }

  drawAdmin(ctx, W, H, pad) {
    const mod = this.mod, L = this.adminLists(), top = 40, now = performance.now();
    if (!this.sub) return;   // just the buttons
    if (!mod?.overview && this.sub !== 'tools' && this.sub !== 'times') { this.text(mod?.overviewError || 'Loading…', W / 2, 120, { size: 5, weight: 600, align: 'center', color: LIGHT }); return; }
    if (this.sub === 'tools') {
      this.text('Fly: WASD, Space up, C down (VR: left stick, right stick up/down).', W / 2, top + 136, { size: 3.9, weight: 500, align: 'center', color: LIGHT, maxWidth: W - 24 });
      this.text('Runs are off while you fly. Noclip goes through walls.', W / 2, top + 148, { size: 3.9, weight: 500, align: 'center', color: LIGHT, maxWidth: W - 24 });
      return;
    }
    const list = L[this.sub], per = this.sub === 'times' ? 7 : 6, rh = this.sub === 'times' ? 23 : 27;
    if (!list.length) { this.text({ reports: 'No player reports.', maps: 'No map reports.', bans: 'Nobody is banned or muted.', times: 'No times on this map.' }[this.sub], W / 2, 120, { size: 5, weight: 600, align: 'center', color: LIGHT }); return; }
    list.slice(this.page * per, this.page * per + per).forEach((it, i) => {
      const y = top + i * rh, n = this.page * per + i;
      if (this.sub === 'reports') {
        this.rowBg(ctx, W, pad, y, rh - 2, i, this.hover === 'rep:' + n ? 'rgba(255,255,255,0.08)' : 'rgba(255,255,255,0.035)');
        this.dot(ctx, pad + 4, y + 8.5, it.color, 2.6);
        const w = this.text(it.name, pad + 11, y + 8.5, { size: 5.2, weight: 700, maxWidth: 120 });
        this.text(`${it.count} ${it.count === 1 ? 'report' : 'reports'}`, pad + 16 + w, y + 8.5, { size: 4.2, weight: 700, color: it.count > 1 ? ORANGE : LIGHT });
        const reasons = [...new Set(it.reports.map((r) => r.reason))].join(', ');
        this.text(reasons, pad + 11, y + 18.5, { size: 3.8, weight: 500, color: LIGHT, maxWidth: W - pad * 2 - 100 });
        this.text(it.online ? 'Online' : 'Offline', W - pad, y + 8.5, { size: 4, weight: 700, align: 'right', color: it.online ? GREEN : LIGHT });
        this.text(ago(it.last), W - pad, y + 18.5, { size: 3.8, weight: 500, align: 'right', color: LIGHT });
        if (it.ban || it.mute) this.text(it.ban ? 'BANNED' : 'MUTED', W - pad - 40, y + 8.5, { size: 3.8, weight: 700, align: 'right', color: it.ban ? BAN_RED : ORANGE });
      } else if (this.sub === 'maps') {
        this.rowBg(ctx, W, pad, y, rh - 2, i, this.hover === 'mapr:' + n ? 'rgba(255,255,255,0.08)' : 'rgba(255,255,255,0.035)');
        const w = this.text(it.title, pad + 2, y + 8.5, { size: 5.2, weight: 700, maxWidth: 130 });
        this.text(`${it.count} ${it.count === 1 ? 'report' : 'reports'}`, pad + 8 + w, y + 8.5, { size: 4.2, weight: 700, color: it.count > 1 ? ORANGE : LIGHT });
        this.text(`by ${it.author}  ·  ${[...new Set(it.reports.map((r) => r.reason))].join(', ')}`, pad + 2, y + 18.5, { size: 3.8, weight: 500, color: LIGHT, maxWidth: W - pad * 2 - 60 });
        if (it.banned) this.text('BANNED', W - pad, y + 8.5, { size: 4, weight: 700, align: 'right', color: BAN_RED });
        this.text(ago(it.last), W - pad, y + 18.5, { size: 3.8, weight: 500, align: 'right', color: LIGHT });
      } else if (this.sub === 'bans') {
        this.rowBg(ctx, W, pad, y, rh - 2, i, 'rgba(217,67,75,0.22)');
        if (it.s) {
          const s = it.s, left = s.left === null ? null : Math.max(0, s.left - (now - mod.overviewAt) / 1000);
          const w = this.text(s.name, pad + 2, y + 8.5, { size: 5.2, weight: 700, maxWidth: 110, color: '#ffd3d6' });
          this.text(s.kind === 'ban' ? 'BANNED' : 'MUTED', pad + 8 + w, y + 8.5, { size: 4, weight: 700, color: BAN_RED });
          this.text(s.reason ? s.reason : 'No reason', pad + 2, y + 18.5, { size: 3.8, weight: 500, color: '#e7a3a8', maxWidth: W - pad * 2 - 120 });
          this.text(fmtLeft(left), W - pad - 56, y + 12.5, { size: 4.6, weight: 700, align: 'right', color: BAN_RED });
        } else {
          this.text(it.m.title, pad + 2, y + 8.5, { size: 5.2, weight: 700, maxWidth: 160, color: '#ffd3d6' });
          this.text('MAP BANNED', pad + 2, y + 18.5, { size: 3.8, weight: 700, color: BAN_RED });
        }
      } else if (this.sub === 'times') {
        this.rowBg(ctx, W, pad, y, rh - 1.5, i);
        const cy = y + rh / 2 - 1;
        this.text(String(it.rank), pad + 10, cy, { size: 4.8, weight: 700, align: 'right', color: LIGHT });
        this.dot(ctx, pad + 19, cy, it.color);
        this.text(it.name || 'Player', pad + 26, cy, { size: 4.8, weight: 600, maxWidth: W - 170 });
        this.text(formatTime(it.time_ms), W - pad - 60, cy, { size: 4.8, weight: 600, align: 'right' });
      }
    });
  }

  drawView(ctx, W, H, pad) {
    if (['friend', 'search', 'blocked'].includes(this.view.type)) { this.drawSocialView(ctx, W, H, pad); return; }
    if (this.view.type === 'photo') { this.drawPhoto(ctx, W, H, pad); return; }
    const v = this.view;
    if (v.type === 'report' || v.type === 'mapreport') {
      this.text('Why? Pick one. An admin will check it.', pad, 46, { size: 4.8, weight: 500, color: LIGHT });
    } else if (v.type === 'player') {
      const t = v.target, info = t.peer ? this.mod?.peers.get(t.peer) : null;
      const ban = this.sanctionOf(t.id, 'ban'), mute = this.sanctionOf(t.id, 'mute'), now = performance.now();
      const left = (s) => fmtLeft(s.left === null ? null : Math.max(0, s.left - (now - this.mod.overviewAt) / 1000));
      const status = !t.id ? 'Not verified yet: wait a few seconds' : ban ? `Banned  ·  ${left(ban)}` : mute ? `Muted  ·  ${left(mute)}` : info?.muted ? 'Muted' : t.peer ? 'On this server' : where(t.online);
      this.text(status, pad, 44, { size: 4.8, weight: 600, color: ban ? BAN_RED : mute || info?.muted ? ORANGE : LIGHT });
      if (t.id && !this.mod?.canTouch(t.id)) this.text('Staff: only the owner can use these on them', pad, 184, { size: 4.4, weight: 600, color: YELLOW });
    } else if (v.type === 'sanction') {
      ctx.fillStyle = 'rgba(0,0,0,0.35)'; roundRect(ctx, pad, 70, W - pad * 2, 19, 5); ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.14)'; ctx.lineWidth = 1; roundRect(ctx, pad, 70, W - pad * 2, 19, 5); ctx.stroke();
      const blink = Math.floor(performance.now() / 500) % 2 ? '' : '|';
      this.text(v.reason ? v.reason + blink : 'Type a reason (optional)', pad + 6, 79.5, { size: 4.8, weight: 600, color: v.reason ? PALETTE.white : LIGHT, maxWidth: W - pad * 2 - 12 });
      this.text(v.picked ? 'How long' : 'Pick how long', pad, 39.5, { size: 4.4, weight: 600, color: v.picked ? LIGHT : ORANGE });
    } else if (v.type === 'repdetail') {
      const g = v.group;
      this.text(where(g.online), pad, 44, { size: 4.2, weight: 600, color: g.online ? GREEN : LIGHT, maxWidth: W - 80 });
      this.reportRows(ctx, W, pad, g.reports, true);
    } else if (v.type === 'mapdetail') {
      const g = v.group;
      this.text(`by ${g.author}${g.banned ? '  ·  BANNED' : ''}`, pad, 44, { size: 4.2, weight: 600, color: g.banned ? BAN_RED : LIGHT });
      this.reportRows(ctx, W, pad, g.reports, false);
    } else if (v.type === 'confirm') {
      this.text(v.title, W / 2, 96, { size: 8, weight: 700, align: 'center', maxWidth: W - 30 });
      // a sentence on each line
      (v.text || '').split(/(?<=\.) /).forEach((line, i) => this.text(line, W / 2, 116 + i * 12, { size: 4.8, weight: 500, align: 'center', color: LIGHT, maxWidth: W - 30 }));
    }
  }

  reportRows(ctx, W, pad, list, people) {
    const per = 5;
    list.slice((this.vpage || 0) * per, (this.vpage || 0) * per + per).forEach((r, i) => {
      const y = 55 + i * 20, cy = y + 9;
      this.rowBg(ctx, W, pad, y, 18, i, 'rgba(255,255,255,0.035)');
      const w = this.text(r.name, pad + 2, cy, { size: 4.6, weight: 700, maxWidth: 90, color: r.reporter === null && people ? BAN_RED : PALETTE.white });
      const w2 = this.text(r.reason, pad + 8 + w, cy, { size: 4.4, weight: 600, color: ORANGE });
      if (r.detail) this.text(r.detail, pad + 13 + w + w2, cy, { size: 3.7, weight: 500, color: LIGHT, maxWidth: W - pad * 2 - (people ? 96 : 40) - w - w2 });
      this.text(ago(r.at), W - pad - (people ? 46 : 0), cy, { size: 3.9, weight: 500, align: 'right', color: LIGHT });
    });
  }

  // ------------------------------------------------------------------ profile, notifications, friends
  get friends() { return this.owner?.friends || null; }

  // the on-screen keyboard (ban reasons, player search)
  keyboard(els, top, kh, prefix, del) {
    const W = this.canvas.width, pad = 12, kgap = 3, kw = (W - pad * 2 - kgap * 9) / 10;
    KEYS.forEach((keys, r) => {
      const off = (10 - keys.length) * (kw + kgap) / 2 - (r === 3 ? (kw + kgap) * 0.75 : 0);
      [...keys].forEach((ch, c) => {
        const label = /[A-Z]/.test(ch) && !this.shift ? ch.toLowerCase() : ch;
        els.push({ id: prefix + label, key: label, label, color: GREY, rect: [pad + off + c * (kw + kgap), top + r * (kh + kgap), kw, kh] });
      });
      if (r === 3) els.push({ id: del, label: '←', color: GREY, rect: [pad + off + keys.length * (kw + kgap), top + r * (kh + kgap), kw * 1.5 + kgap, kh] });
    });
    const y = top + 4 * (kh + kgap);
    els.push({ id: 'shift', label: this.shift ? 'ABC' : 'abc', color: GREY, rect: [pad, y, kw * 2 + kgap, kh] });
    els.push({ id: prefix + ' ', key: ' ', label: 'space', color: GREY, rect: [pad + (kw + kgap) * 2, y, kw * 8 + kgap * 7, kh] });
  }

  typeSearch(ch) {
    const v = this.view;
    if (v?.type !== 'search') return;
    if (ch === null) v.q = v.q.slice(0, -1);
    else if (v.q.length < 16) v.q += ch;
    this.vpage = 0;
    clearTimeout(this._searchT);
    this._searchT = setTimeout(() => { if (this.view === v) this.friends?.find(v.q); }, 350);
    this.layout(); this.draw();
  }

  joinFriend(id) {
    const f = this.friends?.friend(id);
    if (!f) { this.say('They are not your friend anymore', RED); return; }
    if (!this.friends.canJoin(f)) { this.say(!f.online ? 'They are offline' : !f.joinable ? 'They turned off joining' : f.place === 'maker' ? 'They are building a map' : 'They are on the spaceship', LIGHT); return; }
    this.owner?.joinFriend(f);
  }

  setting(args) {
    const f = this.friends, was = { ...f.me };
    if ('p_appear_offline' in args) f.me.appear_offline = args.p_appear_offline;
    if ('p_joinable' in args) f.me.joinable = args.p_joinable;
    f.changed();
    this.run(() => f.setting(args).catch((err) => { f.me = was; f.changed(); throw err; }), 'Saved');
  }

  layoutProfile(els, W, H, pad) {
    const f = this.friends, me = f?.me || {};
    const toggle = (id, on, y) => els.push({ id, label: on ? 'On' : 'Off', color: on ? mix(GREEN, PALETTE.slate, 0.25) : GREY, selected: on, rect: [W - 12 - 58, y + 4, 58, 19], disabled: !f?.loaded });
    toggle('set:offline', !!me.appear_offline, 82);
    toggle('set:joinable', me.joinable !== false, 112);
    els.push({ id: 'photo', label: 'Change picture', icon: 'camera', color: mix(BLUE, PALETTE.slate, 0.3), rect: [W - pad - 88, 39, 88, 19] });
    this.layoutMaps(els, W, pad, 151, this.engine.profile.id);
  }

  // a player's maps: 3 at a time, Play on each
  layoutMaps(els, W, pad, y0, who) {
    const list = this.friends?.mapsOf(who).list || [], per = 3, pages = Math.max(1, Math.ceil(list.length / per));
    this.mp ||= {};
    const pg = (this.mp[who] = Math.min(this.mp[who] || 0, pages - 1));
    list.slice(pg * per, pg * per + per).forEach((m, i) => {
      els.push({ id: 'pmap:' + m.id, map: m, label: m.id === this.owner?.mapId ? 'Here' : 'Play', icon: 'play', color: mix(GREEN, PALETTE.slate, 0.25), rect: [W - pad - 50, y0 + 8 + i * 22 + 2, 50, 16], disabled: m.id === this.owner?.mapId });
    });
    if (pages > 1) {
      els.push({ id: 'mprev', who, icon: 'back', color: GREY, rect: [W - pad - 52, y0 - 8, 24, 14], disabled: pg <= 0 });
      els.push({ id: 'mnext', who, icon: 'next', color: GREY, rect: [W - pad - 24, y0 - 8, 24, 14], disabled: pg >= pages - 1 });
    }
  }

  drawMaps(ctx, W, pad, y0, who, mine) {
    const m = this.friends?.mapsOf(who), list = m?.list || [], per = 3, pg = this.mp?.[who] || 0;
    this.caption(mine ? `Your maps  ${list.length}` : `Maps  ${list.length}`, pad, y0);
    if (!list.length) {
      const msg = m?.list === null ? (m.error ? `Can't load maps: ${m.error}` : 'Loading maps…') : mine ? 'You haven\'t published a map yet.' : 'No published maps yet.';
      this.text(msg, pad + 2, y0 + 17, { size: 4.4, weight: 600, color: LIGHT, maxWidth: W - pad * 2 });
      return;
    }
    list.slice(pg * per, pg * per + per).forEach((mp, i) => {
      const y = y0 + 8 + i * 22;
      this.rowBg(ctx, W, pad, y, 20, i, 'rgba(255,255,255,0.035)');
      const tw = this.text(mp.title, pad + 2, y + 10, { size: 5, weight: 700, maxWidth: W - pad * 2 - 150 });
      const runners = Number(mp.runners) || 0;
      this.text(`${runners} ${runners === 1 ? 'player' : 'players'}${mp.best_ms ? '  ·  best ' + formatTime(mp.best_ms) : ''}`, pad + 8 + tw, y + 10, { size: 3.9, weight: 600, color: LIGHT, maxWidth: W - pad * 2 - 64 - tw });
    });
  }

  drawProfile(ctx, W, H, pad) {
    const f = this.friends, prof = this.engine.profile, me = f?.me || {};
    this.face(ctx, pad + 18, 58, 17, prof.color, prof.id, me.pic);
    ctx.lineWidth = 1.6; ctx.strokeStyle = 'rgba(255,255,255,0.8)'; ctx.beginPath(); ctx.arc(pad + 18, 58, 17, 0, Math.PI * 2); ctx.stroke();
    this.text(prof.name || 'Player', pad + 44, 51, { size: 8, weight: 700, maxWidth: W - pad * 2 - 44 - 96 });
    const [st, sc] = !f?.loaded ? [f?.error ? `Can't reach the server: ${f.error}` : 'Connecting…', LIGHT] : me.appear_offline ? ['Showing as offline', LIGHT] : ['Online', GREEN];
    this.dot(ctx, pad + 47, 67, sc, 2.6);
    this.text(st, pad + 53, 67, { size: 4.6, weight: 600, color: sc, maxWidth: W - pad - 70 });
    const row = (y, label, hint) => {
      this.rowBg(ctx, W, pad, y, 27, 1, 'rgba(255,255,255,0.045)');
      this.text(label, pad + 2, y + 8.5, { size: 5.2, weight: 700 });
      this.text(hint, pad + 2, y + 18.5, { size: 3.8, weight: 500, color: LIGHT, maxWidth: W - pad * 2 - 70 });
    };
    row(82, 'Show me as offline', 'Your friends see you as offline');
    row(112, 'Joinable by friends', 'Your friends can join your server');
    const n = f?.friends.length || 0;
    this.text(`${n} ${n === 1 ? 'friend' : 'friends'}`, W - pad, 67, { size: 4.4, weight: 600, align: 'right', color: LIGHT });
    this.drawMaps(ctx, W, pad, 151, prof.id, true);
  }

  layoutNotes(els, W, H, pad) {
    const items = this.friends?.items || [], per = 5, rh = 33, pages = Math.max(1, Math.ceil(items.length / per));
    this.page = Math.min(this.page, pages - 1);
    items.slice(this.page * per, this.page * per + per).forEach((it, i) => {
      const y = 38 + i * rh + 5;
      if (it.type === 'invite') {
        els.push({ id: 'cacc:' + it.map, map: it.map, label: 'Accept', icon: 'check', color: mix(GREEN, PALETTE.slate, 0.25), rect: [W - pad - 104, y, 54, 21] });
        els.push({ id: 'cdec:' + it.map, map: it.map, label: 'Decline', color: GREY, rect: [W - pad - 46, y, 46, 21] });
        return;
      }
      if (it.type !== 'request') return;
      els.push({ id: 'acc:' + it.id, pid: it.id, name: it.name, label: 'Accept', icon: 'check', color: mix(GREEN, PALETTE.slate, 0.25), rect: [W - pad - 104, y, 54, 21] });
      els.push({ id: 'dec:' + it.id, pid: it.id, name: it.name, label: 'Decline', color: GREY, rect: [W - pad - 46, y, 46, 21] });
    });
    if (pages > 1) this.pager(els, W, H, pad, pages);
  }

  drawNotes(ctx, W, H, pad) {
    const f = this.friends, items = f?.items || [], per = 5, rh = 33;
    if (!items.length) { this.text(f?.loaded ? 'No notifications yet.' : 'Loading…', W / 2, 110, { size: 5, weight: 600, align: 'center', color: LIGHT }); return; }
    items.slice(this.page * per, this.page * per + per).forEach((it, i) => {
      const y = 38 + i * rh, inv = it.type === 'invite', req = it.type === 'request' || inv;
      this.rowBg(ctx, W, pad, y, rh - 2, i, inv ? 'rgba(65,140,240,0.12)' : req ? 'rgba(240,192,74,0.10)' : 'rgba(255,255,255,0.035)');
      this.face(ctx, pad + 8, y + 15.5, 8, it.color, it.id, f.friend(it.id)?.pic);
      this.text(it.name, pad + 22, y + 10.5, { size: 5.4, weight: 700, maxWidth: req ? W - pad * 2 - 138 : W - pad * 2 - 68 });
      this.text(inv ? `invited you to build ${it.title?.trim() || 'a map'}` : req ? 'sent you a friend request' : 'accepted your friend request', pad + 22, y + 21.5, { size: 4.1, weight: 600, color: inv ? '#a9cdff' : req ? YELLOW : GREEN, maxWidth: req ? W - pad * 2 - 138 : W - pad * 2 - 68 });
      if (!req) this.text(ago(it.at), W - pad, y + 15.5, { size: 3.9, weight: 500, align: 'right', color: LIGHT });
    });
  }

  layoutFriends(els, W, H, pad) {
    const f = this.friends, list = f?.friends || [], per = 5, rh = 28, pages = Math.max(1, Math.ceil(list.length / per));
    const nb = f?.blocked.length || 0;
    els.push({ id: 'opensearch', rect: [pad, 38, W - pad * 2 - (nb ? 70 : 0), 20], invisible: true });
    if (nb) els.push({ id: 'blocked', label: `Blocked ${nb}`, color: GREY, rect: [W - pad - 64, 38, 64, 20] });
    this.page = Math.min(this.page, pages - 1);
    list.slice(this.page * per, this.page * per + per).forEach((fr, i) => {
      const y = 65 + i * rh;
      els.push({ id: 'fr:' + fr.id, fid: fr.id, name: fr.name, rect: [pad - 4, y, W - pad * 2 - 50, rh - 2], invisible: true });
      els.push({ id: 'join:' + fr.id, fid: fr.id, label: 'Join', icon: 'play', color: mix(GREEN, PALETTE.slate, 0.25), rect: [W - pad - 48, y + 4, 48, 18], disabled: !f.canJoin(fr) });
    });
    if (pages > 1) this.pager(els, W, H, pad, pages);
  }

  searchField(ctx, x, w, q, active) {
    const y = 38, h = 20, hot = !active && this.hover === 'opensearch';
    ctx.fillStyle = hot ? 'rgba(0,0,0,0.5)' : 'rgba(0,0,0,0.35)'; roundRect(ctx, x, y, w, h, 6); ctx.fill();
    ctx.strokeStyle = active || hot ? 'rgba(255,255,255,0.4)' : 'rgba(255,255,255,0.14)'; ctx.lineWidth = 1; roundRect(ctx, x, y, w, h, 6); ctx.stroke();
    drawIcon(ctx, 'search', x + 10, y + h / 2, 8, LIGHT);
    const blink = active && Math.floor(performance.now() / 500) % 2 ? '|' : '';
    this.text(q ? q + blink : active ? 'Type a name' + blink : 'Search players to add as friends', x + 19, y + h / 2, { size: 4.6, weight: 600, color: q ? PALETTE.white : LIGHT, maxWidth: w - 26 });
  }

  drawFriends(ctx, W, H, pad) {
    const f = this.friends, list = f?.friends || [], per = 5, rh = 28, nb = f?.blocked.length || 0;
    this.searchField(ctx, pad, W - pad * 2 - (nb ? 70 : 0), '', false);
    if (!list.length) {
      this.text(f?.loaded ? 'No friends yet.' : 'Loading…', W / 2, 110, { size: 5.4, weight: 700, align: 'center', color: LIGHT });
      if (f?.loaded) this.text('Search for players above to add them.', W / 2, 124, { size: 4.4, weight: 500, align: 'center', color: LIGHT });
      return;
    }
    list.slice(this.page * per, this.page * per + per).forEach((fr, i) => {
      const y = 65 + i * rh, [st, sc] = friendStatus(fr);
      this.rowBg(ctx, W, pad, y, rh - 2, i, this.hover === 'fr:' + fr.id ? 'rgba(255,255,255,0.08)' : 'rgba(255,255,255,0.035)');
      this.face(ctx, pad + 7, y + 13, 7, fr.color, fr.id, fr.pic);
      if (fr.online) this.dot(ctx, pad + 12, y + 18, GREEN, 2);
      this.text(fr.name, pad + 20, y + 8.5, { size: 5.2, weight: 700, maxWidth: W - pad * 2 - 86 });
      this.text(fr.online && !fr.joinable ? `${st}  ·  can't be joined` : st, pad + 20, y + 18.5, { size: 3.9, weight: 600, color: sc, maxWidth: W - pad * 2 - 86 });
    });
  }

  layoutSocialView(els, W, H, pad) {
    const v = this.view, f = this.friends, third = (W - pad * 2 - 12) / 3;
    if (v.type === 'friend') {
      const fr = f?.friend(v.id);
      [
        { id: 'fjoin', label: 'Join', icon: 'play', color: mix(GREEN, PALETTE.slate, 0.25), disabled: !f?.canJoin(fr) },
        { id: 'funfriend', label: 'Unfriend', icon: 'minus', color: mix(ORANGE, PALETTE.slate, 0.3), disabled: !fr },
        { id: 'fblock', label: 'Block', icon: 'skull', color: RED },
      ].forEach((it, i) => els.push({ ...it, rect: [pad + i * (third + 6), 84, third, 32] }));
      this.layoutMaps(els, W, pad, 134, v.id);
    } else if (v.type === 'search') {
      const s = f?.search, res = s && s.q === v.q ? s.results : [], per = 3, pages = Math.max(1, Math.ceil(res.length / per));
      this.vpage = Math.min(this.vpage || 0, pages - 1);
      res.slice(this.vpage * per, this.vpage * per + per).forEach((it, i) => {
        const y = 62 + i * 21 + 2, rel = it.rel;
        const b = rel === 'friend' ? { label: 'Friends', disabled: true } : rel === 'sent' || f.sent.has(it.id) ? { label: 'Sent', disabled: true } : rel === 'incoming' ? { label: 'Accept', icon: 'check' } : { label: 'Add', icon: 'plus' };
        els.push({ id: 'add:' + it.id, item: it, color: mix(GREEN, PALETTE.slate, 0.25), rect: [W - pad - 56, y, 56, 16], ...b });
      });
      if (pages > 1) {
        els.push({ id: 'vprev', icon: 'back', color: GREY, rect: [W - pad - 52, 38, 24, 20], disabled: this.vpage <= 0 });
        els.push({ id: 'vnext', icon: 'next', color: GREY, rect: [W - pad - 24, 38, 24, 20], disabled: this.vpage >= pages - 1 });
      }
      this.keyboard(els, 128, 17, 'skey:', 'sdel');
    } else if (v.type === 'blocked') {
      const list = f?.blocked || [], per = 7, pages = Math.max(1, Math.ceil(list.length / per));
      this.vpage = Math.min(this.vpage || 0, pages - 1);
      list.slice(this.vpage * per, this.vpage * per + per).forEach((b, i) => {
        els.push({ id: 'unblock:' + b.id, pid: b.id, name: b.name, label: 'Unblock', color: GREY, rect: [W - pad - 56, 38 + i * 24 + 2.5, 56, 17] });
      });
      if (pages > 1) {
        els.push({ id: 'vprev', icon: 'back', color: GREY, rect: [W / 2 - 50, H - pad - 16, 24, 16], disabled: this.vpage <= 0 });
        els.push({ id: 'vnext', icon: 'next', color: GREY, rect: [W / 2 + 26, H - pad - 16, 24, 16], disabled: this.vpage >= pages - 1 });
      }
    }
  }

  drawSocialView(ctx, W, H, pad) {
    const v = this.view, f = this.friends;
    if (v.type === 'friend') {
      const fr = f?.friend(v.id), [st, sc] = fr ? friendStatus(fr) : ['Not your friend anymore', LIGHT];
      this.face(ctx, pad + 18, 58, 17, fr?.color || v.color, v.id, fr?.pic);
      ctx.lineWidth = 1.6; ctx.strokeStyle = 'rgba(255,255,255,0.8)'; ctx.beginPath(); ctx.arc(pad + 18, 58, 17, 0, Math.PI * 2); ctx.stroke();
      this.text(fr?.name || v.name, pad + 44, 51, { size: 8, weight: 700, maxWidth: W - pad - 60 });
      this.dot(ctx, pad + 47, 67, sc, 2.6);
      this.text(fr?.online && !fr.joinable ? `${st}  ·  can't be joined` : st, pad + 53, 67, { size: 4.6, weight: 600, color: sc, maxWidth: W - pad - 70 });
      if (fr?.since) this.text(`Friends since ${new Date(fr.since).toLocaleDateString()}`, W - pad, 67, { size: 4, weight: 500, align: 'right', color: LIGHT });
      this.drawMaps(ctx, W, pad, 134, v.id, false);
    } else if (v.type === 'search') {
      const s = f?.search, mine = s && s.q === v.q, res = mine ? s.results : [];
      this.searchField(ctx, pad, W - pad * 2 - (res.length > 3 ? 58 : 0), v.q, true);
      if (!res.length) {
        const msg = !v.q.trim() ? 'Type a name to find players' : !mine || s.busy ? 'Searching…' : s.error ? `Search failed: ${s.error}` : 'Nobody found with that name';
        this.text(msg, W / 2, 92, { size: 5, weight: 600, align: 'center', color: LIGHT, maxWidth: W - 30 });
      }
      res.slice(this.vpage * 3, this.vpage * 3 + 3).forEach((it, i) => {
        const y = 62 + i * 21;
        this.rowBg(ctx, W, pad, y, 19.5, i, 'rgba(255,255,255,0.035)');
        this.face(ctx, pad + 7, y + 10, 6, it.color, it.id, it.pic);
        this.text(it.name, pad + 19, y + 10, { size: 5.2, weight: 700, maxWidth: W - pad * 2 - 80 });
      });
    } else if (v.type === 'blocked') {
      const list = f?.blocked || [];
      if (!list.length) this.text('Nobody is blocked.', W / 2, 110, { size: 5, weight: 600, align: 'center', color: LIGHT });
      list.slice(this.vpage * 7, this.vpage * 7 + 7).forEach((b, i) => {
        const y = 38 + i * 24;
        this.rowBg(ctx, W, pad, y, 22, i, 'rgba(217,67,75,0.18)');
        this.dot(ctx, pad + 5, y + 11, b.color, 3);
        this.text(b.name, pad + 14, y + 11, { size: 5, weight: 700, maxWidth: W - pad * 2 - 80, color: '#ffd3d6' });
      });
    }
  }

  // into the map maker with a crew map
  openCrew(id) {
    const o = this.owner, engine = this.engine;
    if (o?.leaving) return;
    if (o) o.leaving = true;
    window.canopyMakerOpen = { mode: 'crew', id };
    setTimeout(() => { o?.closeMenu?.(); engine.loadScene(SCENES.create, { title: 'Map maker' }).catch((err) => { if (o) o.leaving = false; console.error(err.message); }); }, 400);
  }

  // ------------------------------------------------------------------ profile picture: the photo camera
  get photoBox() { return [14, 42, 180, 180]; }
  layoutPhoto(els, W, H, pad) {
    const v = this.view, x = 206, w = W - pad - x;
    if (v.stage === 'review') {
      els.push({ id: 'puse', label: v.busy ? 'Saving…' : 'Use this photo', icon: v.busy ? null : 'check', color: mix(GREEN, PALETTE.slate, 0.25), rect: [x, 152, w, 36], disabled: v.busy });
      els.push({ id: 'pretake', label: 'Retake', icon: 'refresh', color: GREY, rect: [x, 196, w, 28], disabled: v.busy });
    } else {
      els.push({ id: 'pshoot', label: 'Take photo', icon: 'camera', color: mix(BLUE, PALETTE.slate, 0.25), rect: [x, 188, w, 36], disabled: !this.photo?.frame });
    }
  }
  drawPhoto(ctx, W, H, pad) {
    const v = this.view, [bx, by, bw, bh] = this.photoBox, x = 206, w = W - pad - x;
    ctx.fillStyle = '#0b0c0f'; roundRect(ctx, bx - 2, by - 2, bw + 4, bh + 4, 6); ctx.fill();
    const pic = v.stage === 'review' ? v.canvas : this.photo?.frame ? this.photo.live : null;
    if (pic) { ctx.save(); roundRect(ctx, bx, by, bw, bh, 4); ctx.clip(); ctx.drawImage(pic, bx, by, bw, bh); ctx.restore(); }
    else this.text('Starting the camera…', bx + bw / 2, by + bh / 2, { size: 4.6, weight: 600, align: 'center', color: LIGHT });
    const vr = !!this.owner?.player?.vr;
    const lines = v.stage === 'review'
      ? ['Your friends see it on', 'your profile and in', 'their friends list.', '', '420 x 420']
      : vr ? ['The camera floats in', 'front of you, facing you.', 'Squeeze a grip on it to', 'move it, and pull the', 'trigger to take the photo.']
        : ['The camera floats in', 'front of you, facing you.', 'Turn and move to frame', 'your shot, then take it.'];
    lines.forEach((t, i) => this.text(t, x, 48 + i * 11, { size: 4.2, weight: 500, color: LIGHT, maxWidth: w }));
    if (v.error) this.text(v.error, x, 140, { size: 4, weight: 600, color: '#ff8a8f', maxWidth: w });
  }
  startPhoto() {
    const p = this.owner?.player;
    if (!p) return;
    this.photo?.dispose();
    this.photo = new PhotoCam(this.engine, this.scene, p);
    this.photo.onShutter = () => { if (this.view?.type === 'photo' && this.view.stage !== 'review') this.shutter(); };
    this.go({ type: 'photo', stage: 'aim' });
  }
  stopPhoto() { this.photo?.dispose(); this.photo = null; }
  shutter() {
    const c = this.photo?.take();
    if (!c) return;
    try { beep(1200, 0.05, 0.08, 'sine'); } catch { /* no sound */ }
    this.view = { type: 'photo', stage: 'review', canvas: c };
    this.layout(); this.draw();
  }
  async usePhoto() {
    const v = this.view, f = this.friends;
    if (!v?.canvas || v.busy) return;
    const jpeg = photoJpeg(v.canvas);
    if (!jpeg) { v.error = "Couldn't make the picture small enough"; this.layout(); this.draw(); return; }
    v.busy = true; v.error = null; this.layout(); this.draw();
    try {
      const ver = await f.rpc('set_avatar', { p_jpeg: jpeg });
      f.me = { ...f.me, pic: ver };
      getAvatars(this.engine).show(this.engine.profile.id, jpeg, ver);
      this.stopPhoto();
      this.view = null;
      this.say('Profile picture saved');
      return;
    } catch (err) {
      v.error = `Couldn't save it: ${err.message}`.slice(0, 80);
    }
    v.busy = false; this.layout(); this.draw();
  }

  // the friend pages' presses (true = handled)
  pressSocial(e) {
    const id = e.id, v = this.view, f = this.friends;
    if (!f) return false;
    if (id === 'photo') { this.startPhoto(); return true; }
    else if (id === 'pshoot') { this.shutter(); return true; }
    else if (id === 'pretake') { this.view = { type: 'photo', stage: 'aim' }; }
    else if (id === 'puse') { this.usePhoto(); return true; }
    else if (id === 'set:offline') this.setting({ p_appear_offline: !f.me.appear_offline });
    else if (id === 'set:joinable') this.setting({ p_joinable: f.me.joinable === false });
    else if (id.startsWith('cacc:')) { this.run(() => f.respondCrew(e.map, true).then(() => this.openCrew(e.map)), 'Joining the crew…'); return true; }
    else if (id.startsWith('cdec:')) this.run(() => f.respondCrew(e.map, false), 'Invite declined');
    else if (id.startsWith('acc:') || id.startsWith('dec:')) {
      const yes = id.startsWith('acc:');
      this.run(() => f.respond(e.pid, yes), yes ? `You and ${e.name} are friends now` : 'Request declined');
    } else if (id === 'opensearch') { this.go({ type: 'search', q: f.search.q || '' }); if (f.search.q) f.find(f.search.q); return true; }
    else if (id === 'blocked') { this.go({ type: 'blocked' }); return true; }
    else if (id.startsWith('fr:')) { this.go({ type: 'friend', id: e.fid, name: e.name, color: f.friend(e.fid)?.color }); return true; }
    else if (id.startsWith('join:')) { this.joinFriend(e.fid); return true; }
    else if (id === 'fjoin') { this.joinFriend(v.id); return true; }
    else if (id === 'funfriend') {
      this.go({ type: 'confirm', title: `Unfriend ${v.name}?`, text: 'You can send them a friend request again later.', yes: 'Unfriend', icon: 'minus', cancel: v,
        act: () => this.run(() => f.unfriend(v.id), `Unfriended ${v.name}`) });
      return true;
    } else if (id === 'fblock') {
      this.go({ type: 'confirm', title: `Block ${v.name}?`, text: 'They stop being your friend, can\'t find or add you, and you won\'t hear them.', yes: 'Block', icon: 'skull', cancel: v,
        act: () => this.run(() => f.block(v.id, true), `Blocked ${v.name}`) });
      return true;
    } else if (id.startsWith('add:')) {
      const it = e.item;
      this.run(() => f.request(it.id).then((r) => { it.rel = r === 'friends' ? 'friend' : 'sent'; return r; }), (r) => (r === 'friends' ? `You and ${it.name} are friends now` : `Friend request sent to ${it.name}`));
    } else if (id.startsWith('skey:')) { this.typeSearch(e.key); return true; }
    else if (id === 'sdel') { this.typeSearch(null); return true; }
    else if (id.startsWith('unblock:')) this.run(() => f.block(e.pid, false), `Unblocked ${e.name}`);
    else if (id.startsWith('pmap:')) { this.owner?.playMap(e.map.id, e.map.title); return true; }
    else if (id === 'mprev' || id === 'mnext') { this.mp ||= {}; this.mp[e.who] = Math.max(0, (this.mp[e.who] || 0) + (id === 'mnext' ? 1 : -1)); }
    else return false;
    this.layout();
    return true;
  }

  // ------------------------------------------------------------------ presses
  onPress(e) {
    const o = this.owner, mod = this.mod, id = e.id, v = this.view;
    if (id === 'close') { o?.closeMenu(); return; }
    if (id === 'back' || id === 'cancel') { this.goBack(); return; }
    if (id === 'claim') { this.engine.wardrobe?.claim(); return; }
    if (id.startsWith('page:')) { this.openPage(id.slice(5)); return; }
    if (this.pressSocial(e)) return;
    if (id.startsWith('sub:')) { this.sub = id.slice(4); this.page = 0; if (this.sub !== 'tools') mod?.loadOverview(); }
    else if (id === 'prev') this.page = Math.max(0, this.page - 1);
    else if (id === 'next') this.page = Math.min((this._pages || 1) - 1, this.page + 1);
    else if (id === 'vprev') this.vpage = Math.max(0, (this.vpage || 0) - 1);
    else if (id === 'vnext') this.vpage = (this.vpage || 0) + 1;
    // home page: Respawn, Leave. Leaderboard: Report map
    else if (id === 'respawn') { o?.clock?.respawn(); o?.closeMenu(); return; }
    else if (id === 'leave') { o?.leave(); return; }
    else if (id === 'reportmap') this.go({ type: 'mapreport' });
    // players page
    else if (id.startsWith('pfriend:')) {
      const fr = this.friends, accept = fr.requests.some((q) => q.id === e.fid);
      this.run(() => (accept ? fr.respond(e.fid, true) : fr.request(e.fid)), (r) => (accept || r === 'friends' ? "You're friends now" : 'Friend request sent'));
      return;
    }
    else if (id.startsWith('pmute:')) { const on = mod?.toggleMute(e.peer); this.say(on ? 'Muted for you' : 'Unmuted', on ? ORANGE : GREEN); }
    else if (id.startsWith('preport:')) { const p = this.players().find((x) => x.peer === e.peer); this.go({ type: 'report', peer: e.peer, name: p?.name || 'Player' }); return; }
    else if (id.startsWith('padmin:')) { const p = this.players().find((x) => x.peer === e.peer); this.openPlayer({ peer: e.peer, id: p?.info?.id || null, name: p?.name || 'Player' }); return; }
    else if (id.startsWith('reason:')) {
      if (v.type === 'report') this.run(() => mod.rpc('report_player', { p_peer: v.peer, p_reason: e.reason }).then(() => { this.view = null; }), 'Report sent. Thanks!');
      else this.run(() => mod.rpc('report_map', { p_map: o.mapId, p_reason: e.reason }).then(() => { this.view = null; }), 'Map reported. Thanks!');
    }
    // admin: lists
    else if (id.startsWith('rep:')) { const g = this.adminLists().reports[e.n]; if (g) this.go({ type: 'repdetail', group: g }); return; }
    else if (id.startsWith('mapr:')) { const g = this.adminLists().maps[e.n]; if (g) this.go({ type: 'mapdetail', group: g }); return; }
    else if (id.startsWith('lift:')) {
      const it = this.adminLists().bans[e.n];
      if (it?.s) this.run(() => mod.adminCall('admin_lift', { p_sanction: it.s.id }), `${it.s.kind === 'ban' ? 'Unbanned' : 'Unmuted'} ${it.s.name}`);
      else if (it?.m) this.run(() => mod.adminCall('admin_set_map_banned', { p_map: it.m.id, p_banned: false }), 'Map unbanned');
    } else if (id.startsWith('deltime:')) {
      const r = this.adminLists().times[e.n];
      if (r) this.go({ type: 'confirm', title: `Delete ${r.name}'s times?`, text: 'Takes them off this map\'s leaderboard.', yes: 'Delete', icon: 'trash',
        act: () => this.run(() => mod.adminCall('admin_delete_times', { p_map: o.mapId, p_player: r.player_id }).then(() => o.refreshBoard()), 'Times deleted') });
      return;
    }
    // admin: tools
    else if (id === 'fly' || id === 'noclip') { o.setFly(o.adminFly === id ? null : id); }
    else if (id === 'refresh') { mod.loadOverview(); mod.poll(); o.refreshBoard(); }
    else if (id === 'closeserver') {
      const code = this.net.lobby?.code;
      this.go({ type: 'confirm', title: `Close server ${code}?`, text: 'Everyone on it goes back to the spaceship.', yes: 'Close it', icon: 'stop',
        act: () => this.run(() => mod.adminCall('admin_command', { p_kind: 'close', p_lobby: code }), 'Server closed') });
      return;
    } else if (id === 'banthismap') {
      const ban = !o.banned;
      this.run(() => mod.adminCall('admin_set_map_banned', { p_map: o.mapId, p_banned: ban }).then(() => { o.banned = ban; }), ban ? 'Map banned: players were sent back' : 'Map unbanned');
    } else if (id === 'delthismap') { this.confirmDelete(o.mapId, o.title); return; }
    // admin: one player
    else if (id === 'kick') this.run(() => mod.adminCall('admin_command', { p_kind: 'kick', p_target: v.target.id }), `Kicked ${v.target.name}`);
    else if (id === 'tpme') this.run(() => o.summon(v.target.id), `Bringing ${v.target.name} to you`);
    else if (id === 'tpthem') { o.goTo(v.target); return; }
    else if (id === 'jointhem') { o.goTo({ id: v.group.id, name: v.group.name, online: v.group.online }); return; }
    else if (id.startsWith('joinrep:')) { o.goTo({ id: e.r.reporter, name: e.r.name, online: e.r.online }); return; }
    else if (id === 'mute' || id === 'ban') {
      const t = v.type === 'player' ? v.target : { id: v.group.id, name: v.group.name };
      this.go({ type: 'sanction', kind: id, target: t, minutes: null, picked: false, reason: '', back: v });
      return;
    } else if (id === 'unmute' || id === 'unban') this.run(() => mod.adminCall('admin_lift', { p_sanction: e.sanction.id }), id === 'unban' ? 'Unbanned' : 'Unmuted');
    else if (id === 'delpic') {
      const t = v.target;
      this.go({ type: 'confirm', title: `Remove ${t.name}'s picture?`, text: 'Their profile picture is deleted. They can take a new one.', yes: 'Remove', icon: 'trash', back: v,
        act: () => this.run(() => mod.adminCall('admin_clear_avatar', { p_target: t.id }), 'Picture removed') });
      return;
    }
    else if (id === 'deltimes') {
      const t = v.target;
      this.go({ type: 'confirm', title: `Delete ${t.name}'s times?`, text: 'Takes them off this map\'s leaderboard.', yes: 'Delete', icon: 'trash', back: v,
        act: () => this.run(() => mod.adminCall('admin_delete_times', { p_map: o.mapId, p_player: t.id }).then(() => o.refreshBoard()), 'Times deleted') });
      return;
    }
    // ban / mute: length, reason, go
    else if (id.startsWith('len:')) { v.minutes = e.min; v.picked = true; }
    else if (id.startsWith('key:')) { if (v.reason.length < 120) v.reason += e.key; }
    else if (id === 'del') v.reason = v.reason.slice(0, -1);
    else if (id === 'shift') this.shift = !this.shift;
    else if (id === 'dosanction') {
      const t = v.target, kind = v.kind, back = v.back?.type === 'player' ? v.back : null;
      this.run(() => mod.adminCall('admin_sanction', { p_target: t.id, p_kind: kind, p_minutes: v.minutes, p_reason: v.reason }).then(() => { this.view = back; }),
        `${kind === 'ban' ? 'Banned' : 'Muted'} ${t.name}${v.minutes ? ' for ' + LENGTHS.find((l) => l[1] === v.minutes)[0] : ' for good'}`);
    }
    // reported player / map
    else if (id === 'dismiss') {
      const g = v.group;
      this.run(() => (v.type === 'repdetail' ? mod.adminCall('admin_close_reports', { p_target: g.id }) : mod.adminCall('admin_close_map_reports', { p_map: g.id })).then(() => { this.view = null; }), 'Reports dismissed');
    } else if (id === 'gomap') { o.travel(v.group.id, v.group.title, null, null); return; }
    else if (id === 'banmap' || id === 'unbanmap') {
      const ban = id === 'banmap', g = v.group;
      this.run(() => mod.adminCall('admin_set_map_banned', { p_map: g.id, p_banned: ban }).then(() => { g.banned = ban; if (g.id === o.mapId) o.banned = ban; }), ban ? 'Map banned: players were sent back' : 'Map unbanned');
    } else if (id === 'delmap') { this.confirmDelete(v.group.id, v.group.title); return; }
    else if (id === 'yes') { const act = v.act; this.view = v.back || null; act(); }
    this.layout();
  }

  openPlayer(target) {
    this.mod?.loadOverview();
    this.go({ type: 'player', target });
  }

  confirmDelete(mapId, title) {
    const o = this.owner, mod = this.mod;
    this.go({ type: 'confirm', title: `Delete "${title}" for good?`, text: 'Its times go too, and anyone playing it is sent back. This can\'t be undone.', yes: 'Delete map', icon: 'trash',
      act: () => this.run(() => mod.adminCall('admin_delete_map', { p_map: mapId }).then(() => { if (mapId === o.mapId) setTimeout(() => o.sendHome('Map deleted'), 1200); }), 'Map deleted') });
  }
}

// ================================================================= Speedrun Map (play a published map)
export class SpeedrunMap extends Component {
  static category = 'Speedrun';
  static allowMultiple = false;
  static props = {
    joinServers: { type: 'bool', default: true, tooltip: 'Join this map\'s public servers (lobbies of up to 10 players)' },
  };

  start() { this.inited = false; }

  init() {
    this.inited = true;
    this.player = findComp(this.scene, 'GorillaPlayer');
    if (this.player) this.player.mapRules = this;   // no stretching while a run is timed
    const pick = pickedMap();
    this.mapId = pick?.id || null;
    this.title = pick?.title || 'Loading...';
    this.author = pick?.author || '';
    if (this.engine.loading && pick?.title) this.engine.loadingScreen.title = pick.title;
    this.world = new MapWorld(this.scene, false);
    this.hud = this.player ? new Hud(this.player) : null;
    this.t = 0;
    if (!this.mapId) { this.leave(); return; }
    if (this.player) this.player.flyMode = true;       // hold still until the map is built
    this.mod = getMod(this.engine);
    this.mod.mapId = this.mapId;
    this.mod.relaxed = false;
    this.mod.onAction = (a) => this.adminAction(a);
    this.friends = getFriends(this.engine);
    this.friends.place = 'map'; this.friends.soon();
    if (this.player) this.popup = new FriendPopup(this.player);
    this.joinAt = window.canopyJoin || null;
    window.canopyJoin = null;
    if (this.joinServers) {
      const net = this.engine.network;
      net.connect('');
      // banned players don't join servers
      this.mod.poll().finally(() => { if (!this.leaving && !this.mod.ban) this.joinServer(); });
    }
    this.load();
  }

  async load() {
    try {
      const prof = await ensureProfileOnline(this.engine).catch(() => this.engine.profile);
      const rows = await this.engine.cloud.rpc('get_map', { p_id: this.mapId, p_player: prof.id, p_secret: prof.secret });
      const m = rows?.[0];
      if (!m) throw new Error('This map no longer exists');
      if (!this.world) return;   // left meanwhile
      this.title = m.title; this.author = m.author; this.authorId = m.author_id || null; this.banned = !!m.banned;
      this.world.load(m.scene);
      this.mod.platSpeed = Math.min(MOVE_MAX, this.world.maxSpeed);
      if (this.world.markers.spawn) this.world.markers.spawn.entity.active = false;
      this.ready = true;
      rememberPlayed(this.mapId);
      if (prof?.secret) this.engine.cloud.rpc('map_played', { p_player: prof.id, p_secret: prof.secret, p_map: this.mapId }).catch((err) => console.warn(err.message));
      this.clock = new RunClock(this.world, this.player, (ms, pb, trace) => this.finished(ms, pb, trace));
      if (this.player) { this.player.flyMode = false; this.clock.respawn(); }
      const at = this.joinAt?.pos;
      if (this.player && Array.isArray(at) && at.length === 3 && at.every(Number.isFinite)) this.player.teleport(new THREE.Vector3(...at));
      this.makeBoard();
      this.refreshBoard();
    } catch (err) {
      console.error(err.message);
      this.error = err.message;
      this.hud?.set({ text: "Couldn't load this map", color: RED });
      setTimeout(() => this.leave(), 3000);
    }
  }

  makeBoard() {
    const placed = findComp(this.scene, 'Leaderboard');
    const spot = this.world.markers.board?.entity.object;
    if (spot) {   // the map's maker put it somewhere
      spot.updateWorldMatrix(true, false);
      const pos = new THREE.Vector3(), q = new THREE.Quaternion();
      spot.matrixWorld.decompose(pos, q, new THREE.Vector3());
      this.board = placed || spawnPanel(this.scene, LeaderboardPanel, 'Leaderboard', {}, pos);
      this.board.entity.object.position.copy(pos);
      this.board.entity.object.quaternion.copy(q);
      this.board.owner = this;
      this.board.draw();
      return;
    }
    const sp = this.world.markers.spawn?.entity.object;
    if (placed && !placed.followSpawn) { this.board = placed; placed.owner = this; placed.draw(); return; }
    if (!sp) return;
    // in front of the spawn, a little to the side, facing it
    const yaw = new THREE.Euler().setFromQuaternion(sp.quaternion, 'YXZ').y;
    const fwd = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw)), right = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
    const pos = sp.position.clone().addScaledVector(fwd, -0.4).addScaledVector(right, -1.6).add(new THREE.Vector3(0, 1.1, 0));
    const lookAt = sp.position.clone().addScaledVector(fwd, 1.5);
    if (placed) {   // the scene's board, moved next to this map's spawn
      const o = placed.entity.object;
      o.position.copy(pos);
      const to = lookAt.clone().sub(pos); to.y = 0;
      o.rotation.set(0, Math.atan2(to.x, to.z), 0);
      this.board = placed;
    } else this.board = spawnPanel(this.scene, LeaderboardPanel, 'Leaderboard', {}, pos, lookAt);
    this.board.owner = this;
    this.board.draw();
  }

  async refreshBoard() {
    this._boardT = 0;
    try {
      this.rows = await this.engine.cloud.rpc('get_leaderboard', { p_map: this.mapId, p_limit: 50 }) || [];
      this.boardStatus = '';
    } catch (err) { this.boardStatus = `Leaderboard unavailable: ${err.message}`; }
    if (this.board) { this.board.rows = this.rows || []; this.board.status = this.boardStatus; this.board.layout(); this.board.draw(); }
    this.menu?.draw();
  }

  // ------------------------------------------------------------------ the menu (menu button / Y, desktop M or Tab)
  menuPressed() {
    const p = this.player;
    if (!p) return false;
    if (!p.vr) { const k = this.engine.input; return (!this.menu?.typing && k.getKeyDown('KeyM')) || k.getKeyDown('Tab'); }
    const gp = p.gripFor?.(0)?.userData.source?.gamepad;
    // the ≡ button (when the browser passes it to the game) or Y
    const down = !!gp && (!!gp.buttons[5]?.pressed || gp.buttons.slice(7).some((b) => b?.pressed));
    const pressed = down && !this._menuWas;
    this._menuWas = down;
    return pressed;
  }

  toggleMenu() {
    if (this.menu) { this.closeMenu(); return; }
    if (this.banPanel) return;
    const p = this.player, s = p.vr ? p.playerScale : 1;
    const e = this.scene.createEntity('Map Menu');
    const menu = e.addComponent(MapMenu, {});
    menu.owner = this;
    menu.handLock = [true, true];     // a hand already in front of you doesn't press anything
    menu._poked = [true, true];
    this.menu = menu;
    const look = new THREE.Vector3(0, 0, -1).applyQuaternion(p.headQuat); look.y = 0;
    if (look.lengthSq() < 1e-6) look.set(0, 0, -1);
    look.normalize();
    const world = p.headPosition().addScaledVector(look, 0.46 * s).addScaledVector(UP, -0.12 * s);
    const rig = p.object;
    this.menuLocal = world.sub(rig.position).applyQuaternion(rig.quaternion.clone().invert()).divideScalar(s);
    this.menuYaw = Math.atan2(-look.x, -look.z) - new THREE.Euler().setFromQuaternion(rig.quaternion, 'YXZ').y;
    this.placeMenu();
    // your hands show in front of it
    for (const ent of this.scene.entities()) for (const c of ent.components) if (c.typeName === 'GorillaAvatar' && !c.remoteSource) ent.object.traverse((o) => { if (o.isMesh) o.renderOrder = 1000; });
    menu.layout(); menu.draw();
  }

  closeMenu() {
    const e = this.menu?.entity;
    this.menu = null;
    if (e?.scene) this.scene.destroy(e);
    if (this.player) this.player.uiFirstPerson = false;
  }

  // carried along with you
  placeMenu(panel = this.menu) {
    const p = this.player, o = panel.entity.object;
    if (!p.vr) {
      o.position.copy(p.headPosition().addScaledVector(new THREE.Vector3(0, 0, -1).applyQuaternion(p.headQuat), 0.5));
      o.quaternion.copy(p.headQuat);
      o.scale.setScalar(1);
      return;
    }
    const s = p.playerScale, rig = p.object;
    o.position.copy(this.menuLocal).multiplyScalar(s).applyQuaternion(rig.quaternion).add(rig.position);
    o.quaternion.copy(rig.quaternion).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.3, this.menuYaw, 0, 'YXZ')));
    o.scale.setScalar(s);
  }

  async finished(ms, pb, trace) {
    try {
      const p = await ensureProfileOnline(this.engine);
      const id = await this.engine.cloud.rpc('submit_run', { p_player: p.id, p_secret: p.secret, p_map: this.mapId, p_time_ms: ms, p_trace: trace || null });
      if (Number(id) === -1) {
        if (this.clock) this.clock.message = { text: 'Run not saved: the anticheat refused it', color: RED, until: performance.now() + 5000 };
        return;
      }
      await this.refreshBoard();
      const mine = this.board?.rows.find((r) => r.player_id === p.id);
      if (mine && this.clock.message) this.clock.message = { ...this.clock.message, text: `${this.clock.message.text} #${mine.rank}` };
    } catch (err) {
      console.warn('Run not saved:', err.message);
      if (this.clock) this.clock.message = { text: `Not saved: ${err.message}`.slice(0, 48), color: ORANGE, until: performance.now() + 4000 };
    }
  }

  update(dt) {
    if (!this.inited) { const p = findComp(this.scene, 'GorillaPlayer'); if (p && !p._started) return; this.init(); }
    this.t += dt;
    this.mod?.tick(dt);
    this.popup?.update(this.friends);
    if (!this.ready) { this.hud?.set({ text: 'Loading map…', color: LIGHT }); return; }
    if (this.mod?.ban && !this.leaving) this.showBan(); else if (this.banPanel) this.hideBan();
    if (this.menuPressed()) this.toggleMenu();
    if (this.menu) this.placeMenu();
    if (this.banPanel) this.placeMenu(this.banPanel);
    this.world.animate(this.t);
    this.updateFly(dt);
    if (this.adminFly || this.banPanel) { if (this.clock.running) { this.clock.running = false; this.clock.showOrbs(); } }
    else this.clock.update();
    const notice = this.notice && this.notice.until > performance.now() ? this.notice : null;
    this.hud?.set(notice || (this.banPanel ? null : this.clock.hudText()));
    this._boardT = (this._boardT || 0) + dt;
    if (this._boardT > 30) this.refreshBoard();
    if (this.board) {
      this.board.owner = this;
      this._drawT = (this._drawT || 0) + dt;
      if (this._drawT > 1) { this._drawT = 0; this.board.draw(); }   // server line, player counts
    }
  }

  lateUpdate() { if (this.ready && this.world) this.world.move(); }

  // ------------------------------------------------------------------ moderation
  get netComp() { return (this._netComp ||= findComp(this.scene, 'GorillaNetwork')); }

  joinServer() {
    const net = this.engine.network, code = this.joinAt?.code;
    if (code && /^\d{1,6}$/.test(String(code))) net.joinCode(String(code)); else net.joinPublic(this.mapId);
  }

  say(text, color = ORANGE, ms = 3000) { this.notice = { text, color, until: performance.now() + ms }; }

  // a command from an admin (checked by the database: only admins can make them)
  adminAction(a) {
    const me = this.engine.profile.id, d = a.data || {}, mine = d.by === me;
    if (a.kind === 'kick') { if (!this.mod.ban) this.sendHome('You were kicked by an admin'); }
    else if (a.kind === 'close') { if (!mine && a.lobby === this.engine.network.lobby?.code) this.sendHome('An admin closed this server'); }
    else if (a.kind === 'map_closed') { if (a.map === this.mapId && (!mine || d.why === 'deleted')) this.sendHome(d.why === 'deleted' ? 'This map was deleted' : 'This map was taken down'); }
    else if (a.kind === 'summon') this.summoned(d);
  }

  // back to the spaceship after a moment (so the message can be read)
  sendHome(text) {
    if (this.leaving || this._goingHome) return;
    this._goingHome = true;
    this.closeMenu();
    this.say(text, ORANGE, 4000);
    try { if (this.engine.network.lobby) this.engine.network.leave(); } catch { /* ignore */ }
    setTimeout(() => this.leave(), 2500);
  }

  summoned(d) {
    const pos = Array.isArray(d.pos) && d.pos.length === 3 && d.pos.every(Number.isFinite) ? new THREE.Vector3(...d.pos) : null;
    if (d.map && d.map !== this.mapId) { this.travel(d.map, d.title, d.lobby, pos); return; }
    const net = this.engine.network;
    if (d.lobby && net.lobby?.code !== String(d.lobby)) net.joinCode(String(d.lobby));
    if (pos && this.ready && this.player) {
      this.player.teleport(pos);
      if (this.clock?.running) { this.clock.running = false; this.clock.showOrbs(); }
    }
    this.say('An admin brought you to them', LIGHT, 2500);
  }

  // where your feet are, a little in front of you (for bringing someone to you)
  feetAhead(dist = 0.7) {
    const p = this.player, look = new THREE.Vector3(0, 0, -1).applyQuaternion(p.headQuat); look.y = 0;
    if (look.lengthSq() < 1e-6) look.set(0, 0, -1);
    return p.headPosition().addScaledVector(UP, -(p.vr ? p.headHeight : p.stanceHeight)).addScaledVector(look.normalize(), dist * (p.vr ? p.playerScale : 1));
  }

  summon(targetId) {
    const L = this.engine.network.lobby;
    if (!L) throw new Error('Join a server first');
    const pos = this.feetAhead().toArray().map((v) => Math.round(v * 100) / 100);
    return this.mod.adminCall('admin_command', { p_kind: 'summon', p_target: targetId, p_data: { lobby: L.code, map: this.mapId, title: this.title, pos } });
  }

  // admin: go to a player (on this server: teleport next to them; elsewhere: join their server)
  goTo(t) {
    const net = this.engine.network;
    const peer = t.peer || [...(this.mod?.peers || [])].find(([, i]) => i.id === t.id)?.[0];
    const r = peer ? this.netComp?.remotes.get(peer) || this.netComp?.remotes.get(Number(peer)) : null;
    if (r && r.src?.head) {
      const head = r.src.head.clone(), me = this.player.headPosition();
      const away = me.sub(head); away.y = 0;
      if (away.lengthSq() < 1e-6) away.set(1, 0, 0);
      const feet = head.addScaledVector(UP, -(this.player.vr ? this.player.headHeight : this.player.stanceHeight)).addScaledVector(away.normalize(), 0.8);
      this.player.teleport(feet);
      if (this.clock?.running) { this.clock.running = false; this.clock.showOrbs(); }
      this.closeMenu();
      return;
    }
    const o = t.online;
    if (!o?.map) { this.menu?.say(o ? 'They are not in a map' : 'They are offline', RED); return; }
    if (o.map === this.mapId && o.lobby === net.lobby?.code) { this.menu?.say('They are here but not loaded in yet', LIGHT); return; }
    this.travel(o.map, o.title, o.lobby, null);
  }

  // a friend: their server (or next to them, when they're on yours)
  joinFriend(f) { this.goTo({ id: f.id, name: f.name, online: f.where }); }
  playMap(id, title) { if (id !== this.mapId) this.travel(id, title, null, null); }

  // load another map (or this one again) and join a given server on it
  travel(mapId, title, code, pos) {
    if (this.leaving) return;
    this.leaving = true;
    this.closeMenu();
    window.canopyJoin = { code: code || null, pos: pos ? pos.toArray() : null };
    pickMap({ id: mapId, title: title || 'Map', author: '' });
    try { if (this.engine.network.lobby) this.engine.network.leave(); } catch { /* ignore */ }
    setTimeout(() => this.engine.loadScene(SCENES.play).catch((err) => console.error(err.message)), 150);
  }

  // ------------------------------------------------------------------ admin fly
  // 'fly' keeps you out of walls, 'noclip' goes through them. Runs don't count meanwhile.
  setFly(mode) {
    this.adminFly = mode || null;
    this.world?.setReveal(!!this.adminFly);
    if (!this.adminFly && this.player) { this.player.flyMode = false; this.player.velocity.set(0, 0, 0); }
    this.say(mode ? (mode === 'noclip' ? 'Noclip fly on' : 'Fly on') : 'Fly off', LIGHT, 1500);
  }

  updateFly(dt) {
    const p = this.player;
    if (!this.adminFly || !p) return;
    if (!this.mod?.admin) { this.setFly(null); return; }
    p.flyMode = true;
    const input = this.engine.input, s = p.vr ? p.playerScale : 1;
    const look = new THREE.Vector3(0, 0, -1).applyQuaternion(p.headQuat), right = new THREE.Vector3(1, 0, 0).applyQuaternion(p.headQuat);
    right.y = 0; right.normalize();
    const move = new THREE.Vector3();
    if (p.vr) {
      const dz = (v) => (Math.abs(v || 0) > 0.15 ? v : 0);
      const l = p.gripFor(0)?.userData.source?.gamepad?.axes || [], r = p.gripFor(1)?.userData.source?.gamepad?.axes || [];
      move.addScaledVector(look, -dz(l[3])).addScaledVector(right, dz(l[2])).addScaledVector(UP, -dz(r[3]));
    } else if (!this.menu?.typing) {
      move.addScaledVector(look, input.axis('KeyS', 'KeyW')).addScaledVector(right, input.axis('KeyA', 'KeyD'))
        .addScaledVector(UP, (input.getKey('Space') ? 1 : 0) - (input.getKey('KeyC') ? 1 : 0));
    }
    if (move.lengthSq() > 1) move.normalize();
    const fast = !p.vr && (input.getKey('ShiftLeft') || input.getKey('ShiftRight')) ? 3 : 1;
    p.object.position.addScaledVector(move, 5 * s * fast * Math.min(dt, 0.1));
    p.velocity.set(0, 0, 0);
    if (this.adminFly === 'fly') p.resolveBody();
  }

  // ------------------------------------------------------------------ the ban screen
  showBan() {
    if (this.banPanel) return;
    this.closeMenu();
    this.setFly(null);
    try { if (this.engine.network.lobby) this.engine.network.leave(); } catch { /* ignore */ }
    const p = this.player, s = p.vr ? p.playerScale : 1;
    const e = this.scene.createEntity('Ban Screen');
    const panel = e.addComponent(BanPanel, {});
    panel.owner = this;
    panel.handLock = [true, true]; panel._poked = [true, true];
    this.banPanel = panel;
    const look = new THREE.Vector3(0, 0, -1).applyQuaternion(p.headQuat); look.y = 0;
    if (look.lengthSq() < 1e-6) look.set(0, 0, -1);
    look.normalize();
    const world = p.headPosition().addScaledVector(look, 0.5 * s).addScaledVector(UP, -0.05 * s), rig = p.object;
    this.menuLocal = world.sub(rig.position).applyQuaternion(rig.quaternion.clone().invert()).divideScalar(s);
    this.menuYaw = Math.atan2(-look.x, -look.z) - new THREE.Euler().setFromQuaternion(rig.quaternion, 'YXZ').y;
    this.placeMenu(panel);
    panel.layout(); panel.draw();
  }

  hideBan() {
    if (!this.banPanel) return;
    const e = this.banPanel.entity;
    this.banPanel = null;
    if (e?.scene) this.scene.destroy(e);
    if (this.engine.network.connected && !this.engine.network.lobby && this.joinServers) this.joinServer();
  }

  leave() {
    if (this.leaving && !this._goingHome) return;
    if (this._left) return;
    this._left = true;
    this.leaving = true;
    try { if (this.engine.network.lobby?.map) this.engine.network.leave(); } catch { /* ignore */ }
    setTimeout(() => openBrowser(this.engine).catch((err) => console.error(err.message)), 150);
  }

  // the loading screen waits for the map to be built
  get loadingStatus() { return !this.ready && !this.error && !this.leaving ? (this.inited ? 'Building the map' : 'Getting ready') : null; }

  onDetach() {
    this.closeMenu();
    this.hideBan();
    this.popup?.dispose();
    if (this.mod?.onAction) this.mod.onAction = null;
    if (this.mod) this.mod.mapId = null;
    if (this.player) this.player.flyMode = false;
    this.hud?.dispose();
    this.world = null;     // its entities go with the scene
    const net = this.engine?.network;
    if (net?.lobby?.map && net.lobby.map === this.mapId) net.leave();
  }
}

// ================================================================= the map maker's menu
// Two tabs: Build (add, place, tool, colour, edit) and Map (name, markers, test run, publish).
// The maker menu's shape: a sheet with page tabs down its left side and tool tabs along its top.
const TABBED = new Set(['build', 'map', 'special', 'motion']);
const SHEET = { x: 46, y: 28, w: 270, h: 233 };   // the menu's canvas is 320 x 265
const HINT_Y = SHEET.y + SHEET.h - 12;
const IN = { x0: 56, x1: 306 };   // the sheet's content area (left, right)

class MakerMenu extends TouchPanel {
  static props = {
    width: { type: 'number', default: 0.7 },
    height: { type: 'number', default: 0.58 },
    ...TouchPanel.panelProps,
  };

  onAttach() {
    this.maker = null; this.page = 'build'; this.laserHover = null; this.shift = true;
    super.onAttach();
    // drawn over the map and the gizmo, but your hands still show in front of it
    const m = this.material;
    m.transparent = false; m.alphaTest = 0.5;
    m.depthTest = true; m.depthFunc = THREE.AlwaysDepth; m.depthWrite = true;
    this.mesh.renderOrder = 900;
    this.reticle.renderOrder = 901;
  }

  // VR: poke it with a hand or click it with the laser. Desktop: the laser (view centre + left click) only.
  updateTouch(player, vr) { return (vr ? super.updateTouch(player, vr) : null) || this.laserHover; }

  update(dt) {
    super.update(dt);
    const blink = this.page === 'publish' ? Math.floor(performance.now() / 500) % 2 : 0;
    if (blink !== this._blink) { this._blink = blink; this.draw(); }
    if (this.page === 'motion' && this.maker?.moveShapes.some((x) => x.mv)) { this._trackT = (this._trackT || 0) + dt; if (this._trackT > 0.1) { this._trackT = 0; this.draw(); } }
    if (this.savedAt && performance.now() - this.savedAt > 1500) { this.savedAt = 0; this.layout(); this.draw(); }
  }

  layout() {
    const W = this.canvas.width, H = this.canvas.height, m = this.maker, pad = 10, els = [];
    if (!m) { this.elements = []; return; }
    const row = (y, h, items, x0 = pad, x1 = W - pad, gap = 5) => {
      const n = items.length, w = (x1 - x0 - gap * (n - 1)) / n;
      items.forEach((it, i) => { if (it) els.push({ ...it, rect: [x0 + i * (w + gap), y, w, h] }); });
    };
    const { x0, x1 } = IN, iw = x1 - x0;
    if (TABBED.has(this.page)) {
      // page tabs down the left side
      [['build', 'Build', 'hammer'], ['map', 'Map', 'map'], ['special', 'Special', 'star'], ['motion', 'Motion', 'path']].forEach(([id, label, icon], i) =>
        els.push({ id: 'tab:' + id, label, icon, tab: 'left', rect: [4, 40 + i * 52, 46, 48] }));
      // the tools along the top, on every page
      [['move', 'Move', 'move'], ['rotate', 'Rotate', 'rotate'], ['scale', 'Scale', 'scale']].forEach(([id, label, icon], i) =>
        els.push({ id: 'tool:' + id, label, icon, tab: 'top', rect: [58 + i * 64, 2, 62, 30] }));
      els.push({ id: 'snap', label: m.snap ? 'Snap on' : 'Snap off', icon: 'magnet', tab: 'top', toggle: true, rect: [252, 2, 60, 30] });
    }
    if (this.page === 'build') {
      // shapes
      const tw = (iw - 16) / 5;
      [['cube', 'Cube'], ['sphere', 'Sphere'], ['pyramid', 'Pyramid'], ['cylinder', 'Cylinder'], ['cone', 'Cone']]
        .forEach(([t, label], i) => els.push({ id: 'add:' + t, label, icon: t, tile: true, color: GREY, rect: [x0 + i * (tw + 4), 45, tw, 36] }));
      // textures
      row(94, 29, Object.entries(TEXTURES).map(([k, v]) => ({ id: 'tex:' + k, label: v.label, tex: k })), x0, x1, 4);
      // colour: the spectrum, greys, and your last 5 colours
      const cy = 137, ch = 32;
      els.push({ id: 'spectrum', drag: true, spectrum: true, rect: [x0, cy, 120, ch] });
      els.push({ id: 'greys', drag: true, greys: true, rect: [x0 + 125, cy, 10, ch] });
      els.push({ id: 'clear', drag: true, clear: true, rect: [x0 + 141, cy, 34, ch], disabled: !m.selShapes.length });
      m.recent.forEach((c, i) => els.push({ id: 'recent:' + i, color: c, swatch: true, rect: [x0 + 202 + (i % 3) * 17, cy + 1 + Math.floor(i / 3) * 17, 13, 13] }));
      // edit the selection
      const none = !m.selected;
      row(181, 23, [
        { id: 'undo', label: 'Undo', icon: 'undo', color: GREY, disabled: !m.undoStack.length },
        { id: 'redo', label: 'Redo', icon: 'redo', color: GREY, disabled: !m.redoStack.length },
        { id: 'copy', label: 'Copy', icon: 'copy', color: GREY, disabled: none || (m.selected.kind !== 'shape' && m.selected.kind !== 'multi') },
        { id: 'group', label: m.selected?.g != null && m.selected?.kind === 'multi' ? 'Ungroup' : 'Group', icon: 'grid', color: GREY, disabled: m.selected?.kind !== 'multi' },
        { id: 'delete', label: 'Delete', icon: 'trash', color: none ? GREY : mix(RED, PALETTE.slate, 0.3), disabled: none },
      ], x0, x1, 4);
      // materials: only for selected blocks
      if (m.selShapes.length) {
        row(217, 23, Object.entries(MATERIALS).map(([k, v]) => ({ id: 'mat:' + k, label: v.label, icon: v.icon, color: GREY, mat: k })), x0, x1, 4);
      }
    } else if (this.page === 'map') {
      // the name: tap to rename
      els.push({ id: 'rename', button: true, rect: [x0, 47, iw, 26] });
      const ready = !m.missing().some((x) => x !== 'TEST'), editor = m.crewEditor;
      row(86, 30, [
        { id: 'test', label: 'Test run', icon: 'play', color: GREEN, disabled: !ready },
        editor ? null : { id: 'publishpage', label: m.editId ? 'Republish' : 'Publish', icon: 'upload', color: BLUE, disabled: !m.tested },
      ].filter(Boolean), x0, x1, 6);
      // building with friends: the owner invites, the others can leave
      if (editor) els.push({ id: 'leavecrew', label: m.leavingCrew ? 'Leaving…' : 'Leave crew', icon: 'back', color: mix(RED, PALETTE.slate, 0.45), rect: [x0, 152, iw, 24], disabled: m.leavingCrew });
      else els.push({ id: 'invitepage', label: 'Invite friends', icon: 'friends', color: mix(BLUE, PALETTE.slate, 0.3), rect: [x0, 152, iw, 24], disabled: m.crewLoading || !m.engine.cloud.enabled });
      const justSaved = this.savedAt && performance.now() - this.savedAt < 1500;
      row(SHEET.y + SHEET.h - 34, 24, [
        { id: 'save', label: justSaved ? 'Saved' : 'Save', icon: justSaved ? 'check' : 'save', color: justSaved ? GREEN : GREY },
        { id: 'newmap', label: 'New', icon: 'plus', color: GREY },
        { id: 'mymaps', label: 'My maps', icon: 'grid', color: GREY },
        { id: 'exit', label: 'Exit', icon: 'back', color: GREY },
      ], x0, x1, 4);
    } else if (this.page === 'special') {
      // markers: tap to place one in front of you (or move it there)
      const cw = (iw - 12) / 3;
      ['spawn', 'start', 'end'].forEach((k, i) => els.push({ id: 'mark:' + k, marker: k, rect: [x0 + i * (cw + 6), 47, cw, 44] }));
      els.push({ id: 'mark:board', marker: 'board', rect: [x0, 110, iw - 70, 40] });
      els.push({ id: 'unboard', label: 'Remove', icon: 'trash', color: GREY, disabled: !m.world.markers.board, rect: [x1 - 64, 110, 64, 40] });
      const orbs = m.world.orbs.length;
      els.push({ id: 'mark:orb', marker: 'orb', rect: [x0, 169, iw - 70, 40] });
      els.push({ id: 'clearorbs', label: 'Clear', icon: 'trash', color: GREY, disabled: !orbs, rect: [x1 - 64, 169, 64, 40] });
    } else if (this.page === 'motion') {
      const sh = m.moveShapes, moving = sh.filter((x) => x.mv), end = m.selected?.kind === 'pathEnd';
      if (sh.length) {
        row(47, 30, [
          { id: 'motion:toggle', label: moving.length ? 'Stop moving' : 'Make it move', icon: moving.length ? 'stop' : 'path', color: moving.length ? GREY : mix(GREEN, PALETTE.slate, 0.25) },
          { id: 'motion:pick', label: end ? 'Select the block' : 'Select end point', icon: end ? 'cube' : 'finish', color: GREY, disabled: !moving.length },
        ], x0, x1, 6);
      }
      if (moving.length) {
        els.push({ id: 'speed:-', icon: 'minus', color: GREY, rect: [x0, 104, 30, 28] });
        els.push({ id: 'speed', drag: true, slider: true, rect: [x0 + 35, 104, iw - 70, 28] });
        els.push({ id: 'speed:+', icon: 'plus', color: GREY, rect: [x1 - 30, 104, 30, 28] });
        row(138, 22, MOVE_PRESETS.map(([label, v]) => ({ id: 'speedset:' + v, label, color: GREY, preset: v })), x0, x1, 4);
        els.push({ id: 'motion:flip', label: 'Swap ends', icon: 'refresh', color: GREY, rect: [x0, 198, 110, 22] });
      }
    } else if (this.page === 'invite') {
      els.push({ id: 'back', icon: 'back', color: GREY, rect: [pad, 10, 22, 18] });
      const list = m.inviteList(), per = 7, pages = Math.max(1, Math.ceil(list.length / per));
      this.ipage = Math.min(this.ipage || 0, pages - 1);
      list.slice(this.ipage * per, this.ipage * per + per).forEach((f, i) => {
        const y = 40 + i * 27, member = !!m.crew?.isMember(f.id), sent = !!m.crew?.invited.has(f.id), busy = m.inviting === f.id;
        els.push({ id: 'invite:' + f.id, fid: f.id, label: member ? 'In crew' : sent ? 'Invited' : busy ? 'Inviting…' : 'Invite', icon: member || sent ? 'check' : busy ? null : 'plus',
          color: member || sent ? GREY : mix(GREEN, PALETTE.slate, 0.25), rect: [W - pad - 74, y + 4, 74, 18], disabled: member || sent || !!m.inviting });
      });
      if (pages > 1) {
        els.push({ id: 'iprev', icon: 'back', color: GREY, rect: [W / 2 - 50, H - pad - 18, 24, 18], disabled: this.ipage <= 0 });
        els.push({ id: 'inext', icon: 'next', color: GREY, rect: [W / 2 + 26, H - pad - 18, 24, 18], disabled: this.ipage >= pages - 1 });
      }
    } else if (this.page === 'confirm-leave') {
      row(130, 24, [{ id: 'back', label: 'Cancel', color: GREY }, { id: 'reallyleave', label: 'Leave crew', color: RED, disabled: m.leavingCrew }], pad + 30, W - pad - 30);
    } else if (this.page === 'test') {
      row(112, 26, [{ id: 'respawn', label: 'Respawn', icon: 'refresh', color: GREY }, { id: 'stoptest', label: 'Back to editing', icon: 'back', color: GREY }]);
      if (!m.crewEditor) els.push({ id: 'publishpage', label: m.editId ? 'Republish' : 'Publish', icon: 'upload', color: BLUE, rect: [pad, 145, W - pad * 2, 26], disabled: !m.tested });
    } else if (this.page === 'publish') {
      els.push({ id: 'back', icon: 'back', color: GREY, rect: [pad, 10, 22, 18] });
      const top = 64, kh = 21, kgap = 3, kw = (W - pad * 2 - kgap * 9) / 10;
      KEYS.forEach((keys, r) => {
        const off = (10 - keys.length) * (kw + kgap) / 2 - (r === 3 ? (kw + kgap) * 0.75 : 0);
        [...keys].forEach((ch, c) => {
          const label = /[A-Z]/.test(ch) && !this.shift ? ch.toLowerCase() : ch;
          els.push({ id: 'key:' + label, key: label, label, color: GREY, rect: [pad + off + c * (kw + kgap), top + r * (kh + kgap), kw, kh] });
        });
        if (r === 3) els.push({ id: 'del', label: '←', color: GREY, rect: [pad + off + keys.length * (kw + kgap), top + r * (kh + kgap), kw * 1.5 + kgap, kh] });
      });
      const y = top + 4 * (kh + kgap);
      els.push({ id: 'shift', label: this.shift ? 'ABC' : 'abc', color: GREY, rect: [pad, y, kw * 2 + kgap, kh] });
      els.push({ id: 'key: ', key: ' ', label: 'space', color: GREY, rect: [pad + (kw + kgap) * 2, y, kw * 8 + kgap * 7, kh] });
      const can = m.canPublish();
      els.push({ id: 'dopublish', label: m.publishing ? 'Publishing…' : m.editId ? 'Republish' : 'Publish', icon: m.publishing ? null : 'upload', color: BLUE, rect: [W - pad - 110, H - pad - 22, 110, 22], disabled: !can.ok || m.publishing });
    } else if (this.page === 'published') {
      row(140, 26, [{ id: 'playit', label: 'Play it', icon: 'play', color: GREEN }, { id: 'keep', label: 'Keep editing', icon: 'edit', color: GREY }]);
      row(172, 22, [{ id: 'mymaps', label: 'My maps', icon: 'grid', color: GREY }]);
    } else if (this.page === 'confirm-new') {
      row(130, 24, [{ id: 'back', label: 'Cancel', color: GREY }, { id: 'reallynew', label: 'Start over', color: RED }], pad + 30, W - pad - 30);
    }
    this.elements = els;
  }

  drawContent(ctx, W, H) {
    const m = this.maker;
    if (!m) return;
    const pad = 10;
    const { x0, x1 } = IN, hint = (t) => this.text(t, (x0 + x1) / 2, HINT_Y, { size: 4, weight: 500, align: 'center', color: LIGHT, maxWidth: x1 - x0 });
    if (this.page === 'build') {
      this.caption('Shapes', x0, 39);
      const shapes = m.world.items.filter((i) => i.kind === 'shape').length;
      this.text(`${shapes} ${shapes === 1 ? 'shape' : 'shapes'}  ·  you ×${m.rigScale.toFixed(1)}`, x1, 39, { size: 4, weight: 500, align: 'right', color: LIGHT });
      this.caption('Textures', x0, 88);
      this.caption('Colour', x0, 131);
      this.caption('Recent', x0 + 202, 131);
      this.caption('Edit', x0, 175);
      this.caption('Materials', x0, 211);
      this.caption('See-through', x0 + 141, 131);
      if (!m.selShapes.length) {
        ctx.save(); ctx.setLineDash([3, 2.5]); ctx.strokeStyle = 'rgba(255,255,255,0.16)'; ctx.lineWidth = 1;
        roundRect(ctx, x0 + 0.5, 217.5, x1 - x0 - 1, 22, 7); ctx.stroke(); ctx.restore();
        this.text('Select a block to give it a material or make it see-through', (x0 + x1) / 2, 228.5, { size: 3.9, weight: 600, align: 'center', color: LIGHT, maxWidth: x1 - x0 - 12 });
      }
      hint(m.player?.vr ? 'Grip to fly  ·  both grips to resize  ·  trigger to select (hold in the air and swipe for many)  ·  X undo' : 'WASD to fly  ·  click to select (hold in the air and swipe for many)  ·  Z undo');
    } else if (this.page === 'map') {
      this.caption('Name', x0, 40);
      const miss = m.missing();
      let note, tint = LIGHT;
      if (miss.some((x) => x !== 'TEST')) note = `Add the ${miss.filter((x) => x !== 'TEST').map((x) => x.toLowerCase()).join(' and ')} (Special tab), then give it a run`;
      else if (!m.tested) note = 'Beat your own map once to unlock publishing';
      else if (m.crewEditor) { note = `Your run: ${formatTime(m.draft.testMs)}  ·  only ${m.crew.info.owner_name || 'the owner'} can publish this map`; tint = '#a9cdff'; }
      else if (m.editId) { note = `Your run: ${formatTime(m.draft.testMs)}  ·  republishing clears its leaderboard`; tint = '#f2b36b'; }
      else { note = `Your run: ${formatTime(m.draft.testMs)}  ·  ready when you are`; tint = '#5fe0a0'; }
      this.text(note, (x0 + x1) / 2, 130, { size: 4.4, weight: 500, align: 'center', color: tint, maxWidth: x1 - x0 });
      this.caption('Map file', x0, SHEET.y + SHEET.h - 41);
      this.caption('Build with friends', x0, 146);
      const c = m.crew;
      if (c) {
        const me = m.engine.profile.id, names = c.members.map((x) => (x.id === me ? 'You' : x.name) + (x.role === 'owner' ? ' (owner)' : ''));
        this.text(`Crew: ${names.join(', ')}`, x0, 186, { size: 4.2, weight: 600, maxWidth: x1 - x0 });
        const here = [...c.here.values()].map((x) => x.name);
        this.text(c.lost ? "This map isn't shared with you anymore" : here.length ? `Building now: ${here.join(', ')}` : 'Nobody else is building right now', x0, 197, { size: 4, weight: 500, color: c.lost ? '#ff8a8f' : here.length ? '#5fe0a0' : LIGHT, maxWidth: x1 - x0 });
      } else {
        this.text(m.crewLoading ? 'Opening the shared map…' : 'Invite friends to build this map with you at the same time.', x0, 186, { size: 4.2, weight: 500, color: LIGHT, maxWidth: x1 - x0 });
        this.text('They get a notification. Only you can publish or delete it.', x0, 197, { size: 4, weight: 500, color: LIGHT, maxWidth: x1 - x0 });
      }
    } else if (this.page === 'special') {
      this.caption('Run markers', x0, 40);
      this.caption('Leaderboard', x0, 103);
      this.caption('Orbs', x0, 162);
      const orbs = m.world.orbs.length;
      this.text(orbs ? 'A run only counts if every orb is touched' : 'Optional: runs must touch every orb you add', (x0 + x1) / 2, 222, { size: 4, weight: 500, align: 'center', color: orbs ? ORB_COLOR : LIGHT, maxWidth: x1 - x0 });
      hint('They appear in front of you. Orbs: one more each tap.');
    } else if (this.page === 'motion') {
      this.caption('Moving blocks', x0, 40);
      const sh = m.moveShapes, moving = sh.filter((x) => x.mv);
      if (!sh.length) {
        ctx.save(); ctx.setLineDash([3, 2.5]); ctx.strokeStyle = 'rgba(255,255,255,0.16)'; ctx.lineWidth = 1;
        roundRect(ctx, x0 + 0.5, 47.5, x1 - x0 - 1, 60, 7); ctx.stroke(); ctx.restore();
        drawIcon(ctx, 'path', (x0 + x1) / 2, 66, 16, '#ffffff');
        this.text('Select a block or a group to make it move', (x0 + x1) / 2, 92, { size: 4.4, weight: 600, align: 'center', color: LIGHT, maxWidth: x1 - x0 - 12 });
      } else if (!moving.length) {
        this.text('It slides to a second point and back, forever.', (x0 + x1) / 2, 100, { size: 4.4, weight: 600, align: 'center', color: LIGHT, maxWidth: x1 - x0 });
        this.text('Players riding it move with it, and keep its speed when they jump off.', (x0 + x1) / 2, 112, { size: 4, weight: 500, align: 'center', color: LIGHT, maxWidth: x1 - x0 });
      } else {
        this.caption('Top speed', x0, 98);
        this.caption('Path', x0, 172);
        const x = moving[0], D = x.mv.length(), P = 2 * (pathShape(D, x.sp).T + MOVE_WAIT);
        this.text(`${D.toFixed(1)} m long  ·  there and back every ${P.toFixed(1)} s`, x1, 172, { size: 4, weight: 500, align: 'right', color: LIGHT });
        this.drawTrack(ctx, x0, 179, x1 - x0, 11, D, x.sp);
      }
      hint(moving.length ? 'Drag the see-through copy to set where it goes' : 'Riding it keeps its speed, so jump the way it goes to fly further');
    } else if (this.page === 'test') {
      this.text('Test run', W / 2, 74, { size: 8, weight: 700, align: 'center' });
      this.text(m.tested ? `Beaten in ${formatTime(m.draft.testMs)}. You can publish it.` : m.world.orbs.length ? 'Touch the green orb, every purple orb, then the finish.' : 'Touch the green orb, then reach the finish.', W / 2, 90, { size: 4.6, weight: 500, align: 'center', color: m.tested ? '#5fe0a0' : LIGHT, maxWidth: W - 30 });
    } else if (this.page === 'publish') {
      this.text(m.editId ? 'Republish map' : 'Name your map', pad + 30, 19, { size: 6, weight: 700 });
      const can = m.canPublish();
      const note = m.publishError || (!can.ok && can.why !== 'Type a name' ? can.why : m.editId ? 'Scores on this map will be cleared' : 'Everyone will be able to play it');
      this.text(note, W - pad, 19.5, { size: 4.1, weight: 500, align: 'right', color: m.publishError || m.editId ? '#f2b36b' : LIGHT, maxWidth: W - 150 });
      this.box(pad, 32, W - pad * 2, 24, { fill: this.background, inset: true, radius: 6 });
      const tw = m.title ? this.text(m.title, pad + 10, 44, { size: 6.5, weight: 600, maxWidth: W - pad * 2 - 24 }) : this.text('Map name', pad + 10, 44, { size: 6.5, weight: 500, color: '#555d6b' });
      if (this._blink) { ctx.fillStyle = this.accent; ctx.fillRect(pad + 10 + (m.title ? tw + 1.5 : 0), 37, 1.4, 14); }
      this.text(`${m.title.length}/28`, pad, H - pad - 11, { size: 4, weight: 500, color: LIGHT });
    } else if (this.page === 'published') {
      ctx.beginPath(); ctx.arc(W / 2, 72, 15, 0, Math.PI * 2); ctx.fillStyle = 'rgba(47,184,115,0.2)'; ctx.fill();
      ctx.beginPath(); ctx.moveTo(W / 2 - 6, 72); ctx.lineTo(W / 2 - 1.5, 76.5); ctx.lineTo(W / 2 + 7, 67.5);
      ctx.strokeStyle = '#5fe0a0'; ctx.lineWidth = 2.4; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.stroke();
      this.text(m.wasUpdate ? 'Republished' : 'Published', W / 2, 104, { size: 8, weight: 700, align: 'center' });
      this.text(m.title, W / 2, 119, { size: 4.8, weight: 500, align: 'center', color: LIGHT, maxWidth: W - 40 });
    } else if (this.page === 'invite') {
      this.text('Invite friends', pad + 30, 19, { size: 7, weight: 700 });
      const list = m.inviteList(), per = 7, fr = getFriends(m.engine);
      if (!list.length) this.text(fr.loaded ? 'Add friends from the spaceship menu first.' : 'Loading your friends…', W / 2, 110, { size: 5, weight: 600, align: 'center', color: LIGHT, maxWidth: W - 30 });
      list.slice((this.ipage || 0) * per, (this.ipage || 0) * per + per).forEach((f, i) => {
        const y = 40 + i * 27, [st, sc] = friendStatus(f);
        ctx.fillStyle = i % 2 ? 'rgba(255,255,255,0.04)' : 'rgba(255,255,255,0.02)'; roundRect(ctx, pad, y, W - pad * 2, 25, 5); ctx.fill();
        ctx.beginPath(); ctx.arc(pad + 12, y + 12.5, 6, 0, Math.PI * 2); ctx.fillStyle = f.color || '#ffffff'; ctx.fill();
        this.text(f.name, pad + 24, y + 8.5, { size: 5.4, weight: 700, maxWidth: W - pad * 2 - 110 });
        const err = m.inviteError?.fid === f.id && m.inviteError.text;   // why the last invite didn't go out
        this.text(err || st, pad + 24, y + 18, { size: err ? 4.6 : 3.9, weight: 600, color: err ? '#ff8a8f' : sc, maxWidth: W - pad * 2 - 110 });
      });
      if (list.length > per) this.text(`${(this.ipage || 0) + 1} / ${Math.ceil(list.length / per)}`, W / 2, H - 10 - 9, { size: 4.4, weight: 600, align: 'center', color: LIGHT });
    } else if (this.page === 'confirm-leave') {
      this.text('Leave the crew?', W / 2, 80, { size: 7, weight: 700, align: 'center' });
      this.text(`${m.crew?.info.owner_name || 'The owner'}'s map leaves your My maps. They can invite you again.`, W / 2, 98, { size: 4.4, weight: 500, align: 'center', color: LIGHT, maxWidth: W - 40 });
    } else if (this.page === 'confirm-new') {
      this.text('Start a new map?', W / 2, 80, { size: 7, weight: 700, align: 'center' });
      this.text('This clears what you are building now. Undo brings it back.', W / 2, 98, { size: 4.4, weight: 500, align: 'center', color: LIGHT, maxWidth: W - 40 });
    }
    for (const e of this.elements) {
      if (e.tab) continue;   // drawn with the frame
      if (e.mat) {
        const sh = m.selShapes, on = sh.length > 0 && sh.every((x) => x.m === e.mat), tint = MATERIALS[e.mat].tint;
        this.drawButton(e, { selected: on, color: on ? mix(tint, PALETTE.slate, 0.45) : GREY });
        continue;
      }
      if (e.spectrum || e.greys) { this.drawSpectrum(e, m); continue; }
      if (e.slider) { this.drawSlider(e, m); continue; }
      if (e.clear) { this.drawClear(e, m); continue; }
      if (e.preset) { const on = m.moveSpeed === e.preset; this.drawButton(e, { selected: on, color: on ? tone(GREY, 0.18) : GREY }); continue; }
      if (e.swatch) { this.drawSwatch(e, m); continue; }
      if (e.tile) { this.drawTile(e, m); continue; }
      if (e.tex) { this.drawTexture(e, m); continue; }
      if (e.marker) { this.drawMarker(e, m); continue; }
      if (e.id === 'rename') { this.drawName(e, m); continue; }
      const selected = (e.id === 'tool:' + m.tool) || (e.id === 'snap' && m.snap) || (e.id === 'shift' && this.shift) || (e.id === 'tab:' + this.page);
      this.drawButton(e, { disabled: e.disabled, selected: selected && !e.seg && !e.id.startsWith('tab:'), color: (e.seg || e.id.startsWith('tab:')) && selected ? tone(GREY, 0.18) : e.color });
      if ((e.seg || e.id.startsWith('tab:')) && selected) {   // the chosen segment: an accent underline
        const [x, y, w, h] = e.rect;
        ctx.fillStyle = this.accent; roundRect(ctx, x + w * 0.25, y + h - 2.6, w * 0.5, 1.6, 0.8); ctx.fill();
      }
    }
  }

  drawFrame(ctx, W, H) {
    if (!TABBED.has(this.page) || !this.maker) { super.drawFrame(ctx, W, H); return; }
    const m = this.maker;
    const on = (e) => e.id === 'tab:' + this.page || e.id === 'tool:' + m.tool;
    const tabs = (this.elements || []).filter((e) => e.tab);
    for (const e of tabs) if (!on(e)) this.drawTab(ctx, e, false);
    this.drawSheet(ctx, SHEET.x, SHEET.y, SHEET.w, SHEET.h);
    for (const e of tabs) if (on(e)) this.drawTab(ctx, e, true);
  }

  // A tab sticking out of the sheet. The chosen one is part of the sheet; the others sit behind it.
  drawTab(ctx, e, on) {
    const [x, y, w, h] = e.rect, left = e.tab === 'left', B = this.background;
    const hot = this.hover === e.id, flash = this.flash?.id === e.id && this.flash.until > performance.now();
    const lit = on || (e.toggle && this.maker.snap);
    // behind: tucked in a little. Either way it runs on under the sheet so the join doesn't show.
    const tuck = on ? 0 : hot ? 1.5 : 3.5;
    const rx = left ? x + tuck : x, ry = left ? y : y + tuck;
    const rw = left ? w - tuck + 12 : w, rh = left ? h : h - tuck + 12;
    if (on) {
      const g = ctx.createLinearGradient(0, SHEET.y, 0, SHEET.y + SHEET.h);
      g.addColorStop(0, tone(B, 0.06)); g.addColorStop(1, tone(B, -0.08));
      ctx.fillStyle = g;
    } else ctx.fillStyle = flash ? tone(B, 0.08) : hot ? tone(B, 0.0) : tone(B, -0.07);
    roundRect(ctx, rx, ry, rw, rh, 9, 1.6); ctx.fill();
    // its edge, only where it sticks out of the sheet
    ctx.save();
    ctx.beginPath(); ctx.rect(0, 0, this.canvas.width, this.canvas.height); ctx.rect(SHEET.x + 1.5, SHEET.y + 1.5, SHEET.w - 3, SHEET.h - 3);
    ctx.clip('evenodd');
    ctx.strokeStyle = on ? 'rgba(255,255,255,0.13)' : 'rgba(0,0,0,0.45)'; ctx.lineWidth = on ? 1.6 : 1.2;
    roundRect(ctx, rx + 0.7, ry + 0.7, rw - 1.4, rh - 1.4, 8.3, 1.6); ctx.stroke();
    ctx.restore();
    // icon and label
    const a = on || hot ? 1 : 0.7;
    const label = { text: e.label, color: on ? PALETTE.white : lit ? this.accent : hot ? PALETTE.white : LIGHT };
    if (left) {
      const cx = rx + (w - tuck) / 2;
      drawIcon(ctx, e.icon, cx, y + 19, on ? 14 : 12, LIGHT, a);
      this.text(label.text, cx, y + h - 9, { size: 3.6, weight: 700, align: 'center', color: label.color, maxWidth: w - tuck - 4 });
    } else {
      const cy = ry + (h - tuck) / 2 - 1;
      drawIcon(ctx, e.icon, x + 12, cy, on ? 11 : 10, LIGHT, e.toggle ? (lit ? 1 : 0.45) : a);
      this.text(label.text, x + 22, cy, { size: 4, weight: 700, color: label.color, maxWidth: w - 25 });
    }
    if (on) {   // a little accent mark on the chosen tab
      ctx.fillStyle = this.accent;
      if (left) { roundRect(ctx, rx + 4, y + 10, 2, h - 20, 1, 0); ctx.fill(); }
      else { roundRect(ctx, x + 14, ry + 4, w - 28, 2, 1, 0); ctx.fill(); }
    }
  }

  drawTile(e, m) {
    const [x, y, w, h] = e.rect, { ctx } = this;
    const hot = this.hover === e.id, flash = this.flash?.id === e.id && this.flash.until > performance.now();
    this.box(x, y, w, h, { fill: flash ? tone(GREY, 0.22) : hot ? tone(GREY, 0.1) : GREY, edge: hot ? PALETTE.white : PALETTE.ink, radius: 7 });
    drawIcon(ctx, e.icon, x + w / 2, y + h * 0.36, 11, e.tint || PALETTE.white);
    this.text(e.label, x + w / 2, y + h * 0.72, { size: 4.2, weight: 600, align: 'center', maxWidth: w - 4 });
    if (e.id.startsWith('mark:')) {   // placed already: a small check dot
      const placed = !!m.world.markers[e.id.slice(5)];
      ctx.beginPath(); ctx.arc(x + w - 6, y + 6, 2.2, 0, Math.PI * 2);
      ctx.fillStyle = placed ? '#5fe0a0' : 'rgba(255,255,255,0.15)'; ctx.fill();
    }
  }

  // a texture to pick: a piece of it in the colour you're using, with its name under it
  drawTexture(e, m) {
    const [x, y, w, h] = e.rect, { ctx } = this, t = blockTexture(e.tex), img = t.map.image;
    const sh = m.selShapes, on = sh.length ? sh.every((s) => s.tx === e.tex) : m.tex === e.tex, hot = this.hover === e.id, ph = h - 8;
    ctx.save();
    roundRect(ctx, x, y, w, ph, 5); ctx.clip();
    ctx.fillStyle = sh[0]?.c || m.color; ctx.fillRect(x, y, w, ph);
    if (img) {
      const check = e.tex === 'checker', pw = img.width * (check ? 1 : 0.55);
      // mid grey leaves the colour as it is, like on a block (the checker only darkens)
      ctx.globalCompositeOperation = check ? 'multiply' : 'hard-light'; ctx.globalAlpha = check ? 0.9 : 0.6;
      ctx.drawImage(img, 0, 0, pw, pw * ph / w, x, y, w, ph);
    } else if (!t.asked) { t.asked = true; t.ready.then(() => { t.asked = false; if (this.maker && t.map.image) this.draw(); }); }
    ctx.restore();
    ctx.strokeStyle = on ? this.accent : hot ? PALETTE.white : 'rgba(0,0,0,0.4)'; ctx.lineWidth = on ? 1.8 : 1;
    roundRect(ctx, x, y, w, ph, 5); ctx.stroke();
    this.text(e.label, x + w / 2, y + h - 3, { size: 3.8, weight: on ? 700 : 600, align: 'center', color: on || hot ? PALETTE.white : LIGHT, maxWidth: w + 2 });
  }

  drawSpectrum(e, m) {
    const [x, y, w, h] = e.rect, { ctx } = this;
    ctx.save();
    roundRect(ctx, x, y, w, h, e.greys ? 3 : 5); ctx.clip();
    if (e.greys) {
      const g = ctx.createLinearGradient(0, y, 0, y + h); g.addColorStop(0, greyAt(0)); g.addColorStop(1, greyAt(1));
      ctx.fillStyle = g; ctx.fillRect(x, y, w, h);
    } else {
      const g = ctx.createLinearGradient(x, 0, x + w, 0);
      for (let i = 0; i <= 6; i++) g.addColorStop(i / 6, hex(hueRGB((i / 6) % 1).map((c) => c * 255)));
      ctx.fillStyle = g; ctx.fillRect(x, y, w, h);
      const lt = ctx.createLinearGradient(0, y, 0, y + h / 2); lt.addColorStop(0, `rgba(255,255,255,${LIGHT_TOP})`); lt.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = lt; ctx.fillRect(x, y, w, h / 2);
      const dk = ctx.createLinearGradient(0, y + h / 2, 0, y + h); dk.addColorStop(0, 'rgba(0,0,0,0)'); dk.addColorStop(1, `rgba(0,0,0,${DARK_BOTTOM})`);
      ctx.fillStyle = dk; ctx.fillRect(x, y + h / 2, w, h / 2);
    }
    ctx.restore();
    ctx.strokeStyle = 'rgba(0,0,0,0.35)'; ctx.lineWidth = 0.8; roundRect(ctx, x, y, w, h, e.greys ? 3 : 5); ctx.stroke();
    // where the current colour was picked
    const p = m.pick;
    if (p && p.id === e.id && p.color === m.color) {
      const px = x + p.u * w, py = y + p.v * h;
      ctx.beginPath(); ctx.arc(px, py, 3.6, 0, Math.PI * 2); ctx.fillStyle = m.color; ctx.fill();
      ctx.lineWidth = 1.3; ctx.strokeStyle = '#ffffff'; ctx.stroke();
      ctx.beginPath(); ctx.arc(px, py, 4.6, 0, Math.PI * 2); ctx.lineWidth = 0.7; ctx.strokeStyle = 'rgba(0,0,0,0.5)'; ctx.stroke();
    }
  }

  // the speed: a bar you drag, from MOVE_MIN to MOVE_MAX
  drawSlider(e, m) {
    const [x, y, w, h] = e.rect, { ctx } = this, v = m.moveSpeed || MOVE_DEFAULT;
    const k = (v - MOVE_MIN) / (MOVE_MAX - MOVE_MIN);
    this.box(x, y, w, h, { fill: this.background, inset: true, radius: 7 });
    ctx.save();
    roundRect(ctx, x + 2, y + 2, w - 4, h - 4, 5.5); ctx.clip();
    const g = ctx.createLinearGradient(x, 0, x + w, 0);
    g.addColorStop(0, '#2fb873'); g.addColorStop(0.45, '#f0c04a'); g.addColorStop(1, '#ff5d5d');
    ctx.globalAlpha = 0.85; ctx.fillStyle = g; ctx.fillRect(x + 2, y + 2, (w - 4) * k, h - 4);
    ctx.restore();
    const kx = x + 2 + (w - 4) * k;
    ctx.fillStyle = '#ffffff'; roundRect(ctx, kx - 1.6, y + 3, 3.2, h - 6, 1.6); ctx.fill();
    this.text(`${v.toFixed(1)} m/s`, x + w / 2, y + h / 2 + 0.5, { size: 6, weight: 700, align: 'center' });
  }

  // how see-through the selected block is: solid on the left, invisible on the right
  drawClear(e, m) {
    const [x, y, w, h] = e.rect, { ctx } = this, on = !e.disabled, o = on ? m.selOpacity : 1, k = 1 - o;
    this.box(x, y, w, h, { fill: this.background, inset: true, radius: 5 });
    ctx.save();
    ctx.globalAlpha = on ? 1 : 0.35;
    roundRect(ctx, x + 2, y + 2, w - 4, h - 4, 3.5); ctx.clip();
    for (let cx = 0; cx < w; cx += 4) for (let cy = 0; cy < h; cy += 4) if (((cx + cy) / 4) % 2 === 0) { ctx.fillStyle = 'rgba(255,255,255,0.12)'; ctx.fillRect(x + cx, y + cy, 4, 4); }
    const g = ctx.createLinearGradient(0, y, 0, y + h);
    const c = (on && m.selShapes[0]?.c) || '#c9ced6';
    g.addColorStop(0, c); g.addColorStop(1, c + '00');
    ctx.fillStyle = g; ctx.fillRect(x + 2, y + 2, w - 4, h - 4);
    ctx.restore();
    if (!on) { this.text('Pick a block', x + w / 2, y + h / 2, { size: 3.2, weight: 600, align: 'center', color: LIGHT, maxWidth: w - 4 }); return; }
    const ky = y + 3 + (h - 6) * k;
    ctx.fillStyle = '#ffffff'; roundRect(ctx, x + 3, ky - 1.6, w - 6, 3.2, 1.6); ctx.fill();
    const label = o >= 1 ? 'Solid' : o <= 0 ? 'Invisible' : `${Math.round(k * 100)}%`;
    const ly = k > 0.5 ? y + 9 : y + h - 9;   // out of the knob's way
    this.text(label, x + w / 2, ly, { size: 4, weight: 700, align: 'center', maxWidth: w - 4 });
  }

  // a little picture of the path: where it is now, moving at its real speed
  drawTrack(ctx, x, y, w, h, D, V) {
    const cy = y + h / 2, a = x + 6, b = x + w - 6;
    ctx.save();
    ctx.setLineDash([3, 2]); ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(a, cy); ctx.lineTo(b, cy); ctx.stroke(); ctx.setLineDash([]);
    for (const px of [a, b]) { ctx.beginPath(); ctx.arc(px, cy, 2.4, 0, Math.PI * 2); ctx.fillStyle = 'rgba(255,255,255,0.6)'; ctx.fill(); }
    const { s, v } = pathAt(D, V, worldClock()), px = a + (b - a) * (s / D);
    ctx.fillStyle = '#f0c04a'; roundRect(ctx, px - 6, cy - 4, 12, 8, 2); ctx.fill();
    if (Math.abs(v) > 0.05) {
      const dx = Math.sign(v) * 9;
      ctx.beginPath(); ctx.moveTo(px + dx, cy); ctx.lineTo(px + dx * 0.55, cy - 3); ctx.lineTo(px + dx * 0.55, cy + 3); ctx.closePath(); ctx.fill();
    }
    ctx.restore();
  }

  // sliders and the colour picker: the maker does the work
  _drag(e, x, y, start) {
    if (start) this.click();
    this.maker?.menuDrag(e, x, y, start);
    this.layout(); this.draw();
  }

  drawSwatch(e, m) {
    const [x, y, w] = e.rect, { ctx } = this, r = w / 2, cx = x + r, cy = y + r;
    const on = m.color === e.color, hot = this.hover === e.id;
    if (on || hot) { ctx.beginPath(); ctx.arc(cx, cy, r + 2.2, 0, Math.PI * 2); ctx.strokeStyle = on ? PALETTE.white : 'rgba(255,255,255,0.4)'; ctx.lineWidth = 1.4; ctx.stroke(); }
    ctx.beginPath(); ctx.arc(cx, cy, r - (on ? 0.8 : 0), 0, Math.PI * 2); ctx.fillStyle = e.color; ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.3)'; ctx.lineWidth = 0.8; ctx.stroke();
  }

  drawName(e, m) {
    const [x, y, w, h] = e.rect, hot = this.hover === e.id;
    this.box(x, y, w, h, { fill: this.background, inset: true, radius: 7, edge: hot ? PALETTE.white : PALETTE.ink });
    if (m.title.trim()) this.text(m.title, x + 10, y + h / 2, { size: 6.4, weight: 700, maxWidth: w - 40 });
    else this.text('Untitled map', x + 10, y + h / 2, { size: 6.4, weight: 600, color: '#59606d' });
    drawIcon(this.ctx, 'edit', x + w - 13, y + h / 2, 8, hot ? PALETTE.white : LIGHT);
  }

  drawMarker(e, m) {
    const [x, y, w, h] = e.rect, { ctx } = this, k = e.marker;
    const orbs = k === 'orb' ? m.world.orbs.length : 0;
    const placed = k === 'orb' ? orbs > 0 : !!m.world.markers[k];
    const hot = this.hover === e.id, flash = this.flash?.id === e.id && this.flash.until > performance.now();
    const tint = { spawn: PALETTE.sky, start: '#5fe0a0', end: PALETTE.yellow, board: '#c7a6ff', orb: ORB_COLOR }[k];
    if (placed) this.box(x, y, w, h, { fill: flash ? tone(GREY, 0.2) : hot ? tone(GREY, 0.1) : GREY, radius: 8, edge: hot ? PALETTE.white : PALETTE.ink });
    else {   // not there yet: an open outline
      ctx.save(); ctx.setLineDash([3, 2.5]); ctx.strokeStyle = hot ? 'rgba(255,255,255,0.55)' : 'rgba(255,255,255,0.18)'; ctx.lineWidth = 1;
      roundRect(ctx, x + 0.5, y + 0.5, w - 1, h - 1, 8); ctx.stroke(); ctx.restore();
    }
    const top = Math.min(15, h * 0.36), sub = h - Math.min(11, h * 0.27);
    drawIcon(ctx, { spawn: 'pin', start: 'flag', end: 'finish', board: 'trophy', orb: 'orb' }[k], x + 14, y + top, 11, placed ? tint : LIGHT, placed ? 1 : 0.45);
    const name = k === 'orb' ? (orbs ? `${orbs} ${orbs === 1 ? 'orb' : 'orbs'}` : 'Orbs') : { spawn: 'Spawn', start: 'Start', end: 'Finish', board: 'Leaderboard' }[k];
    this.text(name, x + 25, y + top, { size: 5.2, weight: 700, color: placed ? PALETTE.white : LIGHT, maxWidth: w - 29 });
    const action = k === 'orb' ? 'Add one here' : placed ? 'Move here' : 'Place here';
    this.text(action, x + 10, y + sub, { size: 4, weight: 500, color: placed && k !== 'orb' ? LIGHT : tint });
  }

  onPress(e) {
    this.maker?.menuPress(e, this);
    this.layout();
  }
}

// ================================================================= Map Maker
export class MapMaker extends Component {
  static category = 'Speedrun';
  static allowMultiple = false;
  static props = {
    flySpeed: { type: 'number', default: 5, min: 0.5, max: 50, step: 0.5, tooltip: 'Desktop: flying speed (metres per second)' },
    minSize: { type: 'number', default: 0.1, min: 0.01, max: 1, step: 0.01, tooltip: 'Smallest you can shrink to (player size)' },
    maxSize: { type: 'number', default: 30, min: 1, max: 200, step: 1, tooltip: 'Biggest you can grow to' },
  };

  start() { this.inited = false; }

  init() {
    this.inited = true;
    this.player = findComp(this.scene, 'GorillaPlayer');
    if (!this.player) { console.warn('MapMaker needs a GorillaPlayer in the scene'); return; }
    const p = this.player;
    p.mapRules = this;   // no stretching in a test run's timed part
    this.normalScale = p.playerScale;
    p.flyMode = true;
    getFriends(this.engine).place = 'maker';
    this.popup = new FriendPopup(p);
    const mod = getMod(this.engine);
    mod.relaxed = true; mod.mapId = null;
    p.uiCapture = true;             // desktop: mouse buttons are the laser, not the hands
    p.firstPerson = true;
    p.thirdPerson = false;
    this.mode = 'edit';
    this.tool = 'move';
    this.snap = true;
    this.color = COLORS[0];
    this.tex = 'concrete';          // the texture new blocks get
    this.recent = loadRecent();     // the last 5 colours used
    this.pick = null;               // where on the spectrum the colour came from
    this.selected = null;
    this.undoStack = []; this.redoStack = [];
    this.t = 0;
    this.trig = [false, false];
    this.gripOn = [false, false];
    this.menuBtn = [false, false];
    this.xBtn = false;
    this.title = '';
    this.world = new MapWorld(this.scene, true);
    this.hud = new Hud(p);
    // what to open: a blank map, one saved on this device, or one of your published maps
    const open = window.canopyMakerOpen || { mode: 'new' };
    window.canopyMakerOpen = null;
    let entry = null, fetch = false;
    if (open.mode === 'local') entry = LocalMaps.get(open.localId);
    else if (open.mode === 'crew' && open.id) entry = LocalMaps.all().find((m) => m.crewId === open.id) || { ...LocalMaps.blank(), id: 'crew-' + open.id, crewId: open.id, shared: true };
    else if (open.mode === 'edit' && open.id) {
      entry = LocalMaps.byPublished(open.id);
      if (!entry) { entry = { ...LocalMaps.blank(), publishedId: open.id, title: open.title || '' }; fetch = true; }
    }
    this.openMap(entry || LocalMaps.blank());
    if (fetch) this.fetchPublished(open);
    if (this.draft.crewId) this.joinCrew(this.draft.crewId);
    this.makeGizmo();
    this.makeLasers();
    this.grid = new THREE.GridHelper(400, 400, 0xffffff, 0xffffff);
    this.grid.material.transparent = true; this.grid.material.opacity = 0.16; this.grid.material.depthWrite = false;
    this.object.add(this.grid);
    // start next to the spawn, looking at it
    const sp = this.world.markers.spawn?.entity.object.position;
    p.teleport(sp ? sp.clone().add(new THREE.Vector3(0, 0.6, 3)) : new THREE.Vector3(0, 1, 4), 0);
    this.info(p.vr ? 'Press Y for the menu' : 'Press Tab for the menu', LIGHT, 4000);
  }

  // show this saved map (a LocalMaps entry) in the editor
  openMap(entry) {
    if (this.gizmo) this.select(null); else this.selected = null;
    this.draft = entry;
    this.title = entry.title || '';
    this.world.load(entry.map || emptyMap());
    this.blankSig = !entry.publishedId && !entry.title && !(entry.map?.shapes?.length > 1) ? this.signature : null;
    this.undoStack = []; this.redoStack = [];
    this.publishedId = entry.publishedId || null;
  }

  // nothing done to a new map: don't keep it
  get isBlank() { return !!this.blankSig && !this.title.trim() && !this.draft.publishedId && this.signature === this.blankSig; }

  // write it to this device now
  saveNow() {
    clearTimeout(this._saveTimer);
    this.draft.map = this.world.serialize();
    this.draft.title = this.title;
    if (this.isBlank || this.draft.shared) return true;   // a friend's map isn't kept on this device
    return LocalMaps.put(this.draft);
  }

  // editing a published map with no local copy yet: download it
  get loadingStatus() { return this.loadingMap ? 'Loading your map' : null; }

  async fetchPublished(open) {
    this.loadingMap = true;
    this.info('Loading your map…', LIGHT, 10000);
    try {
      const rows = await this.engine.cloud.rpc('get_map', { p_id: this.editId });
      const m = rows?.[0];
      if (!m) throw new Error('map not found');
      if (!this.world) return;
      const { testMs, ...map } = m.scene || {};
      this.select(null);
      this.world.load(map);
      this.title = m.title || open.title || '';
      this.draft.map = this.world.serialize(); this.draft.title = this.title;
      this.draft.testMs = null; this.draft.testedSig = null; this.draft.testTrace = null;
      this.saveNow();
      const sp = this.world.markers.spawn?.entity.object.position;
      if (sp) this.player.teleport(sp.clone().add(new THREE.Vector3(0, 0.6, 3)), 0);
      this.info(`Editing ${this.title}`, LIGHT, 2500);
    } catch (err) {
      this.info(`Couldn't load: ${err.message}`, RED, 5000);
    }
    this.loadingMap = false;
    if (this.menu) { this.menu.layout(); this.menu.draw(); }
  }

  // ------------------------------------------------------------------ state
  get editId() { return this.draft?.publishedId || null; }
  get rigScale() { return this.player?.vr ? this.player.playerScale : 1; }
  get signature() {
    const m = this.world.serialize(); delete m.board;
    for (const x of [...m.shapes, ...(m.orbs || [])]) { delete x.g; delete x.u; }
    return JSON.stringify(m);
  }
  get tested() { return !!this.draft.testMs && this.draft.testedSig === this.signature; }

  missing() {
    const m = this.world.markers, out = [];
    if (!m.spawn) out.push('SPAWN');
    if (!m.start) out.push('START');
    if (!m.end) out.push('FINISH');
    if (!this.tested) out.push('TEST');
    return out;
  }

  canPublish() {
    const miss = this.missing();
    if (miss.length) return { ok: false, why: miss[0] === 'TEST' ? 'Beat it in a test run first' : `Place the ${miss[0].toLowerCase()} first` };
    if (!this.title.trim()) return { ok: false, why: 'Type a name' };
    if (!this.engine.cloud.enabled) return { ok: false, why: 'Online saving is off' };
    return { ok: true };
  }

  saveDraft() {
    this.crew?.local();
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => this.saveNow(), 300);
  }

  pushUndo() {
    this.undoStack.push(this.world.serialize());
    if (this.undoStack.length > 60) this.undoStack.shift();
    this._redoKept = this.redoStack;   // a change clears redo (put back if it turns out nothing changed)
    this.redoStack = [];
  }

  undo() {
    const prev = this.undoStack.pop();
    if (!prev) { this.info('Nothing to undo', LIGHT); return; }
    this.redoStack.push(this.world.serialize());
    this.select(null);
    this.world.load(prev);
    this.saveDraft();
    this.info('Undone', LIGHT, 800);
  }

  redo() {
    const next = this.redoStack.pop();
    if (!next) { this.info('Nothing to redo', LIGHT); return; }
    this.undoStack.push(this.world.serialize());
    this.select(null);
    this.world.load(next);
    this.saveDraft();
    this.info('Redone', LIGHT, 800);
  }

  info(text, color = LIGHT, ms = 1800) { this.msg = { text, color, until: performance.now() + ms }; }

  // ------------------------------------------------------------------ building with friends
  menuRefresh() { if (this.menu) { this.menu.layout(); this.menu.draw(); } }
  get crewEditor() { return !!this.crew && !this.crew.owner; }
  // friends you can invite: online ones first
  inviteList() { return [...getFriends(this.engine).friends].sort((a, b) => Number(!!b.online) - Number(!!a.online)); }

  // open a crew map: the online copy is the one everyone shares
  async joinCrew(id) {
    this.crewLoading = true; this.menuRefresh();
    this.info('Opening the shared map…', LIGHT, 10000);
    try {
      const c = await getFriends(this.engine).rpc('crew_get', { p_map: id });
      if (!this.world || this.leaving) return;
      const { testMs, ...map } = c.scene || {};
      this.select(null);
      this.world.load(map);
      this.title = c.title || this.title || '';
      this.undoStack = []; this.redoStack = []; this.blankSig = null;
      if (c.role === 'owner' && c.published_id && !this.draft.publishedId) this.draft.publishedId = c.published_id;
      this.publishedId = this.draft.publishedId || null;
      this.crew = new Crew(this, c);
      this.crew.onChange = () => this.menuRefresh();
      this.crew.start();
      this.saveNow();
      const sp = this.world.markers.spawn?.entity.object.position;
      if (sp) this.player.teleport(sp.clone().add(new THREE.Vector3(0, 0.6, 3)), 0);
      this.info(c.role === 'owner' ? `Building ${this.title.trim() || 'your map'} with your crew` : `Building ${c.owner_name}'s map`, '#5fe0a0', 3000);
    } catch (err) {
      // it was deleted (or you left): yours stays a map on this device; a friend's can't be opened
      if (/crew/.test(err.message) && !this.draft.shared) { this.draft.crewId = null; this.saveNow(); this.info('That map is no longer shared', ORANGE, 4000); }
      else this.info(`Couldn't open it: ${err.message}`, RED, 6000);
    }
    this.crewLoading = false; this.menuRefresh();
  }

  // a friend sent the whole map (you joined after them)
  loadShared(scene, title) {
    if (!scene) return;
    this.select(null);
    const { testMs, ...map } = scene;
    this.world.load(map);
    if (typeof title === 'string') this.title = title.slice(0, 28);
    this.undoStack = []; this.redoStack = [];
    clearTimeout(this._saveTimer); this._saveTimer = setTimeout(() => this.saveNow(), 300);
    this.menuRefresh();
  }

  // a friend's changes
  applyShared(ops, title) {
    const w = this.world, sel = this.selected;
    const touched = new Set([...(ops.set || []), ...(ops.oset || [])].map((d) => d.u).concat(ops.del || [], ops.odel || []));
    const mine = sel ? (sel.kind === 'multi' ? sel.members : sel.kind === 'pathEnd' ? sel.owners : [sel]) : [];
    if (mine.some((x) => touched.has(x?.u)) || (ops.mk && mine.some((x) => x && x.kind in ops.mk))) this.select(null);
    const byU = new Map(w.items.filter((x) => x.u).map((x) => [x.u, x]));
    for (const u of [...(ops.del || []), ...(ops.odel || [])]) { const it = byU.get(u); if (it) w.remove(it); }
    for (const d of ops.set || []) {
      const it = byU.get(d.u);
      if (it && it.kind === 'shape' && it.t === d.t) w.updateShape(it, d);
      else { if (it) w.remove(it); w.addShape(d); }
    }
    for (const d of ops.oset || []) {
      const it = byU.get(d.u);
      if (it) { it.entity.object.position.fromArray(d.p || [0, 0, 0]); it.g = Number.isInteger(d.g) ? d.g : null; }
      else w.addOrb(d);
    }
    for (const [k, d] of Object.entries(ops.mk || {})) {
      if (d) w.setMarker(k, d);
      else if (w.markers[k]) w.remove(w.markers[k]);
    }
    if (typeof title === 'string') this.title = title.slice(0, 28);
    for (const snap of [...this.undoStack, ...this.redoStack]) patchMap(snap, ops);
    clearTimeout(this._saveTimer); this._saveTimer = setTimeout(() => this.saveNow(), 300);
    if (this.selected && this.gizmo) this.rebuildGizmo();
    this.menuRefresh();
  }

  // the owner: share this map, so friends can be invited to it
  // fid: the friend it's for (the server checks they have room for another map before it makes the crew)
  async makeCrew(fid) {
    this.saveNow();
    const c = await getFriends(this.engine).rpc('crew_create', { p_title: this.title.trim(), p_scene: this.world.serialize(), p_published: this.draft.publishedId || null, p_invite: fid });
    this.draft.crewId = c.id; this.saveNow();
    this.crew = new Crew(this, c);
    this.crew.onChange = () => this.menuRefresh();
    this.crew.start();
    this.crew.dirty = true; this.crew.saveServer();   // what you have here is the map
  }

  async inviteFriend(fid) {
    if (this.inviting || this.crewEditor) return;
    this.inviting = fid; this.inviteError = null; this.menuRefresh();
    try {
      if (!this.crew) await this.makeCrew(fid);
      const r = await getFriends(this.engine).rpc('crew_invite', { p_map: this.crew.id, p_target: fid });
      this.crew.invited.add(fid);
      const name = getFriends(this.engine).friend(fid)?.name || 'them';
      this.info(r === 'member' ? `${name} is already in your crew` : `Invited ${name}`, '#5fe0a0', 2500);
    } catch (err) {
      this.inviteError = { fid, text: /Maximum Maps/.test(err.message) ? err.message : `Couldn't invite: ${err.message}` };   // shown on their row
    }
    this.inviting = null; this.menuRefresh();
  }

  async leaveCrew() {
    if (!this.crewEditor || this.leavingCrew) return;
    this.leavingCrew = true; this.menuRefresh();
    try {
      await getFriends(this.engine).rpc('crew_leave', { p_map: this.crew.id });
      this.crew.stop({ save: false });
      window.canopyOpenBrowser = 'mine';
      this.go(SCENES.menu);
    } catch (err) {
      this.info(`Couldn't leave: ${err.message}`, RED, 4000);
      this.leavingCrew = false; this.menuRefresh();
    }
  }

  // ------------------------------------------------------------------ where things are
  headPos() { return this.player.headPosition(); }
  lookDir() {
    return new THREE.Vector3(0, 0, -1).applyQuaternion(this.player.headQuat);
  }
  // a spot in front of you to put new things
  spawnSpot(dist = 1.2) {
    const d = this.lookDir(); d.y = Math.max(-0.5, Math.min(0.3, d.y)); d.normalize();
    const p = this.headPos().addScaledVector(d, dist * this.rigScale);
    if (this.snap) p.set(snapTo(p.x, GRID), snapTo(p.y, GRID), snapTo(p.z, GRID));
    return p;
  }

  // controller index (as the renderer numbers them) for hand i (0 left, 1 right)
  controllerFor(i) {
    const grip = this.player.gripFor(i);
    if (!grip) return null;
    const k = this.player.grips.indexOf(grip);
    if (k < 0) return null;
    return { grip, ray: this.engine.renderer.xr.getController(k), gp: grip.userData.source?.gamepad || null };
  }

  // tracking-space point -> world (the rig's transform and size)
  toWorld(local, s = this.rigScale) {
    const rig = this.player.object;
    return local.clone().multiplyScalar(s).applyQuaternion(rig.quaternion).add(rig.position);
  }

  // world laser for hand i: { origin, dir }
  laserRay(i) {
    if (!this.player.vr) {
      if (i !== 1) return null;
      return { origin: this.headPos(), dir: this.lookDir() };
    }
    const c = this.controllerFor(i);
    if (!c?.ray || !c.grip.userData.source) return null;
    const rig = this.player.object;
    return {
      origin: this.toWorld(c.ray.position),
      dir: new THREE.Vector3(0, 0, -1).applyQuaternion(c.ray.quaternion).applyQuaternion(rig.quaternion).normalize(),
    };
  }

  // ------------------------------------------------------------------ frame
  update(dt) {
    if (!this.inited) { const pl = findComp(this.scene, 'GorillaPlayer'); if (pl && !pl._started) return; this.init(); }
    if (!this.player) return;
    this.t += dt;
    const p = this.player, vr = p.vr;
    this.world.ghostRatio = vr && p.playerScale > 0 && this.normalScale > 0 ? this.normalScale / p.playerScale : 1;
    this.world.animate(this.t);
    this.popup?.update(getFriends(this.engine));
    if (this.crew && !this.crew.stopped) getMod(this.engine).tick(dt);
    this.updateHighlights();
    const input = this.engine.input;

    // menu (Y on the left controller, Tab on desktop) and undo (X / Z)
    const left = vr ? this.controllerFor(0)?.gp : null;
    const yNow = !!left?.buttons?.[5]?.pressed, xNow = !!left?.buttons?.[4]?.pressed;
    const menuPressed = (yNow && !this._y) || input.getKeyDown('Tab') || input.getKeyDown('KeyM');
    const undoPressed = (xNow && !this._x) || input.getKeyDown('KeyZ');
    const redoPressed = input.getKeyDown('KeyY');
    this._y = yNow; this._x = xNow;

    if (this.mode === 'test') {
      if (menuPressed) this.toggleMenu('test');
      this.clock.update();
      this.hud.set(this.menu ? null : this.clock.hudText() || (this.msg?.until > performance.now() ? this.msg : null));
      this.updateMenuPose();
      this.updateLasers(true);
      return;
    }

    if (menuPressed) this.toggleMenu();
    if (undoPressed) this.undo();
    if (redoPressed) this.redo();
    if (!vr) this.flyDesktop(dt, input);
    else this.flyVR(dt);
    this.updateMenuPose();
    this.updateLasers(false);
    this.updateGizmo();
    this.hud.set(!this.menu && this.msg?.until > performance.now() ? this.msg : null);   // the menu shows its own state
    if (input.getKeyDown('Delete') || input.getKeyDown('Backspace')) this.deleteSelected();
  }

  lateUpdate() { if (!this.world) return; if (this.mode === 'test') this.world.move(); else this.world.stopMoving(); }

  // ------------------------------------------------------------------ flying
  flyDesktop(dt, input) {
    const p = this.player;
    const fwd = this.lookDir(), right = new THREE.Vector3().crossVectors(fwd, UP).normalize();
    const move = new THREE.Vector3()
      .addScaledVector(fwd, input.axis('KeyS', 'KeyW'))
      .addScaledVector(right, input.axis('KeyA', 'KeyD'))
      .addScaledVector(UP, (input.getKey('Space') ? 1 : 0) - (input.getKey('KeyC') || input.getKey('ControlLeft') ? 1 : 0));
    if (move.lengthSq() > 1) move.normalize();
    const fast = input.getKey('ShiftLeft') || input.getKey('ShiftRight') ? 3 : 1;
    p.object.position.addScaledVector(move, this.flySpeed * fast * dt);
  }

  flyVR() {
    const p = this.player, rig = p.object;
    const held = [0, 1].map((i) => {
      const c = this.controllerFor(i);
      const v = c?.gp?.buttons?.[1]?.value ?? 0;
      this.gripOn[i] = this.gripOn[i] ? v > 0.35 : v > 0.6;
      return this.gripOn[i] && c?.grip.userData.source ? c.grip.position.clone() : null;
    });
    // a hand that is dragging a gizmo or holding the camera isn't flying
    for (let i = 0; i < 2; i++) if (this.drag?.hand === i || p.cameraHeld?.[i]) held[i] = null;
    const s = p.playerScale;
    if (held[0] && held[1]) {
      const mid = held[0].clone().add(held[1]).multiplyScalar(0.5);
      const d = Math.max(0.02, held[0].distanceTo(held[1]));
      if (!this.two) { this.two = { s0: s, d0: d, anchor: this.toWorld(mid, s) }; this.one = null; }
      // pinch (hands together) = grow, pull apart = shrink
      const ns = THREE.MathUtils.clamp(this.two.s0 * this.two.d0 / d, this.minSize, this.maxSize);
      p.playerScale = ns;
      rig.position.copy(this.two.anchor).sub(mid.multiplyScalar(ns).applyQuaternion(rig.quaternion));
    } else if (held[0] || held[1]) {
      const i = held[0] ? 0 : 1;
      if (!this.one || this.one.i !== i) { this.one = { i, anchor: this.toWorld(held[i], s) }; }
      this.two = null;
      rig.position.copy(this.one.anchor).sub(held[i].clone().multiplyScalar(s).applyQuaternion(rig.quaternion));
    } else { this.one = null; this.two = null; }
  }

  // ------------------------------------------------------------------ menu
  toggleMenu(page = this.lastPage || 'build') {
    if (this.menu) { this.closeMenu(); return; }
    this.handsOnTop();
    const p = this.player, s = this.rigScale;
    const e = this.scene.createEntity('Maker Menu');
    const menu = e.addComponent(MakerMenu, { accent: YELLOW });
    menu.maker = this;
    menu.page = page;
    this.menu = menu;
    if (this.gizmo) this.gizmo.visible = false;
    // place it in front of your head, kept relative to the rig (so it comes along when you fly)
    const look = this.lookDir(); look.y = 0;
    if (look.lengthSq() < 1e-6) look.set(0, 0, -1);
    look.normalize();
    const world = this.headPos().addScaledVector(look, 0.55 * s).addScaledVector(UP, -0.12 * s);
    const rig = p.object, inv = rig.quaternion.clone().invert();
    this.menuLocal = world.sub(rig.position).applyQuaternion(inv).divideScalar(s);
    this.menuYaw = Math.atan2(-look.x, -look.z) - new THREE.Euler().setFromQuaternion(rig.quaternion, 'YXZ').y;
    this.menuTilt = vrTilt(p.vr);
    this.updateMenuPose();
    menu.layout(); menu.draw();
  }

  closeMenu() {
    if (!this.menu) return;
    const e = this.menu.entity;
    if (TABBED.has(this.menu.page)) this.lastPage = this.menu.page;
    this.menu = null;
    if (this.gizmo) this.gizmo.visible = !!this.selected && this.mode === 'edit';
    if (e.scene) this.scene.destroy(e);
    this.player.uiFirstPerson = false;
  }

  // your hands (the avatar) draw after the menu, so they show in front of it
  handsOnTop() {
    const av = findComp(this.scene, 'GorillaAvatar');
    av?.entity.object.traverse((o) => { if (o.isMesh) o.renderOrder = 1000; });
  }

  updateMenuPose() {
    if (!this.menu) return;
    const p = this.player, s = this.rigScale, rig = p.object, o = this.menu.entity.object;
    o.position.copy(this.toWorld(this.menuLocal, s));
    o.quaternion.copy(rig.quaternion).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(this.menuTilt, this.menuYaw, 0, 'YXZ')));
    o.scale.setScalar(s);
    if (!p.vr) {
      // desktop: keep it in front of the view
      const look = this.lookDir();
      o.position.copy(this.headPos().addScaledVector(look, 0.55));
      o.quaternion.copy(p.headQuat);
      o.scale.setScalar(1);
    }
  }

  // colour picked on the spectrum / greys (dragged: start = first touch)
  menuDrag(e, x, y, start) {
    if (e.clear) {
      if (e.disabled) return;
      const [, ry, , rh] = e.rect;
      this.setOpacity(1 - THREE.MathUtils.clamp((y - ry - 3) / (rh - 6), 0, 1), start);
      return;
    }
    if (e.slider) {
      const [rx, , rw] = e.rect;
      this.setSpeed(MOVE_MIN + THREE.MathUtils.clamp((x - rx) / rw, 0, 1) * (MOVE_MAX - MOVE_MIN), start);
      return;
    }
    if (!e.spectrum && !e.greys) return;
    const [rx, ry, rw, rh] = e.rect;
    const u = THREE.MathUtils.clamp((x - rx) / rw, 0, 1), v = THREE.MathUtils.clamp((y - ry) / rh, 0, 1);
    const c = e.greys ? greyAt(v) : spectrumAt(u, v);
    this.pick = { id: e.id, u, v, color: c };
    this.paint(c, start);
  }

  // use a colour: for new shapes and on the selected shape; it goes to the front of Recent
  paint(c, start) {
    if (this.selShapes.length) {
      if (start) this.pushUndo();
      for (const x of this.selShapes) this.world.setColor(x, c);
      clearTimeout(this._paintSave);
      this._paintSave = setTimeout(() => this.saveDraft(), 400);
    }
    this.color = c;
    if (start || this.recent[0] !== this._dragColor) this.recent = [c, ...this.recent.filter((x) => x !== c)].slice(0, 5);
    else this.recent = [c, ...this.recent.slice(1).filter((x) => x !== c)].slice(0, 5);   // still dragging: replace the one this drag added
    this._dragColor = c;
    clearTimeout(this._recentSave);
    this._recentSave = setTimeout(() => { try { localStorage.setItem(RECENT_KEY, JSON.stringify(this.recent)); } catch { /* ignore */ } }, 300);
  }

  menuPress(e, menu) {
    const id = e.id;
    if (id.startsWith('add:')) this.addShape(id.slice(4));
    else if (id.startsWith('mark:')) this.placeMarker(id.slice(5));
    else if (id.startsWith('tool:')) { this.tool = id.slice(5); this.rebuildGizmo(); }
    else if (id === 'snap') this.snap = !this.snap;
    else if (id.startsWith('recent:')) this.paint(e.color, true);
    else if (id.startsWith('color:')) {
      this.color = e.color;
      if (this.selShapes.length) { this.pushUndo(); for (const x of this.selShapes) this.world.setColor(x, e.color); this.saveDraft(); }
    }
    else if (id === 'undo') this.undo();
    else if (id === 'redo') this.redo();
    else if (id.startsWith('mat:')) this.setMaterial(id.slice(4));
    else if (id.startsWith('tex:')) this.setTexture(id.slice(4));
    else if (id === 'clearorbs') this.clearOrbs();
    else if (id === 'unboard') { const b = this.world.markers.board; if (b) { if (this.selected === b) this.select(null); this.pushUndo(); this.world.remove(b); this.saveDraft(); this.info('Leaderboard removed', LIGHT); } }
    else if (id === 'copy') this.duplicate();
    else if (id === 'group') this.toggleGroup();
    else if (id === 'motion:toggle') this.toggleMotion();
    else if (id === 'motion:pick') this.pickPathEnd();
    else if (id === 'motion:flip') this.flipMotion();
    else if (id === 'speed:-') this.setSpeed((this.moveSpeed || MOVE_DEFAULT) - 0.5, true);
    else if (id === 'speed:+') this.setSpeed((this.moveSpeed || MOVE_DEFAULT) + 0.5, true);
    else if (id.startsWith('speedset:')) this.setSpeed(e.preset, true);
    else if (id === 'delete') this.deleteSelected();
    else if (id === 'test') this.startTest();
    else if (id === 'invitepage') { menu.page = 'invite'; this.inviteError = null; menu.ipage = 0; getFriends(this.engine).poll(); }
    else if (id.startsWith('invite:')) this.inviteFriend(e.fid);
    else if (id === 'iprev' || id === 'inext') menu.ipage = Math.max(0, (menu.ipage || 0) + (id === 'inext' ? 1 : -1));
    else if (id === 'leavecrew') menu.page = 'confirm-leave';
    else if (id === 'reallyleave') this.leaveCrew();
    else if (id === 'stoptest') this.stopTest();
    else if (id === 'respawn') this.clock?.respawn();
    else if (id.startsWith('tab:')) menu.page = id.slice(4);
    else if (id === 'rename') { menu.page = 'publish'; this.publishError = null; }
    else if (id === 'publishpage') { if (this.mode === 'test') this.stopTest(true); menu = this.menu; if (menu) menu.page = 'publish'; this.publishError = null; }
    else if (id === 'back') menu.page = 'map';
    else if (id === 'newmap' || id === 'reallynew') this.startOver(menu);
    else if (id === 'save') {
      const ok = this.saveNow();
      this.info(ok ? `Saved on this ${DEVICE}` : "Couldn't save: storage is full", ok ? '#5fe0a0' : RED, 2000);
      menu.savedAt = ok ? performance.now() : 0;
    }
    else if (id === 'exit' || id === 'mymaps') { window.canopyOpenBrowser = 'mine'; this.go(SCENES.menu); }
    else if (id === 'keep') menu.page = 'build';
    else if (id === 'playit' && this.publishedId) { pickMap({ id: this.publishedId, title: this.title, author: this.engine.profile.name }); this.go(SCENES.play); }
    else if (e.key !== undefined) { if (this.title.length < 28 && !(e.key === ' ' && (!this.title || this.title.endsWith(' ')))) this.title += e.key; this.saveDraft(); }
    else if (id === 'del') { this.title = this.title.slice(0, -1); this.saveDraft(); }
    else if (id === 'shift') menu.shift = !menu.shift;
    else if (id === 'dopublish') this.publish();
    if (this.menu) { this.menu.layout(); this.menu.draw(); }
  }

  // a new, blank map (the one you were on stays saved on this device)
  startOver(menu) {
    if (this.crew) { window.canopyMakerOpen = { mode: 'new' }; this.go(SCENES.create); return; }
    this.saveNow();
    this.openMap(LocalMaps.blank());
    const sp = this.world.markers.spawn?.entity.object.position;
    if (sp) this.player.teleport(sp.clone().add(new THREE.Vector3(0, 0.6, 3)), 0);
    menu.page = 'build';
    this.info('New map', LIGHT, 1500);
  }

  go(path) {
    if (this.leaving) return;
    this.leaving = true;
    this.saveNow();
    setTimeout(() => this.engine.loadScene(path, { title: path === SCENES.create ? 'Map maker' : '' }).catch((err) => { this.leaving = false; console.error(err.message); }), 150);
  }

  // ------------------------------------------------------------------ editing
  addShape(t) {
    this.pushUndo();
    const s = Math.max(0.25, this.snap ? snapTo(this.rigScale, GRID) : this.rigScale);
    const it = this.world.addShape({ t, p: this.spawnSpot(1.4).toArray(), q: [0, 0, 0, 1], s: [s, s, s], c: this.color, tx: this.tex });
    this.select(it);
    this.saveDraft();
  }

  placeMarker(kind) {
    if (kind === 'orb') { this.placeOrb(); return; }
    this.pushUndo();
    const pos = this.spawnSpot(kind === 'spawn' ? 1.2 : kind === 'board' ? 2.2 : 1.6);
    const old = this.world.markers[kind];
    const d = kind === 'spawn' || kind === 'board' ? { p: pos.toArray(), yaw: Math.atan2(-this.lookDir().x, -this.lookDir().z) } : { p: pos.toArray(), r: old ? old.entity.object.scale.x : 0.6 };
    const it = this.world.setMarker(kind, d);
    this.select(it);
    this.saveDraft();
    this.info({ spawn: 'SPAWN POINT PLACED', start: 'START ORB PLACED', end: 'FINISH ORB PLACED', board: 'LEADERBOARD PLACED' }[kind], '#a7f070');
  }

  placeOrb() {
    this.pushUndo();
    const it = this.world.addOrb({ p: this.spawnSpot(1.4).toArray() });
    this.select(it);
    this.saveDraft();
    this.info(`ORB PLACED (${this.world.orbs.length})`, ORB_COLOR);
  }

  clearOrbs() {
    const orbs = this.world.orbs;
    if (!orbs.length) return;
    this.pushUndo();
    if (orbs.includes(this.selected) || this.selected?.members?.some((x) => orbs.includes(x))) this.select(null);
    for (const o of orbs) this.world.remove(o);
    this.saveDraft();
    this.info('Orbs cleared  ·  undo brings them back', LIGHT);
  }

  // use a texture: for new blocks and on the selected ones
  setTexture(k) {
    this.tex = k;
    const shapes = this.selShapes.filter((x) => x.tx !== k);
    if (!shapes.length) return;
    this.pushUndo();
    for (const x of shapes) this.world.setTexture(x, k);
    this.saveDraft();
  }

  // the selected block's material (pressing the one it has turns it back to normal)
  setMaterial(k) {
    const shapes = this.selShapes;
    if (!shapes.length) return;
    this.pushUndo();
    const m = shapes.every((x) => x.m === k) ? null : k;
    for (const x of shapes) this.world.setMaterial(x, m);
    this.saveDraft();
    this.info(m ? `${MATERIALS[m].label.toUpperCase()} BLOCK` : 'NORMAL BLOCK', m ? MATERIALS[m].tint : LIGHT, 1200);
  }

  duplicate() {
    const it = this.selected;
    if (it?.kind === 'multi') { this.duplicateMany(it); return; }
    if (it?.kind !== 'shape') return;
    this.pushUndo();
    const o = it.entity.object;
    const off = new THREE.Vector3(0, Math.max(GRID, o.scale.y), 0);
    const copy = this.world.addShape({ t: it.t, p: o.position.clone().add(off).toArray(), q: o.quaternion.toArray(), s: o.scale.toArray(), c: it.c, tx: it.tx, m: it.m, o: it.o, mv: it.mv?.toArray(), sp: it.sp });
    this.select(copy);
    this.saveDraft();
  }

  deleteSelected() {
    if (!this.selected) return;
    if (this.selected.kind === 'pathEnd') { this.toggleMotion(false); return; }   // deleting the end point: it stops moving
    this.pushUndo();
    const it = this.selected;
    this.select(null);
    for (const x of it.kind === 'multi' ? it.members : [it]) this.world.remove(x);
    this.saveDraft();
  }

  // ------------------------------------------------------------------ many at once, and groups
  // A multi-selection moves, turns and resizes around its middle (a pivot); each block keeps where it
  // sits relative to that pivot. Blocks and orbs that share a group number select as one.
  get selShapes() {
    const it = this.selected;
    return !it ? [] : it.kind === 'multi' ? it.members.filter((x) => x.kind === 'shape') : it.kind === 'shape' ? [it] : it.kind === 'pathEnd' ? it.owners : [];
  }

  get selOpacity() { return this.selShapes[0]?.o ?? 1; }

  setOpacity(v, start = true) {
    const shapes = this.selShapes;
    if (!shapes.length) return;
    const o = Math.min(1, Math.max(0, Math.round(v * 20) / 20));
    if (shapes.every((x) => x.o === o)) return;
    if (start) this.pushUndo();
    for (const x of shapes) this.world.setOpacity(x, o);
    clearTimeout(this._clearSave);
    this._clearSave = setTimeout(() => this.saveDraft(), 300);
  }

  // ------------------------------------------------------------------ moving blocks
  // What the Motion tab works on: the selected blocks (a group moves together, so they share one path).
  get moveShapes() { return this.selShapes; }
  get moveSpeed() { return this.moveShapes.find((x) => x.mv)?.sp || null; }

  toggleMotion(on = !this.moveShapes.some((x) => x.mv)) {
    const shapes = this.moveShapes;
    if (!shapes.length) return;
    this.pushUndo();
    if (on) {
      // to start with: 3 m (or a bit more than its size) the way you're looking, along the nearest flat axis
      const box = new THREE.Box3();
      this.world.root.object.updateMatrixWorld(true);
      for (const x of shapes) box.expandByObject(x.entity.object);
      const size = box.getSize(new THREE.Vector3()), f = this.lookDir();
      const ax = Math.abs(f.x) > Math.abs(f.z) ? 'x' : 'z', mv = new THREE.Vector3();
      mv[ax] = (Math.sign(f[ax]) || 1) * Math.max(3, Math.ceil((size[ax] + 1) / GRID) * GRID);
      for (const x of shapes) this.world.setMotion(x, mv, this.moveSpeed || MOVE_DEFAULT);
      this.select(this.makeEnd(shapes[0]));
      this.info('MOVING BLOCK  ·  drag the see-through copy to where it goes', '#ffd24a', 2600);
    } else {
      const sel = this.selected;
      for (const x of shapes) this.world.setMotion(x, null);
      if (sel?.kind === 'pathEnd') this.select(shapes.length > 1 ? this.makeMulti(shapes, shapes[0].g != null && shapes.every((x) => x.g === shapes[0].g) ? shapes[0].g : null) : shapes[0]);
      this.info('IT STAYS PUT NOW', LIGHT, 1400);
    }
    this.saveDraft();
  }

  setSpeed(v, start = true) {
    const shapes = this.moveShapes.filter((x) => x.mv);
    if (!shapes.length) return;
    const sp = clampSpeed(v);
    if (shapes.every((x) => x.sp === sp)) return;
    if (start) this.pushUndo();
    for (const x of shapes) x.sp = sp;
    clearTimeout(this._speedSave);
    this._speedSave = setTimeout(() => this.saveDraft(), 300);
    if (this.menu) { this.menu.layout(); this.menu.draw(); }
  }

  // the block goes to its end point, and its start point is where the end was
  flipMotion() {
    const shapes = this.moveShapes.filter((x) => x.mv);
    if (!shapes.length) return;
    this.pushUndo();
    for (const x of shapes) { x.entity.object.position.add(x.mv); this.world.setMotion(x, x.mv.clone().negate()); }
    if (this.selected?.kind === 'pathEnd') this.select(this.makeEnd(shapes[0]));
    else if (this.selected?.kind === 'multi') this.select(this.makeMulti(this.selected.members, this.selected.g));
    this.saveDraft();
  }

  pickPathEnd() {
    const s = this.selected;
    if (s?.kind === 'pathEnd') { const sh = s.owners; this.select(sh.length > 1 ? this.makeMulti(sh, sh[0].g != null && sh.every((x) => x.g === sh[0].g) ? sh[0].g : null) : sh[0]); return; }
    const first = this.moveShapes.find((x) => x.mv);
    if (first) this.select(this.makeEnd(first));
  }

  // The end point, selected: one pivot for every block that moves together (they share the path).
  makeEnd(owner) {
    const s = this.selected;
    if (s?.kind === 'pathEnd' && s.owners.includes(owner)) return s;
    let owners = s?.kind === 'multi' && s.members.includes(owner) ? s.members : owner.g != null ? this.groupMembers(owner.g) : [owner];
    owners = owners.filter((x) => x.kind === 'shape' && x.mv);
    if (!owners.includes(owner)) owners = [owner];
    const box = new THREE.Box3();
    this.world.root.object.updateMatrixWorld(true);
    for (const x of owners) box.expandByObject(x.entity.object);
    const base = box.getCenter(new THREE.Vector3()), pivot = new THREE.Object3D();
    pivot.position.copy(base).add(owner.mv);
    return { kind: 'pathEnd', owners, base, entity: { object: pivot }, pick: [] };
  }

  applyEnd(it) {
    const mv = it.entity.object.position.clone().sub(it.base);
    for (const x of it.owners) this.world.setMotion(x, mv, x.sp);
  }

  groupMembers(g) { return this.world.items.filter((x) => x.g === g && (x.kind === 'shape' || x.kind === 'orb')); }
  nextGroupId() { return this.world.items.reduce((n, x) => (x.g != null ? Math.max(n, x.g + 1) : n), 1); }

  makeMulti(items, g = null) {
    const pivot = new THREE.Object3D(), box = new THREE.Box3();
    this.world.root.object.updateMatrixWorld(true);
    for (const x of items) box.expandByObject(x.kind === 'orb' ? x.pick[0] : x.entity.object);
    box.getCenter(pivot.position);
    pivot.updateMatrix();
    const inv = pivot.matrix.clone().invert();
    const rel = items.map((x) => { const o = x.entity.object; o.updateMatrix(); return inv.clone().multiply(o.matrix); });
    return { kind: 'multi', members: items, g, entity: { object: pivot }, rel, pick: [] };
  }

  // after the pivot moved: put every member where it belongs
  applyMulti(it) {
    const P = it.entity.object, M = new THREE.Matrix4(), pos = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3();
    P.updateMatrix();
    it.members.forEach((x, i) => {
      M.multiplyMatrices(P.matrix, it.rel[i]).decompose(pos, q, sc);
      const o = x.entity.object;
      o.position.copy(pos);
      if (x.kind === 'shape') { o.quaternion.copy(q); o.scale.copy(sc); }
    });
  }

  // what clicking an item selects: its group, or the multi-selection it's part of
  targetFor(item) {
    if (item.kind === 'pathGhost') return this.makeEnd(item.owner);
    const s = this.selected;
    if (s?.kind === 'multi' && s.members.includes(item)) return s;
    if (item.g != null && (item.kind === 'shape' || item.kind === 'orb')) {
      const ms = this.groupMembers(item.g);
      if (ms.length > 1) return this.makeMulti(ms, item.g);
    }
    return item;
  }

  addToSweep(item) {
    if (item.kind !== 'shape' && item.kind !== 'orb') return;
    for (const x of item.g != null ? this.groupMembers(item.g) : [item]) if (!this.sweep.items.includes(x)) { this.sweep.items.push(x); beep(700 + Math.min(600, this.sweep.items.length * 25), 0.03, 0.05, 'sine'); }
  }

  finishSweep() {
    const items = this.sweep?.items || [];
    this.sweep = null;
    if (!items.length) return;
    if (items.length === 1) { this.select(items[0]); return; }
    const gs = new Set(items.map((x) => x.g));
    const g = gs.size === 1 && items[0].g != null ? items[0].g : null;
    this.select(this.makeMulti(items, g));
    this.info(`${items.length} SELECTED${g == null ? '  ·  Group them in the menu' : ''}`, '#a7f070', 1600);
  }

  toggleGroup() {
    const it = this.selected;
    if (it?.kind !== 'multi') return;
    this.pushUndo();
    if (it.g != null) { for (const x of it.members) x.g = null; it.g = null; this.info('UNGROUPED', LIGHT, 1200); }
    else { const g = this.nextGroupId(); for (const x of it.members) x.g = g; it.g = g; this.info(`GROUPED ${it.members.length}`, '#a7f070', 1200); }
    this.saveDraft();
    if (this.menu) { this.menu.layout(); this.menu.draw(); }
  }

  duplicateMany(it) {
    this.pushUndo();
    const box = new THREE.Box3();
    this.world.root.object.updateMatrixWorld(true);
    for (const x of it.members) box.expandByObject(x.kind === 'orb' ? x.pick[0] : x.entity.object);
    const off = new THREE.Vector3(0, Math.max(GRID, Math.ceil((box.max.y - box.min.y) / GRID) * GRID), 0);
    const g = it.g != null ? this.nextGroupId() : null;
    const copies = it.members.map((x) => {
      const o = x.entity.object, p = o.position.clone().add(off).toArray();
      return x.kind === 'orb' ? this.world.addOrb({ p, g }) : this.world.addShape({ t: x.t, p, q: o.quaternion.toArray(), s: o.scale.toArray(), c: x.c, tx: x.tx, m: x.m, o: x.o, g, mv: x.mv?.toArray(), sp: x.sp });
    });
    this.select(this.makeMulti(copies, g));
    this.saveDraft();
  }

  // outlines round everything in a multi-selection (and what a swipe has picked up so far)
  updateHighlights() {
    const sel = this.selected;
    const list = this.mode !== 'edit' ? [] : this.sweep ? this.sweep.items : sel?.kind === 'multi' ? sel.members : sel?.kind === 'pathEnd' ? sel.owners.map((x) => x.fx && { obj: x.fx.end }).filter(Boolean) : [];
    const color = this.sweep ? 0xb59cff : sel?.kind === 'pathEnd' ? 0xffd24a : 0xa7f070;
    this.hl ||= [];
    while (this.hl.length < list.length) {
      const h = new THREE.Box3Helper(new THREE.Box3(), 0xffffff);
      h.material.depthTest = false; h.material.transparent = true; h.material.opacity = 0.9; h.material.toneMapped = false;
      h.renderOrder = 105;
      this.object.add(h);
      this.hl.push(h);
    }
    this.hl.forEach((h, i) => {
      const x = list[i];
      h.visible = !!x;
      if (x) { h.box.setFromObject(x.obj || (x.kind === 'orb' ? x.pick[0] : x.entity.object)); h.material.color.setHex(color); }
    });
  }

  select(it) {
    this.selected = it;
    this.drag = null;
    this.rebuildGizmo();
    if (this.menu) { this.menu.layout(); this.menu.draw(); }
  }

  // ------------------------------------------------------------------ lasers
  makeLasers() {
    this.lasers = [0, 1].map(() => {
      const g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -1)]);
      const line = new THREE.Line(g, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.7, depthWrite: false, toneMapped: false }));
      const dot = new THREE.Mesh(new THREE.SphereGeometry(1, 10, 6), new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false, toneMapped: false }));
      dot.renderOrder = 120;
      line.frustumCulled = false;
      this.object.add(line, dot);
      return { line, dot };
    });
  }

  // what a laser points at: menu button, gizmo handle or map item
  aim(ray) {
    const s = this.rigScale;
    if (this.menu) {
      const hit = this.menu.raycast(ray.origin, ray.dir, 30 * s);
      if (hit) return { type: 'menu', point: hit.point, distance: hit.distance, cx: hit.cx, cy: hit.cy, element: this.menu.elementAt(hit.cx, hit.cy, 2) };
    }
    const rc = new THREE.Raycaster(ray.origin, ray.dir, 0, 300 * Math.max(1, s));
    if (this.gizmo.visible && this.mode === 'edit') {
      this.gizmo.updateMatrixWorld(true);
      const hits = rc.intersectObjects(this.gizmoPicks, false);
      if (hits.length) return { type: 'handle', handle: hits[0].object.userData.handle, point: hits[0].point, distance: hits[0].distance };
    }
    if (this.mode !== 'edit') return null;
    const picks = [];
    for (const it of this.world.items) {
      for (const m of it.pick) { m.userData.item = it; picks.push(m); }
      if (it.fx) for (const m of it.fx.pickItem.pick) { m.userData.item = it.fx.pickItem; picks.push(m); }
    }
    const hits = rc.intersectObjects(picks, false);
    if (hits.length) return { type: 'item', item: hits[0].object.userData.item, point: hits[0].point, distance: hits[0].distance };
    return null;
  }

  updateLasers(testing) {
    const p = this.player, vr = p.vr, input = this.engine.input;
    let menuHover = null;
    for (let i = 0; i < 2; i++) {
      const L = this.lasers[i];
      const ray = testing && !this.menu ? null : this.laserRay(i);
      // trigger
      let down = false;
      if (vr) { const v = this.controllerFor(i)?.gp?.buttons?.[0]?.value ?? 0; down = this.trig[i] ? v > 0.3 : v > 0.6; }
      else if (i === 1) down = input.getMouseButton(0);
      const pressed = down && !this.trig[i], released = !down && this.trig[i];
      this.trig[i] = down;
      if (!ray) { L.line.visible = L.dot.visible = false; if (this.drag?.hand === i) this.endDrag(); if (this.sweep?.hand === i) this.finishSweep(); continue; }
      // dragging on the menu (the colour picker) with this hand's laser
      if (this.laserMenuDrag?.hand === i) {
        if (!down || !this.menu) this.laserMenuDrag = null;
        else {
          const h = this.menu.raycast(ray.origin, ray.dir, 30 * this.rigScale);
          if (h) this.menu._drag(this.laserMenuDrag.element, h.cx, h.cy, false);
          this.showLaser(L, ray, h?.point || null, 0x41a6f6, vr);
          menuHover = this.laserMenuDrag?.element.id || menuHover;
          continue;
        }
      }
      // while dragging, this hand's laser drives the drag
      if (this.drag?.hand === i) {
        if (released) this.endDrag(); else this.updateDrag(ray, i);
        this.showLaser(L, ray, this.drag ? this.drag.lastPoint : null, 0xffcd75, vr);
        continue;
      }
      // swiping: everything the laser passes over while the trigger is held
      if (this.sweep?.hand === i) {
        if (!down) this.finishSweep();
        else {
          const h = this.aim(ray);
          if (h?.type === 'item') this.addToSweep(h.item);
          this.showLaser(L, ray, h?.point || null, 0xb59cff, vr);
          continue;
        }
      }
      const hit = this.aim(ray);
      if (hit?.type === 'menu') menuHover = hit.element?.id || menuHover;
      this.hoverHandle = hit?.type === 'handle' ? hit.handle : this.drag ? this.hoverHandle : null;
      const color = hit?.type === 'menu' ? 0x41a6f6 : hit?.type === 'handle' ? 0xffcd75 : hit?.type === 'item' ? 0xa7f070 : 0xffffff;
      this.showLaser(L, ray, hit?.point || null, color, vr);
      if (!pressed) continue;
      if (hit?.type === 'menu') {
        if (hit.element?.drag) { this.laserMenuDrag = { hand: i, element: hit.element }; this.menu._drag(hit.element, hit.cx, hit.cy, true); }
        else if (hit.element && !hit.element.disabled) this.menu.press(hit.element);
      }
      else if (testing) continue;
      else if (hit?.type === 'handle') this.beginDrag(hit.handle, ray, hit, i);
      else if (hit?.type === 'item') {
        const target = this.targetFor(hit.item);
        if (this.selected !== target) this.select(target);
        // grab the selected thing itself and move it around
        this.beginDrag({ kind: 'free' }, ray, hit, i);
      } else if (!this.menu) { this.select(null); this.sweep = { hand: i, items: [] }; }
    }
    if (this.menu && this.menu.laserHover !== menuHover) { this.menu.laserHover = menuHover; }
    if (!vr) this.lasers[0].line.visible = this.lasers[0].dot.visible = false;
  }

  showLaser(L, ray, point, color, vr) {
    const s = this.rigScale;
    const end = point || ray.origin.clone().addScaledVector(ray.dir, 4 * s);
    L.line.visible = vr;
    if (vr) {
      const pos = L.line.geometry.attributes.position;
      pos.setXYZ(0, ray.origin.x, ray.origin.y, ray.origin.z); pos.setXYZ(1, end.x, end.y, end.z); pos.needsUpdate = true;
      L.line.material.color.setHex(color);
    }
    L.dot.visible = !!point;
    if (point) { L.dot.position.copy(point); L.dot.scale.setScalar(0.008 * Math.max(0.3, point.distanceTo(this.headPos()))); L.dot.material.color.setHex(color); }
  }

  // ------------------------------------------------------------------ gizmo
  makeGizmo() {
    this.gizmo = new THREE.Group();
    this.gizmo.visible = false;
    this.object.add(this.gizmo);
    this.gizmoPicks = [];
  }

  rebuildGizmo() {
    const g = this.gizmo;
    for (const c of [...g.children]) { c.removeFromParent(); c.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); }); }
    this.gizmoPicks = [];
    this.handleMeshes = [];
    const it = this.selected;
    g.visible = !!it && this.mode === 'edit' && !this.menu;
    if (!it) return;
    const mat = (color) => new THREE.MeshBasicMaterial({ color, depthTest: false, depthWrite: false, transparent: true, opacity: 0.95, toneMapped: false });
    const pickMat = new THREE.MeshBasicMaterial({ visible: false });
    const add = (mesh, pick, handle) => {
      mesh.renderOrder = 110;
      pick.userData.handle = handle;
      handle.meshes = [mesh];
      handle.color = mesh.material.color.getHex();
      g.add(mesh, pick);
      this.gizmoPicks.push(pick);
      this.handleMeshes.push(handle);
    };
    const tool = it.kind === 'pathEnd' ? 'move' : it.kind === 'multi' ? this.tool : it.kind === 'orb' ? 'move' : it.kind === 'spawn' || it.kind === 'board' ? (this.tool === 'scale' ? 'move' : this.tool) : it.kind !== 'shape' && this.tool === 'rotate' ? 'move' : this.tool;
    this.gizmoTool = tool;
    if (tool === 'move') {
      AXES.forEach((a, k) => {
        for (const sign of [1]) {
          const grp = new THREE.Group();
          const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.75, 6), mat(AXIS_COLORS[k])); shaft.position.y = 0.375 + 0.12;
          const tip = new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.16, 10), mat(AXIS_COLORS[k])); tip.position.y = 0.95;
          shaft.renderOrder = tip.renderOrder = 110;
          grp.add(shaft, tip);
          const pick = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.95, 6), pickMat); pick.position.y = 0.55;
          const holder = new THREE.Group(); holder.add(grp, pick);
          holder.quaternion.setFromUnitVectors(UP, a.clone().multiplyScalar(sign));
          g.add(holder);
          const handle = { kind: 'axis', axis: k, sign, meshes: [shaft, tip], color: AXIS_COLORS[k] };
          pick.userData.handle = handle;
          this.gizmoPicks.push(pick); this.handleMeshes.push(handle);
        }
      });
      add(new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.12, 0.12), mat(0xffffff)), new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.2), pickMat), { kind: 'free' });
    } else if (tool === 'rotate') {
      const axes = it.kind === 'spawn' || it.kind === 'board' ? [1] : [0, 1, 2];
      for (const k of axes) {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(0.8, 0.016, 6, 64), mat(AXIS_COLORS[k]));
        const pick = new THREE.Mesh(new THREE.TorusGeometry(0.8, 0.08, 6, 32), pickMat);
        const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), AXES[k]);
        ring.quaternion.copy(q); pick.quaternion.copy(q);
        add(ring, pick, { kind: 'ring', axis: k });
      }
    } else if (tool === 'scale') {
      if (it.kind === 'shape') {
        // stretch: a handle on each face, along the shape's own axes
        AXES.forEach((a, k) => {
          for (const sign of [1, -1]) {
            const holder = new THREE.Group();
            const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.6, 6), mat(AXIS_COLORS[k])); shaft.position.y = 0.42;
            const tip = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.11, 0.11), mat(AXIS_COLORS[k])); tip.position.y = 0.75;
            shaft.renderOrder = tip.renderOrder = 110;
            const pick = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.3, 0.2), pickMat); pick.position.y = 0.75;
            holder.add(shaft, tip, pick);
            holder.userData.localAxis = a.clone().multiplyScalar(sign);
            g.add(holder);
            const handle = { kind: 'stretch', axis: k, sign, meshes: [shaft, tip], color: AXIS_COLORS[k], holder };
            pick.userData.handle = handle;
            this.gizmoPicks.push(pick); this.handleMeshes.push(handle);
          }
        });
      }
      add(new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.16, 0.16), mat(0xffffff)), new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.26, 0.26), pickMat), { kind: 'uniform' });
    }
    this.updateGizmo();
  }

  updateGizmo() {
    const it = this.selected, g = this.gizmo;
    if (!it || !g.visible) return;
    const o = it.entity.object;
    g.position.copy(o.position);
    const dist = o.position.distanceTo(this.headPos());
    const k = Math.max(0.12 * this.rigScale, dist * 0.22);
    g.scale.setScalar(k);
    g.quaternion.identity();
    // stretch handles sit on the shape's faces, along its own axes
    for (const h of this.handleMeshes || []) {
      if (h.kind === 'stretch') {
        const axis = h.holder.userData.localAxis.clone().applyQuaternion(o.quaternion);
        h.holder.quaternion.setFromUnitVectors(UP, axis);
        const half = o.scale.getComponent(h.axis) / 2;
        h.holder.position.copy(axis).multiplyScalar(half / k + 0.12 - 0.75);   // the tip just outside the face
      }
      const hot = this.hoverHandle === h || this.drag?.handle === h;
      for (const m of h.meshes) m.material.color.setHex(hot ? 0xffffff : h.color);
    }
  }

  // ------------------------------------------------------------------ dragging
  beginDrag(handle, ray, hit, hand) {
    const it = this.selected;
    if (!it) return;
    const o = it.entity.object;
    this.pushUndo();
    const d = (this.drag = {
      handle, hand, item: it,
      p0: o.position.clone(), q0: o.quaternion.clone(), s0: o.scale.clone(),
      hit0: hit.point.clone(), dist: hit.distance, lastPoint: hit.point.clone(), changed: false,
    });
    if (handle.kind === 'axis') { d.axis = AXES[handle.axis].clone(); d.t0 = lineParam(d.p0, d.axis, ray); }
    else if (handle.kind === 'stretch') { d.axis = AXES[handle.axis].clone().multiplyScalar(handle.sign).applyQuaternion(d.q0); d.t0 = lineParam(d.p0, d.axis, ray); }
    else if (handle.kind === 'ring') { d.axis = AXES[handle.axis].clone(); d.a0 = ringAngle(d.p0, d.axis, ray); }
    else if (handle.kind === 'uniform') { d.axis = UP.clone(); d.t0 = lineParam(d.p0, d.axis, ray); }
    if (d.t0 === null || d.a0 === null) this.drag = null;
  }

  updateDrag(ray, hand) {
    const d = this.drag, it = d.item, o = it.entity.object, h = d.handle;
    const k = this.gizmo.scale.x;
    if (h.kind === 'free') {
      // the thumbstick on this hand pushes it away / pulls it in
      const gp = this.player.vr ? this.controllerFor(hand)?.gp : null;
      const sy = gp?.axes?.[3] ?? 0;
      if (Math.abs(sy) > 0.2) d.dist = Math.max(0.2 * this.rigScale, d.dist * (1 - sy * this.engine.deltaTime * 1.5));
      const point = ray.origin.clone().addScaledVector(ray.dir, d.dist);
      const pos = d.p0.clone().add(point.clone().sub(d.hit0));
      if (this.snap && (it.kind === 'multi' || it.kind === 'pathEnd')) { const m = pos.sub(d.p0); pos.set(snapTo(m.x, GRID), snapTo(m.y, GRID), snapTo(m.z, GRID)).add(d.p0); }   // a group moves in whole grid steps
      else if (this.snap) pos.set(snapTo(pos.x, GRID), snapTo(pos.y, GRID), snapTo(pos.z, GRID));
      o.position.copy(pos);
      d.lastPoint = point;
    } else if (h.kind === 'axis') {
      const t = lineParam(d.p0, d.axis, ray);
      if (t === null) return;
      const pos = d.p0.clone().addScaledVector(d.axis, this.snap && (it.kind === 'multi' || it.kind === 'pathEnd') ? snapTo(t - d.t0, GRID) : t - d.t0);
      if (this.snap && it.kind !== 'multi' && it.kind !== 'pathEnd') pos.setComponent(h.axis, snapTo(pos.getComponent(h.axis), GRID));
      o.position.copy(pos);
      d.lastPoint = d.p0.clone().addScaledVector(d.axis, t);
    } else if (h.kind === 'ring') {
      const a = ringAngle(d.p0, d.axis, ray);
      if (a === null) return;
      let delta = a - d.a0;
      if (this.snap) delta = snapTo(delta, Math.PI / 12);
      o.quaternion.copy(new THREE.Quaternion().setFromAxisAngle(d.axis, delta).multiply(d.q0));
      d.lastPoint = ringPoint(d.p0, d.axis, ray) || d.lastPoint;
    } else if (h.kind === 'stretch') {
      const t = lineParam(d.p0, d.axis, ray);
      if (t === null) return;
      const s0 = d.s0.getComponent(h.axis);
      let size = Math.max(0.05, s0 + (t - d.t0));
      if (this.snap) size = Math.max(GRID, snapTo(size, GRID));
      o.scale.setComponent(h.axis, size);
      o.position.copy(d.p0).addScaledVector(d.axis, (size - s0) / 2);   // the opposite face stays put
      d.lastPoint = d.p0.clone().addScaledVector(d.axis, t);
    } else if (h.kind === 'uniform') {
      const t = lineParam(d.p0, d.axis, ray);
      if (t === null) return;
      let f = Math.exp((t - d.t0) / Math.max(0.3, k));
      if (it.kind !== 'shape') {
        let r = Math.max(0.1, d.s0.x * f);
        if (this.snap) r = Math.max(0.1, snapTo(r, 0.05));
        o.scale.setScalar(r);
        this.world.layoutLabel(it);
      } else {
        if (this.snap) { const base = Math.max(d.s0.x, d.s0.y, d.s0.z); f = Math.max(GRID, snapTo(base * f, GRID)) / base; }
        o.scale.copy(d.s0).multiplyScalar(Math.max(0.01, f));
      }
      d.lastPoint = d.p0.clone().addScaledVector(d.axis, t);
    }
    if (it.kind === 'multi') this.applyMulti(it);
    if (it.kind === 'pathEnd') this.applyEnd(it);
    d.changed = true;
  }

  endDrag() {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    if (!d.changed) { this.undoStack.pop(); if (this._redoKept) this.redoStack = this._redoKept; return; }
    this.saveDraft();
  }

  // ------------------------------------------------------------------ test and publish
  startTest() {
    const miss = this.missing().filter((m) => m !== 'TEST');
    if (miss.length) { this.info(`Place the ${miss[0].toLowerCase()} first`, ORANGE); return; }
    const p = this.player;
    this.closeMenu();
    this.select(null);
    this.editPose = { pos: p.object.position.clone(), scale: p.playerScale };
    this.testSig = this.signature;
    this.mode = 'test';
    this.world.markers.spawn.entity.active = false;
    this.grid.visible = false;
    p.playerScale = this.normalScale;
    p.flyMode = false;
    p.applyRigScale();
    this.clock = new RunClock(this.world, p, (ms, pb, trace) => {
      if (this.signature !== this.testSig) return;
      if (!this.draft.testMs || this.draft.testedSig !== this.testSig || ms < this.draft.testMs) { this.draft.testMs = ms; this.draft.testTrace = trace; }
      this.draft.testedSig = this.testSig;
      this.saveDraft();
      this.clock.message = { text: `Beaten in ${formatTime(ms)}  ·  Y to publish`, color: '#5fe0a0', until: performance.now() + 6000 };
    });
    this.clock.respawn();
    this.clock.message = { text: 'Test run: touch the start orb', color: LIGHT, until: performance.now() + 3000 };
    for (const L of this.lasers) L.line.visible = L.dot.visible = false;
  }

  stopTest(keepMenu = false) {
    if (this.mode !== 'test') return;
    const p = this.player;
    if (!keepMenu) this.closeMenu();
    this.mode = 'edit';
    this.clock = null;
    for (const o of this.world.orbs) o.entity.object.visible = true;
    this.world.markers.spawn.entity.active = true;
    this.grid.visible = true;
    p.flyMode = true;
    p.playerScale = this.editPose?.scale ?? p.playerScale;
    if (this.editPose) p.object.position.copy(this.editPose.pos);
    p.velocity?.set(0, 0, 0);
    this.hud.set(null);
  }

  async publish() {
    const can = this.canPublish();
    if (!can.ok || this.publishing || this.crewEditor) return;
    this.publishing = true;
    this.publishError = null;
    this.menu?.layout(); this.menu?.draw();
    try {
      const p = await ensureProfileOnline(this.engine);
      const scene = { ...this.world.serialize(), testMs: this.draft.testMs };
      for (const x of [...scene.shapes, ...(scene.orbs || [])]) delete x.u;
      const args = { p_player: p.id, p_secret: p.secret, p_title: this.title.trim(), p_scene: scene };
      this.wasUpdate = !!this.editId;
      if (this.editId) args.p_map_id = this.editId;      // republish: the server clears its leaderboard
      else if (this.crew?.owner) args.p_crew = this.crew.id;   // it already counts as one of your 20 maps
      const id = await this.engine.cloud.rpc('publish_map', args);
      this.publishedId = id;
      this.draft.publishedId = id;                       // from now on this saved map republishes
      this.saveNow();
      if (this.crew?.owner) this.engine.cloud.rpc('crew_set_published', { p_id: p.id, p_secret: p.secret, p_map: this.crew.id, p_published: id }).catch((err) => console.warn(err.message));
      // the maker's test run is the first time on the board
      try { await this.engine.cloud.rpc('submit_run', { p_player: p.id, p_secret: p.secret, p_map: id, p_time_ms: Math.round(this.draft.testMs), p_trace: this.draft.testTrace || null }); } catch (err) { console.warn(err.message); }
      if (this.menu) this.menu.page = 'published';
      this.info(this.wasUpdate ? 'Republished' : 'Published', '#5fe0a0', 3000);
    } catch (err) {
      this.publishError = err.message;
    }
    this.publishing = false;
    if (this.menu) { this.menu.layout(); this.menu.draw(); }
  }

  onDetach() {
    clearTimeout(this._saveTimer);
    if (this.world && this.draft && !this.leaving) this.saveNow();
    this.crew?.stop();
    this.popup?.dispose();
    this.hud?.dispose();
    this.gizmo?.removeFromParent();
    for (const L of this.lasers || []) { L.line.removeFromParent(); L.dot.removeFromParent(); }
    if (this.player) { this.player.flyMode = false; this.player.uiCapture = false; this.player.playerScale = this.normalScale ?? this.player.playerScale; }
  }
}

// the menu leans back a little in VR so it's comfortable to poke
function vrTilt(vr) { return vr ? -0.35 : 0; }

// Closest point on the line p0 + axis * t to a ray: returns t (null when they're parallel).
function lineParam(p0, axis, ray) {
  const w = p0.clone().sub(ray.origin);
  const b = axis.dot(ray.dir);
  const den = 1 - b * b;
  if (den < 1e-4) return null;
  return (b * ray.dir.dot(w) - axis.dot(w)) / den;
}
// Where a ray crosses the plane through p0 with this normal.
function ringPoint(p0, axis, ray) {
  const den = ray.dir.dot(axis);
  if (Math.abs(den) < 1e-4) return null;
  const u = p0.clone().sub(ray.origin).dot(axis) / den;
  if (u < 0) return null;
  return ray.origin.clone().addScaledVector(ray.dir, u);
}
// Angle around the axis of that crossing point.
function ringAngle(p0, axis, ray) {
  const pt = ringPoint(p0, axis, ray);
  if (!pt) return null;
  const v = pt.sub(p0);
  const e1 = Math.abs(axis.y) < 0.9 ? new THREE.Vector3().crossVectors(axis, UP).normalize() : new THREE.Vector3(1, 0, 0);
  const e2 = new THREE.Vector3().crossVectors(axis, e1);
  return Math.atan2(v.dot(e2), v.dot(e1));
}
