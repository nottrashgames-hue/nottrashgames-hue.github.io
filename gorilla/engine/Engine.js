// Engine: renderer + scene + input + project scripts. Used by both the editor and the standalone player.
import * as THREE from 'three';
import { Scene } from './Scene.js';
import { Input } from './Input.js';
import { Assets, assetUrl, LoadTracker } from './Assets.js';
import { LoadingScreen } from './LoadingScreen.js';
import { Registry } from './Registry.js';
import { Component } from './Component.js';
import { Network } from './Network.js';
import { Cloud, Profile } from './Cloud.js';
import './components/builtins.js';

// Graphics quality presets. "auto" picks one from the GPU. Stored per computer.
export const QUALITY_LEVELS = {
  low:    { label: 'Low',    maxPixelRatio: 1,   renderScale: 0.75, shadows: false, shadowMapSize: 512 },
  medium: { label: 'Medium', maxPixelRatio: 1,   renderScale: 1,    shadows: true,  shadowMapSize: 1024 },
  high:   { label: 'High',   maxPixelRatio: 1.5, renderScale: 1,    shadows: true,  shadowMapSize: 2048 },
  ultra:  { label: 'Ultra',  maxPixelRatio: 2,   renderScale: 1,    shadows: true,  shadowMapSize: 4096 },
};

export class Engine {
  constructor(canvas) {
    this.canvas = canvas;
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.xr.enabled = true;
    this.renderer = renderer;
    this.gpuName = detectGPU(renderer);
    this.setQuality(localStorage.getItem('canopy.quality') || 'auto', { save: false });
    this.scene = new Scene(this);
    this.input = new Input();
    this.input.attach(canvas);
    this.assets = Assets;
    this.paused = false;
    this.deltaTime = 0;
    this.maxDeltaTime = 1 / 20;
    this.shared = {}; // free space for scripts that need to share data
    this.frameCount = 0;
    this.loading = false;           // true while a scene loads (players hold still)
    this.loadingScreen = new LoadingScreen(this);
  }

  // level: 'auto' | 'low' | 'medium' | 'high' | 'ultra'
  setQuality(level, { save = true } = {}) {
    if (!QUALITY_LEVELS[level] && level !== 'auto') level = 'auto';
    this.qualitySetting = level;
    const resolved = level === 'auto' ? autoQuality(this.gpuName) : level;
    this.qualityLevel = resolved;
    this.quality = QUALITY_LEVELS[resolved];
    if (save) localStorage.setItem('canopy.quality', level);
    const r = this.renderer;
    const q = this.quality;
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, q.maxPixelRatio) * q.renderScale);
    if (r.shadowMap.enabled !== q.shadows) {
      r.shadowMap.enabled = q.shadows;
      this.scene?.three.traverse((o) => { for (const m of [].concat(o.material || [])) m.needsUpdate = true; });
    }
    if (this.scene) for (const e of this.scene.entities()) for (const c of e.components) if (c.typeName === 'Light') c.apply();
    this.scene?.lighting.refreshAll();
    // Canvas size depends on the pixel ratio; let the page re-apply its size.
    window.dispatchEvent(new Event('canopy-quality'));
  }

  get playing() { return this.scene.playing; }
  get xrPresenting() { return this.renderer.xr.isPresenting; }

  getMainCamera() {
    let fallback = null;
    for (const e of this.scene.entities()) {
      if (!e.activeInHierarchy) continue;
      const cam = e.getComponent('Camera');
      if (!cam || !cam.enabled) continue;
      if (cam.main) return cam.camera;
      fallback ??= cam.camera;
    }
    return fallback;
  }

  // Peer-to-peer multiplayer (created the first time something uses it).
  get network() { return (this._network ||= new Network(this)); }

  // Online data (Supabase, set up in assets/cloud.json) and this player's saved name and colour.
  get cloud() { return (this._cloud ||= new Cloud()); }
  get profile() { return (this._profile ||= new Profile(this.cloud)); }

  // Replace the current scene with another scene file (e.g. from a menu button).
  // If the game is running, the new scene starts playing straight away.
  // A loading screen covers the view until everything in the new scene has loaded: models,
  // textures, baked lighting, the sky, anything a component reports (loadingStatus), and shaders.
  async loadScene(path, { title = '' } = {}) {
    const token = this.beginLoading(title);
    try {
      const res = await fetch(assetUrl(path, Date.now()));
      if (!res.ok) throw new Error(`Scene not found: ${path}`);
      const data = await res.json();
      const playing = this.scene.playing;
      this.scene.load(data);
      if (playing) this.scene.startPlay();
      window.dispatchEvent(new CustomEvent('scene-loaded', { detail: { path } }));
      if (playing) await this.whenLoaded();
    } finally {
      this.endLoading(token);
    }
  }

  beginLoading(title = '') {
    this.loading = true;
    this._loadToken = (this._loadToken || 0) + 1;
    this._loadFrom = { started: LoadTracker.started, done: LoadTracker.done };
    this.loadingScreen.show(title);
    return this._loadToken;
  }

  endLoading(token = this._loadToken) {
    if (token !== this._loadToken) return;   // a newer load took over
    this.loading = false;
    this.loadingScreen.progress = 1;
    this.loadingScreen.hide();
  }

  // What the scene is still waiting for: [{ label, promise? }]
  loadingList() {
    const out = LoadTracker.pending.map((e) => ({ label: e.label, promise: e.promise }));
    for (const e of this.scene.entities()) {
      for (const c of e.components) {
        const busy = c.loadingStatus;
        if (busy) out.push({ label: typeof busy === 'string' ? busy : 'Loading', promise: typeof busy?.then === 'function' ? busy : null });
        if (c.typeName === 'ModelRenderer' && c.model && !c.root) out.push({ label: 'Loading models', promise: c.ready });
      }
    }
    if (this.scene.physics?.loading) out.push({ label: 'Loading the ground', promise: null });
    return out;
  }

  // Resolves once nothing is loading any more (or after timeoutMs, so a stuck file can't keep you out).
  async whenLoaded({ timeoutMs = 45000 } = {}) {
    const ls = this.loadingScreen, t0 = performance.now();
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const progress = (extra = 0) => {
      const f = this._loadFrom || { started: 0, done: 0 };
      const total = LoadTracker.started - f.started, done = LoadTracker.done - f.done;
      ls.progress = Math.max(ls.progress, Math.min(0.9, (total ? done / total : 0) * 0.9) + extra);
    };
    await this.frames(3);              // components start and begin their own loads
    let quiet = 0;
    while (performance.now() - t0 < timeoutMs) {
      const busy = this.loadingList();
      progress();
      if (!busy.length) {
        if (++quiet >= 3) break;         // still nothing after a few frames: done
        await this.frames(1);
        continue;
      }
      quiet = 0;
      ls.status = busy[0].label;
      const waits = busy.map((b) => b.promise).filter(Boolean);
      await Promise.race([waits.length ? Promise.allSettled(waits) : sleep(100), sleep(250)]);
    }
    if (performance.now() - t0 >= timeoutMs) console.warn('Loading took too long; starting anyway');
    // compile every shader now, not when each thing first comes into view
    ls.status = 'Preparing graphics';
    progress(0.05);
    const cam = this.getMainCamera();
    try { if (cam && this.renderer.compileAsync) await Promise.race([this.renderer.compileAsync(this.scene.three, cam), sleep(10000)]); } catch (err) { console.warn('Shaders:', err.message); }
    // a few frames drawn behind the screen upload textures and draw shadows
    await this.frames(4);
    ls.status = 'Ready';
  }

  // Wait for n more game frames (works in VR, where the page's own frame callbacks stop).
  frames(n) {
    const end = this.frameCount + n, t0 = performance.now();
    return new Promise((r) => { const tick = () => (this.frameCount >= end || performance.now() - t0 > 2000 ? r() : setTimeout(tick, 8)); tick(); });
  }

  // Advance the game by one frame (only while playing).
  step(dt) {
    this.frameCount++;
    this.deltaTime = Math.min(dt, this.maxDeltaTime);
    if (this.scene.playing && !this.paused) this.scene.update(this.deltaTime);
    this.input.endFrame();
  }

  render(camera, width, height) {
    if (!camera) return;
    if (camera.isPerspectiveCamera && height > 0) {
      const aspect = width / height;
      if (Math.abs(camera.aspect - aspect) > 1e-4) { camera.aspect = aspect; camera.updateProjectionMatrix(); }
    }
    this.renderer.render(this.scene.three, camera);
    if (this.loadingScreen.visible) this.loadingScreen.render(camera);
  }

  // ---- project scripts ----
  // Imports every .js file under assets/ and registers each exported Component subclass.
  async loadScripts(files) {
    const results = await Promise.all(files.map((f) => this.loadScript(f.path, f.mtime)));
    return results.flat();
  }

  async loadScript(path, version = Date.now()) {
    try {
      const mod = await import(assetUrl(path, version));
      const names = [];
      for (const [key, value] of Object.entries(mod)) {
        if (typeof value === 'function' && value.prototype instanceof Component) {
          const name = Object.hasOwn(value, 'typeName') ? value.typeName : value.name || key;
          Registry.register(value, name, path);
          names.push(name);
        }
      }
      return names;
    } catch (err) {
      console.error(`Script "${path}" failed to load: ${err.message}`);
      return [];
    }
  }
}

// Flatten the /api/tree result into a list of files.
export function flattenTree(nodes, out = []) {
  for (const n of nodes) {
    if (n.type === 'dir') flattenTree(n.children, out);
    else out.push(n);
  }
  return out;
}

function detectGPU(renderer) {
  try {
    const gl = renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
  } catch { return ''; }
}

// Software renderers get Low; integrated / mobile GPUs get Medium; dedicated GPUs get High.
function autoQuality(gpu) {
  if (/swiftshader|llvmpipe|software|basic render/i.test(gpu)) return 'low';
  if (/intel|uhd|iris|hd graphics|mali|adreno|powervr|apple gpu|vega d+ graphics|radeon(tm) graphics/i.test(gpu)) return 'medium';
  return 'high';
}
