// Baked lighting at runtime: applies lightmaps (made by the editor's Lightmapper) to Static objects.
//
// Lighting modes (scene.settings.lighting.mode):
//   realtime  - no lightmaps; every light is computed live (the original look).
//   indirect  - "Baked Indirect": sky light, bounce light and ambient occlusion come from the
//               lightmap; the sun/point/spot lights stay realtime with realtime shadows.
//   baked     - "Fully Baked": everything (direct light, soft shadows, AO, bounces) is in the
//               lightmap and Static objects are drawn unlit. By far the cheapest to render,
//               which is what makes it run well on slow computers. Moving (non-static) objects
//               are still lit by the realtime lights, and can still drop shadows onto the
//               baked world ("Dynamic Shadows").
//
// Lighting data: <Scene>_Lighting/Lighting.json + Lightmap-0.hdr (linear HDR irradiance; older bakes
// used an 8-bit Lightmap-0.png scaled by "intensity"). The JSON holds the lightmap
// UVs of every baked mesh, keyed by "<entity id>/<renderer>/<mesh index>".
import * as THREE from 'three';
import { Assets, trackLoad, assetUrl } from './Assets.js';
import { Materials } from './Materials.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';

export const LIGHTING_MODES = ['realtime', 'indirect', 'baked'];

export const LIGHTING_DEFAULTS = {
  mode: 'realtime',
  texelsPerUnit: 12,        // lightmap resolution (texels per metre)
  maxSize: 1024,            // largest lightmap texture
  samples: 128,             // rays per texel (more = smoother, slower bake)
  bounces: 2,               // indirect light bounces
  ambientOcclusion: true,
  aoDistance: 1,            // how far (m) nearby geometry darkens corners
  aoStrength: 1,            // AO on indirect/sky light
  aoDirect: 0,              // AO on direct light too (Unity's "Direct Contribution")
  indirectIntensity: 1,
  denoise: true,
  dynamicShadows: true,     // Fully Baked: moving objects still cast realtime shadows
  dynamicShadowStrength: 0.6,
  data: '',                 // path of the Lighting.json written by the last bake
};


export class BakedLighting {
  constructor(scene) {
    this.scene = scene;
    this.data = null;
    this.texture = null;
    this.loadedPath = null;
    this.loadedVersion = null;
    this._token = 0;
    this._derived = new Map(); // source material uuid + mode -> derived material
    this.shadowMaterial = new THREE.ShadowMaterial({ opacity: 0.6, depthWrite: false });
    Materials.onChange(() => this.resyncMaterials());
  }

  get settings() { return this.scene.settings.lighting; }
  get mode() { return this.settings?.mode || 'realtime'; }
  get active() { return this.mode !== 'realtime' && !!this.data && !!this.texture; }

  // Called whenever scene settings change.
  sync() {
    const path = this.settings?.data || '';
    const version = path ? Assets.version(path) : null;
    if (path !== this.loadedPath || version !== this.loadedVersion) return this.load(path);
    this.shadowMaterial.opacity = this.settings.dynamicShadowStrength;
    this.refreshAll();
    return Promise.resolve();
  }

  reload() { this.loadedPath = null; return this.sync(); }

  load(path) { return trackLoad(this._load(path), 'Loading lighting'); }

  async _load(path) {
    const token = ++this._token;
    this.loadedPath = path;
    this.loadedVersion = path ? Assets.version(path) : null;
    let data = null, texture = null;
    if (path) {
      try {
        const res = await fetch(assetUrl(path, Assets.version(path) || Date.now()), { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        data = await res.json();
        const dir = path.slice(0, path.lastIndexOf('/') + 1);
        const texPath = dir + data.lightmaps[0];
        const url = assetUrl(texPath, Assets.version(texPath) || Date.now());
        if (/\.hdr$/i.test(texPath)) {
          texture = await new HDRLoader().setDataType(THREE.HalfFloatType).loadAsync(url);
          texture.colorSpace = THREE.LinearSRGBColorSpace;
        } else {
          texture = await new THREE.TextureLoader().loadAsync(url);
          texture.colorSpace = THREE.SRGBColorSpace;
        }
        texture.flipY = false;
        texture.channel = 1;                 // sample with the uv1 (lightmap) coordinates
        texture.generateMipmaps = false;     // mipmaps would blur charts into each other
        texture.minFilter = THREE.LinearFilter;
        texture.magFilter = THREE.LinearFilter;
        texture.needsUpdate = true;
        for (const entry of Object.values(data.meshes)) entry.uv1 = decodeUV(entry.uv);
      } catch (err) {
        console.warn(`Baked lighting could not be loaded from "${path}": ${err.message}. Generate Lighting again in the Lighting tab.`);
        data = null; texture?.dispose(); texture = null;
      }
    }
    if (token !== this._token) { texture?.dispose(); return; }
    this.texture?.dispose();
    this.data = data;
    this.texture = texture;
    this.shadowMaterial.opacity = this.settings?.dynamicShadowStrength ?? 0.6;
    for (const d of this._derived.values()) d.dispose();
    this._derived.clear();
    this.refreshAll();
  }

  refreshAll() {
    for (const e of this.scene.entities()) {
      this.refreshEntity(e);
      for (const c of e.components) if (c.typeName === 'Light' && c.light) c.apply();
    }
  }

  // Fully Baked: only the sun keeps a realtime shadow (for moving objects, if Dynamic Shadows
  // is on). Point/spot shadow maps cost 6 renders per light per frame and are already baked.
  allowsRealtimeShadow(light) {
    if (!this.active || this.mode !== 'baked') return true;
    return light.type === 'directional' && this.settings.dynamicShadows;
  }

  refreshEntity(e) {
    for (const c of e.components) if (c.bakeMeshes) this.decorate(c);
  }

  // Renderers call this after (re)building their meshes and materials.
  decorate(comp) {
    const e = comp.entity;
    const meshes = comp.bakeMeshes();
    meshes.forEach((mesh, i) => {
      const entry = this.active && e.static ? this.data.meshes[meshKey(e, comp, i)] : null;
      this._applyTo(mesh, entry, comp);
    });
  }

  _applyTo(mesh, entry, comp) {
    const ud = mesh.userData;
    const srcGeom = ud.bakedGeometry && mesh.geometry === ud.bakedGeometry ? ud.sourceGeometry : mesh.geometry;
    const asArray = Array.isArray(mesh.material);
    const srcMats = (asArray ? mesh.material : [mesh.material]).map((m) => m?.userData.bakedFrom || m);
    const valid = entry && !mesh.isSkinnedMesh && vertexCount(srcGeom) === entry.count;

    if (!valid) {
      mesh.geometry = srcGeom;
      mesh.material = asArray ? srcMats : srcMats[0];
      mesh.castShadow = comp.castShadow;
      this._overlay(mesh, false);
      return;
    }

    if (ud.sourceGeometry !== srcGeom || ud.bakedEntry !== entry) {
      ud.bakedGeometry?.dispose();
      const g = srcGeom.index ? srcGeom.toNonIndexed() : srcGeom.clone();
      g.setAttribute('uv1', new THREE.BufferAttribute(entry.uv1, 2));
      ud.bakedGeometry = g;
      ud.sourceGeometry = srcGeom;
      ud.bakedEntry = entry;
    }
    mesh.geometry = ud.bakedGeometry;
    const out = srcMats.map((m) => this.derive(m));
    mesh.material = asArray ? out : out[0];

    const full = this.mode === 'baked';
    // Fully Baked: static shadows are in the lightmap, so statics stop casting realtime ones.
    mesh.castShadow = full ? false : comp.castShadow;
    // (Skipped when realtime shadows are off, e.g. on the Low quality preset: it would show nothing.)
    const shadowsOn = this.scene.engine?.renderer?.shadowMap.enabled !== false;
    this._overlay(mesh, full && shadowsOn && this.settings.dynamicShadows && comp.receiveShadow);
  }

  // A transparent copy of the mesh that shows only realtime shadows (of moving objects).
  _overlay(mesh, on) {
    let o = mesh.userData.shadowOverlay;
    if (!on) { if (o) { o.removeFromParent(); mesh.userData.shadowOverlay = null; } return; }
    if (!o) {
      o = new THREE.Mesh(mesh.geometry, this.shadowMaterial);
      o.userData.bakeOverlay = true;
      o.receiveShadow = true;
      o.castShadow = false;
      o.raycast = () => {};
      o.renderOrder = 1;
      mesh.userData.shadowOverlay = o;
    }
    o.geometry = mesh.geometry;
    if (o.parent !== mesh) mesh.add(o);
  }

  // The lightmapped version of a material for the current mode (shared between objects).
  derive(src) {
    if (!src || !(src.isMeshStandardMaterial || src.isMeshLambertMaterial || src.isMeshPhongMaterial)) return src;
    const mode = this.mode;
    const key = src.uuid + ':' + mode;
    let d = this._derived.get(key);
    if (!d) {
      d = mode === 'baked' ? makeUnlit() : makeIndirect(src);
      this._derived.set(key, d);
    }
    this._sync(d, src, mode);
    return d;
  }

  _sync(d, src, mode) {
    const intensity = this.data?.intensity ?? 1;
    if (mode === 'baked') {
      d.color.copy(src.color);
      d.map = src.map;
      d.alphaMap = src.alphaMap;
      d.opacity = src.opacity;
      d.transparent = src.transparent;
      d.alphaTest = src.alphaTest;
      d.alphaToCoverage = src.alphaToCoverage;
      d.side = src.side;
      d.depthWrite = src.depthWrite;
      d.blending = src.blending;
      d.premultipliedAlpha = src.premultipliedAlpha;
      d.vertexColors = src.vertexColors;
      d.fog = src.fog;
      d.userData.emissive.value.copy(src.emissive || new THREE.Color(0)).multiplyScalar(src.emissiveIntensity ?? 1);
    } else {
      const emissive = d.userData.emissive;
      d.copy(src);
      d.userData = { emissive };
    }
    d.userData.bakedFrom = src;
    d.lightMap = this.texture;
    d.lightMapIntensity = intensity;
    d.needsUpdate = true;
  }

  resyncMaterials() {
    for (const d of this._derived.values()) {
      const src = d.userData.bakedFrom;
      if (src) this._sync(d, src, d.isMeshBasicMaterial ? 'baked' : 'indirect');
    }
  }

  // For the editor: how many static meshes the current bake no longer matches.
  staleCount() {
    if (!this.data) return 0;
    let stale = 0;
    for (const e of this.scene.entities()) {
      if (!e.static) continue;
      for (const c of e.components) {
        if (!c.bakeMeshes) continue;
        c.bakeMeshes().forEach((mesh, i) => {
          const entry = this.data.meshes[meshKey(e, c, i)];
          if (mesh.isSkinnedMesh) return;
          if (!entry) { stale++; return; }
          mesh.updateWorldMatrix(true, false);
          if (!sameMatrix(mesh.matrixWorld, entry.matrix)) stale++;
        });
      }
    }
    return stale;
  }
}

export function meshKey(entity, comp, index) { return `${entity.id}/${comp.typeName}/${index}`; }

export function vertexCount(g) { return g.index ? g.index.count : g.attributes.position.count; }

export function sameMatrix(m, arr) {
  if (!arr) return false;
  for (let i = 0; i < 16; i++) if (Math.abs(m.elements[i] - arr[i]) > 1e-3) return false;
  return true;
}

// Fully Baked statics: an unlit material that shows albedo x lightmap (+ emission).
function makeUnlit() {
  const m = new THREE.MeshBasicMaterial();
  m.userData.emissive = { value: new THREE.Color(0) };
  m.onBeforeCompile = (shader) => {
    shader.uniforms.bakedEmissive = m.userData.emissive;
    shader.fragmentShader = 'uniform vec3 bakedEmissive;\n' + shader.fragmentShader.replace(
      'vec3 outgoingLight = reflectedLight.indirectDiffuse;',
      'vec3 outgoingLight = reflectedLight.indirectDiffuse + bakedEmissive;');
  };
  m.customProgramCacheKey = () => 'canopy-baked-unlit';
  return m;
}

// Baked Indirect statics: the normal lit material, but sky/ambient light comes only from the
// lightmap (otherwise the hemisphere/ambient lights would be counted twice).
function makeIndirect(src) {
  const m = new src.constructor();
  m.userData.emissive = null;
  m.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <lights_fragment_begin>',
      '#include <lights_fragment_begin>\n#if defined( RE_IndirectDiffuse )\n\tirradiance = vec3( 0.0 );\n#endif')
      // Sky (environment) light is in the lightmap too; keep only the reflections.
      .replace('#include <lights_fragment_maps>', '#include <lights_fragment_maps>\n\tiblIrradiance = vec3( 0.0 );');
  };
  m.customProgramCacheKey = () => 'canopy-baked-indirect';
  return m;
}

// Lightmap UVs are stored as base64 Uint16 (0..65535 -> 0..1).
export function encodeUV(floats) {
  const u16 = new Uint16Array(floats.length);
  for (let i = 0; i < floats.length; i++) u16[i] = Math.round(Math.min(1, Math.max(0, floats[i])) * 65535);
  const bytes = new Uint8Array(u16.buffer);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function decodeUV(b64) {
  const s = atob(b64);
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  const u16 = new Uint16Array(bytes.buffer);
  const out = new Float32Array(u16.length);
  for (let i = 0; i < u16.length; i++) out[i] = u16[i] / 65535;
  return out;
}

