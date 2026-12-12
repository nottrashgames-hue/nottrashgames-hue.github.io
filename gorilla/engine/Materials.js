// Material assets (*.mat.json), like Unity's Standard shader materials.
//
// Every user of the same file shares ONE Three.js material, so editing a material updates
// every object that uses it, live. Data format (all optional):
// {
//   "renderMode": "opaque" | "cutout" | "fade" | "transparent",
//   "color": "#ffffff", "opacity": 1, "map": "assets/textures/x.png", "alphaCutoff": 0.5,
//   "metallic": 0, "smoothness": 0.2, "normalMap": "", "normalScale": 1,
//   "emission": "#000000", "emissionIntensity": 1, "emissionMap": "",
//   "tiling": [1, 1], "offset": [0, 0], "doubleSided": false
// }
import * as THREE from 'three';
import { Assets, assetUrl } from './Assets.js';

export const MATERIAL_EXT = ['.mat.json'];
export const RENDER_MODES = ['opaque', 'cutout', 'fade', 'transparent'];

export const DEFAULT_MATERIAL = {
  type: 'Material',
  renderMode: 'opaque',
  color: '#ffffff',
  opacity: 1,
  map: '',
  alphaCutoff: 0.5,
  metallic: 0,
  smoothness: 0.2,
  normalMap: '',
  normalScale: 1,
  emission: '#000000',
  emissionIntensity: 1,
  emissionMap: '',
  tiling: [1, 1],
  offset: [0, 0],
  doubleSided: false,
};

const TEXTURE_SLOTS = [
  // [data key, three.js material key, sRGB?]
  ['map', 'map', true],
  ['normalMap', 'normalMap', false],
  ['emissionMap', 'emissiveMap', true],
];

const entries = new Map(); // path -> { material, data, loaded, ready, textures }
const listeners = new Set();

export const Materials = {
  // The shared material for a .mat.json file. Returned at once; the file loads in the background.
  get(path) {
    let e = entries.get(path);
    if (!e) {
      const material = new THREE.MeshStandardMaterial();
      material.name = materialName(path);
      material.userData.assetPath = path;
      e = { material, data: { ...DEFAULT_MATERIAL }, textures: {}, loaded: false, ready: null };
      entries.set(path, e);
      e.ready = this.reload(path);
    }
    return e.material;
  },

  // Resolves when the file and its textures have loaded.
  async ready(path) {
    this.get(path);
    await entries.get(path).ready;
    await Promise.all(Object.values(entries.get(path).textures).map((t) => t.texture.userData.ready));
  },

  // Current data (a copy is safest to edit; use update() to change it).
  data(path) { this.get(path); return entries.get(path).data; },
  isLoaded(path) { return !!entries.get(path)?.loaded; },

  async reload(path) {
    const e = entries.get(path) || (this.get(path), entries.get(path));
    try {
      const res = await fetch(assetUrl(path, Assets.version(path) || Date.now()), { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      e.data = normalize(await res.json());
      e.loaded = true;
      e.error = null;
    } catch (err) {
      // Unity shows broken materials in magenta; do the same so it's obvious.
      e.error = err.message;
      e.data = { ...DEFAULT_MATERIAL, color: '#ff00ff' };
      console.error(`Could not load material "${path}": ${err.message}`);
    }
    applyMaterial(e.material, e.data, e.textures);
    this.changed(path);
  },

  // Change some fields and apply them right away (the editor saves the file).
  update(path, patch) {
    const e = entries.get(path) || (this.get(path), entries.get(path));
    e.data = normalize({ ...e.data, ...patch });
    applyMaterial(e.material, e.data, e.textures);
    this.changed(path);
  },

  // Re-apply all materials, e.g. after a texture file changed on disk.
  reapplyAll() {
    for (const [path, e] of entries) { applyMaterial(e.material, e.data, e.textures); this.changed(path); }
  },

  // Forget a material (file deleted/renamed). Objects keep the last material until reassigned.
  forget(path) { entries.delete(path); },

  onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  changed(path) { for (const fn of listeners) fn(path); },
};

function materialName(path) {
  return path.split('/').pop().replace(/\.mat\.json$/i, '');
}

function normalize(d) {
  const out = { ...DEFAULT_MATERIAL, ...d };
  if (!RENDER_MODES.includes(out.renderMode)) out.renderMode = 'opaque';
  out.opacity = clamp01(+out.opacity);
  out.alphaCutoff = clamp01(+out.alphaCutoff);
  out.metallic = clamp01(+out.metallic);
  out.smoothness = clamp01(+out.smoothness);
  if (!Array.isArray(out.tiling)) out.tiling = [1, 1];
  if (!Array.isArray(out.offset)) out.offset = [0, 0];
  return out;
}

function clamp01(v) { return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0; }

// Push material data onto a Three.js material (used for assets and for inline renderer materials).
export function applyMaterial(m, d, textures = {}) {
  const mode = d.renderMode;
  const see = mode === 'fade' || mode === 'transparent';
  m.color.set(d.color);
  m.transparent = see;
  m.opacity = see ? d.opacity : 1;
  m.depthWrite = !see;
  m.alphaTest = mode === 'cutout' ? Math.max(0.001, d.alphaCutoff) : 0;
  // With anti-aliasing on, cutout edges are smoothed instead of jagged.
  m.alphaToCoverage = mode === 'cutout';
  // "Transparent" keeps reflections bright like glass; "Fade" fades everything.
  m.premultipliedAlpha = mode === 'transparent';
  m.metalness = d.metallic;
  m.roughness = 1 - d.smoothness;
  m.emissive.set(d.emission);
  m.emissiveIntensity = d.emissionIntensity;
  m.side = d.doubleSided ? THREE.DoubleSide : THREE.FrontSide;
  m.normalScale.set(d.normalScale, d.normalScale);

  for (const [key, slot, srgb] of TEXTURE_SLOTS) {
    const path = d[key];
    const want = path ? `${path}@${Assets.version(path) ?? ''}` : '';
    const have = textures[key];
    if (have?.key !== want) {
      have?.texture.dispose();
      if (path) {
        const texture = Assets.loadTexture(path, { srgb });
        textures[key] = { key: want, texture };
        texture.userData.ready.then(() => { m.needsUpdate = true; });
      } else delete textures[key];
    }
    const t = textures[key]?.texture || null;
    if (t) {
      t.repeat.set(d.tiling[0] ?? 1, d.tiling[1] ?? 1);
      t.offset.set(d.offset[0] ?? 0, d.offset[1] ?? 0);
    }
    m[slot] = t;
  }
  m.needsUpdate = true;
}
