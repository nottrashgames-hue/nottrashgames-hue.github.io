// Built-in components: rendering, lights, cameras and colliders.
import * as THREE from 'three';
import { Component } from '../Component.js';
import { Registry } from '../Registry.js';
import { Assets, MODEL_EXT, IMAGE_EXT, sanitizeName } from '../Assets.js';
import { sdBox, sdCapsuleY } from '../Physics.js';
import { Materials, MATERIAL_EXT, DEFAULT_MATERIAL, applyMaterial } from '../Materials.js';
import { MenuScreen } from './MenuScreen.js';
import { LobbyScreen } from './LobbyScreen.js';
import { CustomizeScreen } from './CustomizeScreen.js';
import { TriangleMesh } from '../TriangleMesh.js';

// Render layers: 0 = game, 30 = editor-only helpers, 31 = collider gizmos.
// (Not 1 and 2: three.js uses those in VR to show things to the left / right eye only.)
export const LAYER_EDITOR = 30;
export const LAYER_COLLIDERS = 31;

export function editorOnly(obj, layer = LAYER_EDITOR) {
  obj.traverse((o) => { o.layers.set(layer); o.userData.editorOnly = true; o.raycast = () => {}; o.castShadow = false; });
  return obj;
}

const geometryCache = new Map();
function geometry(shape) {
  if (!geometryCache.has(shape)) {
    let g;
    switch (shape) {
      case 'sphere': g = new THREE.SphereGeometry(0.5, 32, 16); break;
      case 'plane': g = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2); break;
      case 'cylinder': g = new THREE.CylinderGeometry(0.5, 0.5, 1, 32); break;
      case 'capsule': g = new THREE.CapsuleGeometry(0.5, 1, 8, 24); break;
      case 'cone': g = new THREE.ConeGeometry(0.5, 1, 32); break;
      case 'pyramid': g = new THREE.ConeGeometry(Math.SQRT1_2, 1, 4, 1).rotateY(Math.PI / 4).toNonIndexed(); g.computeVertexNormals(); break;   // square base 1 x 1
      case 'torus': g = new THREE.TorusGeometry(0.4, 0.15, 16, 48); break;
      default: g = new THREE.BoxGeometry(1, 1, 1);
    }
    // Textures use the glTF convention (not flipped), so flip the primitives' UVs to match.
    const uv = g.attributes.uv;
    if (uv) { for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - uv.getY(i)); uv.needsUpdate = true; }
    geometryCache.set(shape, g);
  }
  return geometryCache.get(shape);
}

const noMaterial = (c) => !c.material;

// ---------------------------------------------------------------- MeshRenderer
export class MeshRenderer extends Component {
  static category = 'Rendering';
  static allowMultiple = false;
  static props = {
    shape: { type: 'enum', options: ['box', 'sphere', 'plane', 'cylinder', 'capsule', 'cone', 'pyramid', 'torus'], default: 'box' },
    material: { type: 'asset', ext: MATERIAL_EXT, default: '', create: 'material', tooltip: 'A material asset. Leave empty to use the quick settings below.' },
    color: { type: 'color', default: '#d8d8d8', showIf: noMaterial },
    opacity: { type: 'number', default: 1, min: 0, max: 1, step: 0.01, showIf: noMaterial },
    texture: { type: 'asset', ext: IMAGE_EXT, default: '', showIf: noMaterial },
    tiling: { type: 'number', default: 1, min: 0.01, step: 0.1, showIf: noMaterial },
    roughness: { type: 'number', default: 0.8, min: 0, max: 1, step: 0.01, showIf: noMaterial },
    metalness: { type: 'number', default: 0, min: 0, max: 1, step: 0.01, showIf: noMaterial },
    castShadow: { type: 'bool', default: true },
    receiveShadow: { type: 'bool', default: true },
    lightmapScale: { type: 'number', default: 1, min: 0, max: 8, step: 0.05, label: 'Scale In Lightmap', showIf: (c) => !!c.entity?.static, tooltip: 'Lightmap detail for this object compared with the scene setting (lower for huge, simple surfaces like the ground).' },
  };

  onAttach() {
    this.ownMaterial = new THREE.MeshStandardMaterial();
    this._textures = {};
    this.mesh = new THREE.Mesh(geometry(this.shape), this.ownMaterial);
    this.object.add(this.mesh);
    this.apply();
  }
  onPropsChanged() { this.apply(); }
  apply() {
    this.mesh.geometry = geometry(this.shape);
    if (this.material) {
      this.mesh.material = Materials.get(this.material);
    } else {
      // A texture with see-through pixels (e.g. a PNG with a transparent background) shows them.
      let renderMode = this.opacity < 1 ? 'fade' : 'opaque';
      if (this.texture) {
        const a = Assets.imageAlphaNow(this.texture);
        if (a === undefined) {
          const tex = this.texture;
          Assets.imageAlpha(tex).then((v) => { if (v !== 'none' && this.texture === tex && this.mesh) this.apply(); });
        } else if (a === 'binary' && renderMode === 'opaque') renderMode = 'cutout';
        else if (a === 'soft') renderMode = 'fade';
      }
      applyMaterial(this.ownMaterial, {
        ...DEFAULT_MATERIAL,
        renderMode,
        color: this.color,
        opacity: this.opacity,
        map: this.texture,
        tiling: [this.tiling, this.tiling],
        smoothness: 1 - this.roughness,
        metallic: this.metalness,
      }, this._textures);
      this.mesh.material = this.ownMaterial;
    }
    this.mesh.castShadow = this.castShadow;
    this.mesh.receiveShadow = this.receiveShadow;
    this.scene?.lighting?.decorate(this);
  }
  // Meshes that can receive baked lighting.
  bakeMeshes() { return this.mesh ? [this.mesh] : []; }
  // Material slot names, so the editor can treat every renderer the same way.
  slots() { return [{ name: 'Material', material: this.mesh?.material }]; }
  onDetach() {
    this.mesh.removeFromParent();
    this.ownMaterial.dispose();
    for (const t of Object.values(this._textures)) t.texture.dispose();
  }
}

// ---------------------------------------------------------------- ModelRenderer
export class ModelRenderer extends Component {
  static category = 'Rendering';
  static allowMultiple = false;
  static props = {
    model: { type: 'asset', ext: MODEL_EXT, default: '' },
    materials: { type: 'materialSlots', default: {}, tooltip: 'Replace any of the model\'s materials with a material asset' },
    opacity: { type: 'number', default: 1, min: 0, max: 1, step: 0.01, tooltip: 'Fades the model\'s own materials (replaced slots use their material\'s opacity)' },
    castShadow: { type: 'bool', default: true },
    receiveShadow: { type: 'bool', default: true },
    lightmapScale: { type: 'number', default: 1, min: 0, max: 8, step: 0.05, label: 'Scale In Lightmap', showIf: (c) => !!c.entity?.static, tooltip: 'Lightmap detail for this object compared with the scene setting (lower for huge, simple surfaces like the ground).' },
  };

  constructor(entity) {
    super(entity);
    this.root = null;
    this._token = 0;
    this._slots = [];
    this._faded = new Map();
    this._resetReady();
  }
  _resetReady() { this.ready = new Promise((r) => (this._resolveReady = r)); }

  onAttach() { this.load(); }
  onPropsChanged(key) {
    if (key === 'model') this.load();
    else if (key === 'materials' || key === 'opacity') this.applyMaterials();
    else this.applyShadows();
  }

  async load() {
    const token = ++this._token;
    if (this.root) { this.root.removeFromParent(); this.root = null; this._slots = []; this._resetReady(); }
    if (!this.model) { this._resolveReady(null); return; }
    try {
      const { root } = await Assets.instantiateModel(this.model);
      if (token !== this._token || !this.entity.scene) return;
      this.collectSlots(root);
      root.traverse((o) => { if (o.isSkinnedMesh) o.frustumCulled = false; });
      this.root = root;
      this.object.add(root);
      this.applyMaterials();
      this.applyShadows();
      this._resolveReady(root);
    } catch (err) {
      console.error(err.message);
      if (token === this._token) this._resolveReady(null);
    }
  }

  // One slot per distinct material in the model, named after the material (like Unity).
  collectSlots(root) {
    const byId = new Map();
    const used = new Set();
    this._slots = [];
    root.traverse((o) => {
      if (!o.isMesh) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      o.userData.originalMaterials = mats;
      o.userData.slotNames = mats.map((m) => {
        if (!byId.has(m.uuid)) {
          let name = m.name || `Material ${byId.size}`;
          for (let i = 2; used.has(name); i++) name = `${m.name || 'Material'} ${i}`;
          used.add(name);
          byId.set(m.uuid, name);
          this._slots.push({ name, material: m });
        }
        return byId.get(m.uuid);
      });
    });
  }

  slots() { return this._slots; }

  applyMaterials() {
    if (!this.root) return;
    const overrides = this.materials || {};
    this.root.traverse((o) => {
      const originals = o.userData.originalMaterials;
      if (!originals) return;
      const out = originals.map((m, i) => {
        const path = overrides[o.userData.slotNames[i]];
        if (path) return Materials.get(path);
        return this.opacity < 1 ? this.faded(m) : m;
      });
      o.material = Array.isArray(o.material) ? out : out[0];
    });
    this.scene?.lighting?.decorate(this);
  }

  // Meshes that can receive baked lighting, in a stable order.
  bakeMeshes() {
    const list = [];
    this.root?.traverse((o) => { if (o.isMesh && !o.userData.bakeOverlay) list.push(o); });
    return list;
  }

  // A per-object copy of an original material with the opacity slider applied.
  faded(m) {
    let c = this._faded.get(m.uuid);
    if (!c) { c = m.clone(); this._faded.set(m.uuid, c); }
    c.transparent = true;
    c.depthWrite = false;
    c.opacity = m.opacity * this.opacity;
    c.needsUpdate = true;
    return c;
  }

  applyShadows() {
    this.root?.traverse((o) => { if (o.isMesh && !o.userData.bakeOverlay) { o.castShadow = this.castShadow; o.receiveShadow = this.receiveShadow; } });
    if (this.root) this.scene?.lighting?.decorate(this);
  }

  // Find a node by its name in the source file ("UpperArm.L" works).
  findNode(name) {
    if (!this.root || !name) return null;
    return this.root.getObjectByName(sanitizeName(name)) || this.root.getObjectByName(name);
  }

  onDetach() {
    this._token++;
    this.root?.removeFromParent();
    this.root = null;
    for (const c of this._faded.values()) c.dispose();
    this._faded.clear();
  }
}

// ---------------------------------------------------------------- Light
export class Light extends Component {
  static category = 'Rendering';
  static allowMultiple = false;
  static props = {
    type: { type: 'enum', options: ['directional', 'point', 'spot', 'hemisphere', 'ambient'], default: 'directional' },
    color: { type: 'color', default: '#ffffff' },
    intensity: { type: 'number', default: 2, min: 0, step: 0.1 },
    groundColor: { type: 'color', default: '#6b5a48', showIf: (c) => c.type === 'hemisphere' },
    range: { type: 'number', default: 10, min: 0, step: 0.5, showIf: (c) => c.type === 'point' || c.type === 'spot' },
    spotAngle: { type: 'number', default: 30, min: 1, max: 89, showIf: (c) => c.type === 'spot' },
    castShadow: { type: 'bool', default: true, showIf: (c) => c.type !== 'hemisphere' && c.type !== 'ambient' },
    shadowArea: { type: 'number', default: 25, min: 1, step: 1, showIf: (c) => c.type === 'directional' },
    bakedShadowAngle: { type: 'number', default: 2, min: 0, max: 30, step: 0.1, header: 'Baked Lighting', tooltip: 'Softness of the baked shadows of this light, in degrees (the sun is about 0.5)', showIf: (c) => c.type === 'directional' },
    bakedShadowRadius: { type: 'number', default: 0.1, min: 0, max: 5, step: 0.01, header: 'Baked Lighting', tooltip: 'Size of the light bulb for baked soft shadows (m)', showIf: (c) => c.type === 'point' || c.type === 'spot' },
  };

  onAttach() { this.build(); }
  onPropsChanged(key) { if (key === 'type') this.build(); else this.apply(); }

  build() {
    this.light?.removeFromParent();
    this.helper?.removeFromParent();
    const c = new THREE.Color(this.color);
    switch (this.type) {
      case 'point': this.light = new THREE.PointLight(c); break;
      case 'spot': this.light = new THREE.SpotLight(c); break;
      case 'hemisphere': this.light = new THREE.HemisphereLight(c, new THREE.Color(this.groundColor)); break;
      case 'ambient': this.light = new THREE.AmbientLight(c); break;
      default: this.light = new THREE.DirectionalLight(c);
    }
    this.light.position.set(0, 0, 0);
    if (this.light.target) {
      // Lights shine along the entity's forward (-Z) axis, so rotating the entity aims them.
      this.light.target.position.set(0, 0, -1);
      this.light.add(this.light.target);
    }
    this.object.add(this.light);
    this.helper = this.makeHelper();
    if (this.helper) this.object.add(editorOnly(this.helper));
    this.apply();
  }

  makeHelper() {
    const col = 0xffe066;
    if (this.type === 'directional' || this.type === 'spot') {
      const g = new THREE.Group();
      g.add(new THREE.ArrowHelper(new THREE.Vector3(0, 0, -1), new THREE.Vector3(), 1.6, col, 0.3, 0.15));
      g.add(new THREE.Mesh(new THREE.SphereGeometry(0.12, 12, 8), new THREE.MeshBasicMaterial({ color: col })));
      return g;
    }
    if (this.type === 'point') {
      return new THREE.Mesh(new THREE.SphereGeometry(0.15, 12, 8), new THREE.MeshBasicMaterial({ color: col, wireframe: true }));
    }
    return new THREE.Mesh(new THREE.OctahedronGeometry(0.15), new THREE.MeshBasicMaterial({ color: col, wireframe: true }));
  }

  apply() {
    const l = this.light;
    l.color.set(this.color);
    l.intensity = this.intensity;
    if (l.isHemisphereLight) l.groundColor.set(this.groundColor);
    if (l.isPointLight || l.isSpotLight) { l.distance = this.range; l.decay = 2; }
    if (l.isSpotLight) l.angle = THREE.MathUtils.degToRad(this.spotAngle);
    if ('castShadow' in l && l.shadow) {
      // With Fully Baked lighting most realtime shadows are already in the lightmap.
      l.castShadow = this.castShadow && (this.scene?.lighting?.allowsRealtimeShadow(this) ?? true);
      const size = this.engine?.quality?.shadowMapSize ?? 2048;
      if (l.shadow.mapSize.x !== size) { l.shadow.mapSize.set(size, size); l.shadow.map?.dispose(); l.shadow.map = null; }
      l.shadow.bias = -0.0005;
      l.shadow.normalBias = 0.02;
      if (l.isDirectionalLight) {
        const s = this.shadowArea;
        Object.assign(l.shadow.camera, { left: -s, right: s, top: s, bottom: -s, near: -200, far: 200 });
        l.shadow.camera.updateProjectionMatrix();
      }
    }
  }

  onDetach() { this.light?.removeFromParent(); this.helper?.removeFromParent(); }
}

// ---------------------------------------------------------------- Camera
export class Camera extends Component {
  static category = 'Rendering';
  static allowMultiple = false;
  static props = {
    fov: { type: 'number', default: 75, min: 10, max: 150 },
    near: { type: 'number', default: 0.03, min: 0.001, step: 0.01 },
    far: { type: 'number', default: 1000, min: 1 },
    main: { type: 'bool', default: true },
  };

  onAttach() {
    this.camera = new THREE.PerspectiveCamera(this.fov, 1, this.near, this.far);
    this.object.add(this.camera);
    this.helper = editorOnly(cameraGizmo());
    this.object.add(this.helper);
  }
  onPropsChanged() {
    Object.assign(this.camera, { fov: this.fov, near: this.near, far: this.far });
    this.camera.updateProjectionMatrix();
  }
  onDetach() { this.camera.removeFromParent(); this.helper.removeFromParent(); }
}

function cameraGizmo() {
  const d = 0.6, w = 0.35, h = 0.22;
  const pts = [[0, 0, 0], [-w, -h, -d], [0, 0, 0], [w, -h, -d], [0, 0, 0], [w, h, -d], [0, 0, 0], [-w, h, -d],
    [-w, -h, -d], [w, -h, -d], [w, -h, -d], [w, h, -d], [w, h, -d], [-w, h, -d], [-w, h, -d], [-w, -h, -d],
    [-w * 0.4, h * 1.15, -d], [0, h * 1.6, -d], [0, h * 1.6, -d], [w * 0.4, h * 1.15, -d]];
  const g = new THREE.BufferGeometry().setFromPoints(pts.map((p) => new THREE.Vector3(...p)));
  return new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xdddddd }));
}

// ---------------------------------------------------------------- Colliders
const _pos = new THREE.Vector3(), _quat = new THREE.Quaternion(), _scl = new THREE.Vector3(), _lp = new THREE.Vector3();
const COLLIDER_COLOR = 0x5dff7a;

class ColliderBase extends Component {
  static category = 'Physics';
  constructor(entity) {
    super(entity);
    this.boundsCenter = new THREE.Vector3();
    this.boundsRadius = 0;
    this.worldCenter = new THREE.Vector3();
    this.invQuat = new THREE.Quaternion();
    this.worldScale = new THREE.Vector3(1, 1, 1);
  }
  onAttach() {
    this.scene.physics.add(this);
    this.gizmo = editorOnly(this.makeGizmo(), LAYER_COLLIDERS);
    this.object.add(this.gizmo);
    this.updateGizmo();
  }
  onPropsChanged() { this.updateGizmo(); this.updateCache(); }
  onDetach() { this.scene?.physics.remove(this); this.gizmo?.removeFromParent(); }
  updateCache() {
    this.object.updateWorldMatrix(true, false);
    this.object.matrixWorld.decompose(_pos, _quat, _scl);
    this.worldScale.set(Math.abs(_scl.x), Math.abs(_scl.y), Math.abs(_scl.z));
    this.invQuat.copy(_quat).invert();
    this.worldCenter.fromArray(this.center).multiply(_scl).applyQuaternion(_quat).add(_pos);
    this.boundsCenter.copy(this.worldCenter);
    this.computeBounds();
  }
  toLocal(p) { return _lp.copy(p).sub(this.worldCenter).applyQuaternion(this.invQuat); }
}

export class BoxCollider extends ColliderBase {
  static allowMultiple = true;
  static props = {
    center: { type: 'vec3', default: [0, 0, 0] },
    size: { type: 'vec3', default: [1, 1, 1] },
  };
  constructor(e) { super(e); this.half = new THREE.Vector3(); }
  makeGizmo() {
    return new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)), new THREE.LineBasicMaterial({ color: COLLIDER_COLOR }));
  }
  updateGizmo() { this.gizmo.position.fromArray(this.center); this.gizmo.scale.fromArray(this.size.map((v) => Math.max(1e-4, Math.abs(v)))); }
  computeBounds() {
    this.half.fromArray(this.size).multiply(this.worldScale).multiplyScalar(0.5);
    this.half.set(Math.abs(this.half.x), Math.abs(this.half.y), Math.abs(this.half.z));
    this.boundsRadius = this.half.length();
  }
  sdf(p) { return sdBox(this.toLocal(p), this.half); }
}

// Collides with the actual triangles of this object's model or mesh (or of a separate, simpler
// collision model). Surfaces are two-sided, so the inside of a hollow model (a room, a spaceship)
// works as well as the outside. Meant for objects that don't move during play.
export class MeshCollider extends ColliderBase {
  static allowMultiple = false;
  static runInEditor = true;   // keeps the green outline in step with the model in the editor
  static props = {
    model: { type: 'asset', ext: MODEL_EXT, default: '', label: 'Collision Model', tooltip: 'Optional. A simpler model used only for collision. Leave empty to use this object\'s own model or mesh.' },
    ignoreMaterials: { type: 'string', default: '', tooltip: 'Parts of the model to leave out, by material name, separated by commas (e.g. "Glass, Screen")' },
  };
  constructor(e) {
    super(e);
    this.shape = new TriangleMesh(new Float32Array(0));
    this.localTris = new Float32Array(0);
    this._sig = null;
    this._matrix = new THREE.Matrix4().set(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
    this._modelRoot = null;
    this._modelToken = 0;
  }
  get triangleCount() { return this.shape.count; }
  // True while the model this collider is made from is still loading (no triangles yet).
  get pending() {
    if (this.model) return !this._modelRoot;
    const mr = this.getComponent('ModelRenderer');
    return !!(mr && mr.model && !mr.root);
  }
  makeGizmo() { return new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: COLLIDER_COLOR })); }
  updateGizmo() { this.updateCache(); }
  editorUpdate() { this.updateCache(); }
  onPropsChanged(key) {
    if (key === 'model') this.loadModel();
    this._sig = null;
    this.updateCache();
  }
  onAttach() { super.onAttach(); this.loadModel(); }
  onDetach() { super.onDetach(); this._modelToken++; this.gizmo?.geometry.dispose(); }
  async loadModel() {
    const token = ++this._modelToken;
    this._modelRoot = null;
    if (!this.model) return;
    try {
      const { root } = await Assets.instantiateModel(this.model);
      if (token === this._modelToken) { root.updateMatrixWorld(true); this._modelRoot = root; this.updateCache(); }
    } catch (err) { console.error(err.message); }
  }
  // What the triangles come from right now (changes when a model finishes loading).
  source() {
    if (this.model) return this._modelRoot;
    const mr = this.getComponent('ModelRenderer');
    if (mr) return mr.root;
    return this.getComponent('MeshRenderer')?.mesh || null;
  }
  updateCache() {
    if (!this.gizmo) return;   // not attached yet
    const src = this.source();
    const sig = src ? src.uuid + (src.geometry?.uuid || '') + this.ignoreMaterials : '';
    this.object.updateWorldMatrix(true, false);
    if (sig !== this._sig) { this._sig = sig; this.collect(src); this._matrix.elements[15] = NaN; }
    if (!this._matrix.equals(this.object.matrixWorld)) {
      // only moved (a moving platform): slide the triangles instead of rebuilding them
      const a = this._matrix.elements, b = this.object.matrixWorld.elements;
      if (this.shape?.count && Number.isFinite(a[15]) && [0, 1, 2, 4, 5, 6, 8, 9, 10].every((i) => a[i] === b[i])) {
        const dx = b[12] - a[12], dy = b[13] - a[13], dz = b[14] - a[14];
        this._matrix.copy(this.object.matrixWorld);
        this.shape.translate(dx, dy, dz);
        this.boundsCenter.copy(this.shape.min).add(this.shape.max).multiplyScalar(0.5);
        return;
      }
      this._matrix.copy(this.object.matrixWorld);
      const w = new Float32Array(this.localTris.length), v = new THREE.Vector3();
      for (let i = 0; i < w.length; i += 3) { v.fromArray(this.localTris, i).applyMatrix4(this._matrix); w[i] = v.x; w[i + 1] = v.y; w[i + 2] = v.z; }
      this.shape = new TriangleMesh(w);
      if (this.shape.count) {
        this.boundsCenter.copy(this.shape.min).add(this.shape.max).multiplyScalar(0.5);
        this.boundsRadius = this.shape.min.distanceTo(this.shape.max) / 2;
      } else { this.boundsCenter.setFromMatrixPosition(this._matrix); this.boundsRadius = 0; }
    }
  }
  // Triangles in this object's local space (used for the gizmo too).
  collect(src) {
    const out = [];
    const skip = new Set(String(this.ignoreMaterials || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
    if (src) {
      const toLocal = new THREE.Matrix4();
      const fromModel = this.model;   // a collision model is placed at this object's origin
      if (!fromModel) { src.updateWorldMatrix(true, true); toLocal.copy(this.object.matrixWorld).invert(); }
      const m = new THREE.Matrix4(), v = new THREE.Vector3();
      src.traverse((o) => {
        if (!o.isMesh || o.isSkinnedMesh || o.userData.bakeOverlay || !o.geometry?.attributes.position) return;
        m.multiplyMatrices(toLocal, o.matrixWorld);
        const g = o.geometry, pos = g.attributes.position, idx = g.index;
        const mats = o.userData.originalMaterials || (Array.isArray(o.material) ? o.material : [o.material]);
        const groups = g.groups.length ? g.groups : [{ start: 0, count: idx ? idx.count : pos.count, materialIndex: 0 }];
        for (const grp of groups) {
          const mat = mats[grp.materialIndex] || mats[0];
          if (skip.size && skip.has(String(mat?.name || '').toLowerCase())) continue;
          const end = Math.min(grp.start + grp.count, idx ? idx.count : pos.count);
          for (let k = grp.start; k + 2 < end; k += 3) {
            for (let j = 0; j < 3; j++) {
              v.fromBufferAttribute(pos, idx ? idx.getX(k + j) : k + j).applyMatrix4(m);
              out.push(v.x, v.y, v.z);
            }
          }
        }
      });
    }
    this.localTris = new Float32Array(out);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.localTris.slice(), 3));
    const edges = new THREE.EdgesGeometry(g, 25);
    g.dispose();
    this.gizmo.geometry.dispose();
    this.gizmo.geometry = edges;
  }
  sdf(p) { return this.shape.distance(p); }
  sphereCast(origin, dir, radius, maxDistance) { return this.shape.sphereCast(origin, dir, radius, maxDistance); }
  normalAt(p, dir) {
    const c = this.shape.closest(p);
    const n = p.clone().sub(c.point);
    if (n.lengthSq() > 1e-12) return n.normalize();
    if (c.tri < 0) return n.set(0, 1, 0);
    this.shape.normal(c.tri, n);
    if (dir && n.dot(dir) > 0) n.negate();
    return n;
  }
}

export class SphereCollider extends ColliderBase {
  static allowMultiple = true;
  static props = {
    center: { type: 'vec3', default: [0, 0, 0] },
    radius: { type: 'number', default: 0.5, min: 0, step: 0.05 },
  };
  makeGizmo() {
    const g = new THREE.Group();
    const ring = new THREE.EdgesGeometry(new THREE.CircleGeometry(1, 48));
    const m = new THREE.LineBasicMaterial({ color: COLLIDER_COLOR });
    const a = new THREE.LineSegments(ring, m), b = new THREE.LineSegments(ring, m), c = new THREE.LineSegments(ring, m);
    b.rotation.x = Math.PI / 2; c.rotation.y = Math.PI / 2;
    g.add(a, b, c);
    return g;
  }
  updateGizmo() { this.gizmo.position.fromArray(this.center); this.gizmo.scale.setScalar(Math.max(1e-4, this.radius)); }
  computeBounds() { this.worldRadius = this.radius * Math.max(this.worldScale.x, this.worldScale.y, this.worldScale.z); this.boundsRadius = this.worldRadius; }
  sdf(p) { return p.distanceTo(this.worldCenter) - this.worldRadius; }
}

export class CapsuleCollider extends ColliderBase {
  static allowMultiple = true;
  static props = {
    center: { type: 'vec3', default: [0, 0, 0] },
    radius: { type: 'number', default: 0.5, min: 0, step: 0.05 },
    height: { type: 'number', default: 2, min: 0, step: 0.05 },
  };
  makeGizmo() {
    return new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.CapsuleGeometry(1, 1, 4, 12), 30), new THREE.LineBasicMaterial({ color: COLLIDER_COLOR }));
  }
  updateGizmo() {
    // Rebuild so the hemispheres keep their shape at any height.
    const r = Math.max(1e-4, this.radius), len = Math.max(0, this.height - 2 * r);
    this.gizmo.geometry.dispose();
    this.gizmo.geometry = new THREE.EdgesGeometry(new THREE.CapsuleGeometry(r, len, 4, 12), 30);
    this.gizmo.position.fromArray(this.center);
  }
  computeBounds() {
    const s = Math.max(this.worldScale.x, this.worldScale.z);
    this.worldRadius = this.radius * s;
    this.halfLen = Math.max(0, this.height * this.worldScale.y / 2 - this.worldRadius);
    this.boundsRadius = this.halfLen + this.worldRadius;
  }
  sdf(p) { return sdCapsuleY(this.toLocal(p), this.halfLen, this.worldRadius); }
}

for (const cls of [MeshRenderer, ModelRenderer, Light, Camera, BoxCollider, SphereCollider, CapsuleCollider, MeshCollider, MenuScreen, LobbyScreen, CustomizeScreen]) Registry.register(cls);
