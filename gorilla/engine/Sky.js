// Skybox (scene.settings.sky), like Unity's Lighting > Environment:
//   color     - a solid background color (the original look)
//   gradient  - a procedural sky: top / horizon / ground colors, with a sun disc that follows the
//               scene's Directional Light
//   panorama  - a 360° equirectangular image (.jpg/.png/.webp, or .hdr/.exr for HDR skies)
// "Sky Lighting & Reflections" also uses the sky as scene.environment (ambient light and
// reflections on Standard materials), and the lightmap baker bakes it as sky light.
import * as THREE from 'three';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { EXRLoader } from 'three/addons/loaders/EXRLoader.js';
import { Assets, trackLoad, assetUrl } from './Assets.js';

export const SKY_TYPES = ['color', 'gradient', 'panorama'];
export const SKY_EXT = ['.jpg', '.jpeg', '.png', '.webp', '.hdr', '.exr'];
export const SKY_DEFAULTS = {
  type: 'color',
  color: '#9ccbee',
  topColor: '#3f7fd2',
  horizonColor: '#cfe5f4',
  bottomColor: '#5b6150',
  sunSize: 1.5,             // degrees; 0 = no sun disc
  matchFog: true,           // gradient: fog takes the horizon color so the world blends into the sky
  texture: '',              // panorama image
  rotation: 0,              // degrees, around the vertical axis
  exposure: 1,              // panorama brightness
  environment: false,       // sky lights the scene (ambient + reflections) and is baked as sky light
  environmentIntensity: 1,
};

const D2R = Math.PI / 180;
const BG_W = 1024, BG_H = 512;   // generated gradient background
const ENV_W = 128, ENV_H = 64;   // environment / bake resolution

export class Sky {
  constructor(scene) {
    this.scene = scene;
    this.key = null;
    this._token = 0;
    this.panorama = null;        // loaded panorama texture
    this.panoramaKey = null;
    this.background = null;      // generated gradient DataTexture
    this.envRT = null;           // PMREM of the environment
    this.sunDir = new THREE.Vector3(0, 1, 0);
    this.sunColor = new THREE.Color(0, 0, 0);
    this._sunLight = null;
    this._sunSearch = 0;
    this._dirtyAt = 0;
    // Keep the sun disc on the Directional Light while it is rotated.
    scene.three.onBeforeRender = () => this.tick();
  }

  get settings() { return this.scene.settings.sky; }

  sync() {
    const s = this.settings;
    const three = this.scene.three;
    const rot = s.type === 'panorama' ? s.rotation * D2R : 0;
    three.backgroundRotation.set(0, rot, 0);
    three.environmentRotation.set(0, rot, 0);
    three.backgroundIntensity = s.type === 'panorama' ? s.exposure : 1;
    three.environmentIntensity = s.environmentIntensity;
    const key = JSON.stringify([s.type, s.color, s.topColor, s.horizonColor, s.bottomColor, s.sunSize, s.texture,
      s.texture ? Assets.version(s.texture) : 0, s.environment]);
    if (key === this.key) return Promise.resolve();
    this.key = key;
    return this.rebuild();
  }

  rebuild() { return trackLoad(this._rebuild(), 'Loading the sky'); }

  async _rebuild() {
    const token = ++this._token;
    const s = this.settings;
    const three = this.scene.three;
    if (s.type === 'panorama' && s.texture) {
      const pkey = `${s.texture}@${Assets.version(s.texture) || 0}`;
      let tex = this.panoramaKey === pkey ? this.panorama : null;
      if (!tex) {
        try { tex = await loadPanorama(s.texture); } catch (err) {
          console.warn(`Skybox image "${s.texture}" could not be loaded: ${err.message}`);
        }
      }
      if (token !== this._token) { if (tex && tex !== this.panorama) tex.dispose(); return; }
      if (tex !== this.panorama) { this.panorama?.dispose(); this.panorama = tex; this.panoramaKey = tex ? pkey : null; }
      three.background = tex || new THREE.Color(s.color);
      this.setEnvironment(tex);
    } else if (s.type === 'gradient') {
      this.findSun(true);
      this.drawBackground();
      three.background = this.background;
      const env = this.makeEnvTexture();
      this.setEnvironment(env);
      env.dispose();
    } else {
      three.background = new THREE.Color(s.type === 'panorama' ? '#000000' : s.color);
      const env = this.makeEnvTexture();
      this.setEnvironment(env);
      env.dispose();
    }
    if (s.type !== 'panorama' && this.panorama) { this.panorama.dispose(); this.panorama = null; this.panoramaKey = null; }
    if (s.type !== 'gradient' && this.background) { this.background.dispose(); this.background = null; }
  }

  setEnvironment(equirect) {
    const three = this.scene.three;
    this.envRT?.dispose();
    this.envRT = null;
    three.environment = null;
    const renderer = this.scene.engine?.renderer;
    if (!this.settings.environment || !equirect || !renderer) return;
    const pm = new THREE.PMREMGenerator(renderer);
    this.envRT = pm.fromEquirectangular(equirect);
    pm.dispose();
    three.environment = this.envRT.texture;
  }

  // ---- sun (gradient sky)
  findSun(force = false) {
    if (force || !this._sunLight?.light || !this._sunLight.entity?.activeInHierarchy || --this._sunSearch <= 0) {
      this._sunSearch = 120;
      this._sunLight = null;
      for (const e of this.scene.entities()) {
        if (!e.activeInHierarchy) continue;
        const l = e.components.find((c) => c.typeName === 'Light' && c.enabled && c.type === 'directional' && c.light);
        if (l) { this._sunLight = l; break; }
      }
    }
    const l = this._sunLight;
    if (!l) { this.sunColor.setRGB(0, 0, 0); return; }
    l.light.updateWorldMatrix(true, false);
    l.light.getWorldDirection(this.sunDir);   // +Z of the light = direction towards the sun
    this.sunColor.copy(l.light.color);
  }

  tick() {
    const s = this.settings;
    if (!s || s.type !== 'gradient' || !(s.sunSize > 0) || !this.background) return;
    const dir = this.sunDir.clone(), col = this.sunColor.clone();
    this.findSun();
    const now = performance.now();
    if (dir.dot(this.sunDir) < 0.99999 || !col.equals(this.sunColor)) this._dirtyAt = this._dirtyAt || now;
    if (this._dirtyAt && now - this._dirtyAt > 60) { this._dirtyAt = 0; this.drawBackground(); }
  }

  // Linear radiance of the gradient sky in direction d.
  gradient(d, out, sun) {
    const s = this.settings;
    const top = this._top, hor = this._hor, bot = this._bot;
    const y = d.y;
    if (y >= 0) {
      const t = 1 - Math.pow(1 - y, 3);
      out.r = hor.r + (top.r - hor.r) * t; out.g = hor.g + (top.g - hor.g) * t; out.b = hor.b + (top.b - hor.b) * t;
    } else {
      const t = 1 - Math.pow(1 + y, 12);
      out.r = hor.r + (bot.r - hor.r) * t; out.g = hor.g + (bot.g - hor.g) * t; out.b = hor.b + (bot.b - hor.b) * t;
    }
    if (sun && s.sunSize > 0) {
      const c = d.x * this.sunDir.x + d.y * this.sunDir.y + d.z * this.sunDir.z;
      if (c > 0) {
        const fade = Math.min(1, Math.max(0, (y + 0.03) / 0.06));   // below the horizon: no sun
        const r = s.sunSize * 0.5 * D2R, px = (2 * Math.PI) / BG_W;
        let k = (0.12 * Math.pow(c, 24) + 0.4 * Math.pow(c, 600)) * fade;   // glow
        if (c > Math.cos(r + px)) k += 30 * Math.min(1, Math.max(0, (r + px * 0.5 - Math.acos(Math.min(1, c))) / px)) * fade;
        out.r += this.sunColor.r * k; out.g += this.sunColor.g * k; out.b += this.sunColor.b * k;
      }
    }
    return out;
  }

  _colors() {
    const s = this.settings;
    this._top = new THREE.Color(s.topColor);
    this._hor = new THREE.Color(s.horizonColor);
    this._bot = new THREE.Color(s.bottomColor);
  }

  // Fill an equirect image (row 0 = straight down, flipY false) with fn(direction).
  static equirect(w, h, fn) {
    const data = new Float32Array(w * h * 4);
    const d = new THREE.Vector3(), c = new THREE.Color();
    for (let j = 0; j < h; j++) {
      const lat = ((j + 0.5) / h - 0.5) * Math.PI;
      const cl = Math.cos(lat), sl = Math.sin(lat);
      for (let i = 0; i < w; i++) {
        const lon = ((i + 0.5) / w - 0.5) * 2 * Math.PI;
        d.set(Math.cos(lon) * cl, sl, Math.sin(lon) * cl);
        fn(d, c);
        const o = (j * w + i) * 4;
        data[o] = c.r; data[o + 1] = c.g; data[o + 2] = c.b; data[o + 3] = 1;
      }
    }
    return data;
  }

  drawBackground() {
    this._colors();
    this.findSun();
    const f = Sky.equirect(BG_W, BG_H, (d, c) => this.gradient(d, c, true));
    const half = new Uint16Array(BG_W * BG_H * 4);
    for (let i = 0; i < f.length; i++) half[i] = THREE.DataUtils.toHalfFloat(f[i]);
    // A new texture every time: three.js converts equirect backgrounds to a cubemap once and
    // caches it per texture, so updating the old texture in place would never show.
    const old = this.background;
    const tex = new THREE.DataTexture(half, BG_W, BG_H, THREE.RGBAFormat, THREE.HalfFloatType);
    tex.mapping = THREE.EquirectangularReflectionMapping;
    tex.colorSpace = THREE.LinearSRGBColorSpace;
    tex.minFilter = tex.magFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    this.background = tex;
    if (this.scene.three.background === old) this.scene.three.background = tex;
    old?.dispose();
  }

  // Small equirect of the sky without the sun disc (the Directional Light already is the sun).
  makeEnvTexture() {
    const s = this.settings;
    this._colors();
    const solid = new THREE.Color(s.color);
    const data = Sky.equirect(ENV_W, ENV_H, s.type === 'gradient' ? (d, c) => this.gradient(d, c, false) : (d, c) => c.copy(solid));
    const tex = new THREE.DataTexture(data, ENV_W, ENV_H, THREE.RGBAFormat, THREE.FloatType);
    tex.mapping = THREE.EquirectangularReflectionMapping;
    tex.colorSpace = THREE.LinearSRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  // For the lightmapper: linear sky radiance (× intensity, rotation applied) as a small
  // equirect Float32 RGBA array (row 0 = down), or null when the sky does not light the scene.
  bakeRadiance() {
    const s = this.settings;
    if (!s.environment) return null;
    const k = s.environmentIntensity;
    let data;
    if (s.type === 'panorama') {
      const src = this.panorama && panoramaPixels(this.panorama);
      if (!src) return null;
      const a = -s.rotation * D2R, ca = Math.cos(a), sa = Math.sin(a);
      // three.js looks the background up at rotateY(-rotation) * direction
      data = Sky.equirect(ENV_W, ENV_H, (d, c) => {
        const x = ca * d.x + sa * d.z, z = -sa * d.x + ca * d.z;
        const u = Math.atan2(z, x) / (2 * Math.PI) + 0.5;
        const v = Math.asin(Math.max(-1, Math.min(1, d.y))) / Math.PI + 0.5;
        const i = Math.min(src.w - 1, Math.floor(u * src.w)), j = Math.min(src.h - 1, Math.floor(v * src.h));
        const o = (j * src.w + i) * 3;
        c.setRGB(src.data[o], src.data[o + 1], src.data[o + 2], THREE.LinearSRGBColorSpace);
      });
    } else {
      const env = this.makeEnvTexture();
      data = env.image.data;
      env.dispose();
    }
    for (let i = 0; i < data.length; i += 4) { data[i] *= k; data[i + 1] *= k; data[i + 2] *= k; }
    return { data, width: ENV_W, height: ENV_H };
  }

  dispose() {
    this.panorama?.dispose(); this.background?.dispose(); this.envRT?.dispose();
  }
}

async function loadPanorama(path) {
  const url = assetUrl(path, Assets.version(path) || Date.now());
  const ext = path.toLowerCase().slice(path.lastIndexOf('.'));
  let tex;
  if (ext === '.hdr') tex = await new HDRLoader().setDataType(THREE.HalfFloatType).loadAsync(url);
  else if (ext === '.exr') tex = await new EXRLoader().setDataType(THREE.HalfFloatType).loadAsync(url);
  else {
    tex = await new THREE.TextureLoader().loadAsync(url);
    tex.colorSpace = THREE.SRGBColorSpace;
  }
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.needsUpdate = true;
  return tex;
}

// Box-filter a panorama down to 256×128 linear RGB (row 0 = down).
function panoramaPixels(tex) {
  const W = 256, H = 128;
  const out = new Float32Array(W * H * 3), n = new Float32Array(W * H);
  const img = tex.image;
  if (img?.data) {
    const { width: sw, height: sh, data } = img;
    const half = data instanceof Uint16Array;
    const ch = data.length / (sw * sh);
    for (let y = 0; y < sh; y++) {
      // HDR/EXR loaders give rows top-first (flipY = true); fromHalfFloat decodes half floats.
      const row = tex.flipY ? sh - 1 - y : y;
      const by = Math.min(H - 1, Math.floor((row / sh) * H));
      for (let x = 0; x < sw; x++) {
        const bx = Math.min(W - 1, Math.floor((x / sw) * W)), b = by * W + bx, o = (y * sw + x) * ch;
        for (let c = 0; c < 3; c++) out[b * 3 + c] += half ? THREE.DataUtils.fromHalfFloat(data[o + c]) : data[o + c];
        n[b]++;
      }
    }
    for (let b = 0; b < W * H; b++) if (n[b]) for (let c = 0; c < 3; c++) out[b * 3 + c] /= n[b];
    return { data: out, w: W, h: H };
  }
  if (!img) return null;
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, W, H);
  const px = ctx.getImageData(0, 0, W, H).data;
  const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const o = ((H - 1 - y) * W + x) * 4, b = (y * W + x) * 3;   // canvas row 0 is the top
    out[b] = lin(px[o]); out[b + 1] = lin(px[o + 1]); out[b + 2] = lin(px[o + 2]);
  }
  return { data: out, w: W, h: H };
}
