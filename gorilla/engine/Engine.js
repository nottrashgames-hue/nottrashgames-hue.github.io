// Engine: renderer + scene + input + project scripts. Used by both the editor and the standalone player.
import * as THREE from 'three';
import { Scene } from './Scene.js';
import { Input } from './Input.js';
import { Assets, assetUrl } from './Assets.js';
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
  async loadScene(path) {
    const res = await fetch(assetUrl(path, Date.now()));
    if (!res.ok) throw new Error(`Scene not found: ${path}`);
    const data = await res.json();
    const playing = this.scene.playing;
    this.scene.load(data);
    if (playing) this.scene.startPlay();
    window.dispatchEvent(new CustomEvent('scene-loaded', { detail: { path } }));
  }

  // Advance the game by one frame (only while playing).
  step(dt) {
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
