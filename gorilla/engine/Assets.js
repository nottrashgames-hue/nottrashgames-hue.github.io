// Asset loading with caching. Paths are project-relative, e.g. "assets/models/Thing.glb".
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { PropertyBinding } from 'three';

export function assetUrl(path, version) {
  const url = '/gorilla/project/' + path.split('/').map(encodeURIComponent).join('/');
  return version ? `${url}?v=${version}` : url;
}

export const MODEL_EXT = ['.glb', '.gltf'];
export const IMAGE_EXT = ['.png', '.jpg', '.jpeg', '.webp'];
export const AUDIO_EXT = ['.wav', '.mp3', '.ogg'];

const gltfLoader = new GLTFLoader();
const texLoader = new THREE.TextureLoader();
const alphaCache = new Map();   // "path@version" -> Promise<'none' | 'binary' | 'soft'>
const alphaKnown = new Map();   // "path@version" -> result, once known
const gltfCache = new Map();
const versions = new Map();

// GLTFLoader renames nodes ("UpperArm.L" becomes "UpperArmL"); look bones up the same way.
export function sanitizeName(name) { return PropertyBinding.sanitizeNodeName(name); }

// Fetch the file ourselves so broken files get a clear message instead of a parser error.
async function loadModelFile(path) {
  const url = assetUrl(path, versions.get(path));
  const res = await fetch(url);
  if (!res.ok) throw new Error(`file not found (HTTP ${res.status})`);
  const data = await res.arrayBuffer();
  if (data.byteLength === 0) throw new Error('the file is empty (0 bytes). Re-export or re-download it, then import it again.');
  const isGlb = path.toLowerCase().endsWith('.glb');
  const magic = new TextDecoder().decode(new Uint8Array(data, 0, Math.min(4, data.byteLength)));
  if (isGlb && magic !== 'glTF') {
    throw new Error(`this is not a valid .glb file (it starts with "${magic.replace(/[^\x20-\x7e]/g, '?')}" instead of "glTF"). It may be damaged or a different format renamed to .glb.`);
  }
  if (isGlb && data.byteLength >= 12) {
    const declared = new DataView(data).getUint32(8, true);
    if (declared > data.byteLength) throw new Error(`the file is cut off: it says it is ${declared} bytes but only ${data.byteLength} arrived. Re-export or re-download it.`);
  }
  const base = url.slice(0, url.lastIndexOf('/') + 1); // so .gltf files find their .bin / textures
  return gltfLoader.parseAsync(data, base);
}

// Everything loading right now (models, textures, lighting, sky...), so a loading screen can wait for it.
const pendingLoads = new Set();
export const LoadTracker = { started: 0, done: 0, get pending() { return [...pendingLoads]; } };
export function trackLoad(promise, label = 'Loading') {
  const entry = { label };
  LoadTracker.started++;
  const done = () => { pendingLoads.delete(entry); LoadTracker.done++; };
  entry.promise = Promise.resolve(promise).then(done, done);
  pendingLoads.add(entry);
  return promise;
}

export const Assets = {
  // Called by the editor when the project tree changes, so edited files reload.
  setVersion(path, mtime) {
    if (versions.get(path) !== mtime) {
      if (versions.has(path)) gltfCache.delete(path);
      versions.set(path, mtime);
    }
  },

  loadGLTF(path) {
    if (!gltfCache.has(path)) {
      const p = loadModelFile(path).catch((err) => {
        gltfCache.delete(path);
        throw new Error(`Could not load model "${path}": ${err.message || err}`);
      });
      gltfCache.set(path, p);
      trackLoad(p, 'Loading models');
    }
    return gltfCache.get(path);
  },

  // A fresh copy of a model's scene; skinned meshes get their own skeleton.
  async instantiateModel(path) {
    const gltf = await this.loadGLTF(path);
    const root = SkeletonUtils.clone(gltf.scene);
    return { root, gltf };
  },

  version(path) { return versions.get(path); },

  // A new Texture for one user (so each material can have its own tiling/offset).
  // The browser caches the image file itself, so repeated loads are cheap.
  // Textures use the glTF convention (flipY = false); built-in primitives flip their UVs to match.
  // texture.userData.ready resolves once the image has loaded (or failed).
  // Does an image have see-through pixels? 'none', 'binary' (fully clear or fully solid, like
  // leaves: use Cutout) or 'soft' (smooth edges / semi-transparent areas: use Fade).
  imageAlpha(path) {
    const key = `${path}@${versions.get(path) ?? ''}`;
    if (alphaCache.has(key)) return alphaCache.get(key);
    const p = (async () => {
      if (/\.jpe?g$/i.test(path)) return 'none';   // JPG cannot store transparency
      try {
        const img = new Image();
        img.src = assetUrl(path, versions.get(path));
        await img.decode();
        const k = Math.min(1, 256 / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.max(1, Math.round(img.naturalWidth * k)), h = Math.max(1, Math.round(img.naturalHeight * k));
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, w, h);
        const d = ctx.getImageData(0, 0, w, h).data;
        let clear = 0, semi = 0;
        for (let i = 3; i < d.length; i += 4) if (d[i] < 250) { clear++; if (d[i] > 5) semi++; }
        if (clear < w * h * 0.002) return 'none';
        return semi > clear * 0.3 ? 'soft' : 'binary';
      } catch { return 'none'; }
    })();
    alphaCache.set(key, p);
    trackLoad(p, 'Loading textures');
    p.then((v) => alphaKnown.set(key, v));
    return p;
  },
  // The same answer without waiting: undefined until imageAlpha(path) has finished.
  imageAlphaNow(path) { return alphaKnown.get(`${path}@${versions.get(path) ?? ''}`); },

  loadTexture(path, { srgb = true } = {}) {
    let done;
    const ready = new Promise((r) => (done = r));
    const t = texLoader.load(assetUrl(path, versions.get(path)), () => done(true), undefined, () => {
      console.error(`Could not load texture "${path}"`);
      done(false);
    });
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.flipY = false;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    t.userData.ready = ready;
    trackLoad(ready, 'Loading textures');
    t.userData.path = path;
    return t;
  },
};
