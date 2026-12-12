// Scene: owns the entity tree, runs component lifecycles and (de)serializes to JSON.
import * as THREE from 'three';
import { Entity } from './Entity.js';
import { MissingComponent } from './Registry.js';
import { readProps, cloneValue } from './Component.js';
import { Physics } from './Physics.js';
import { BakedLighting, LIGHTING_DEFAULTS } from './Lighting.js';
import { Sky, SKY_DEFAULTS } from './Sky.js';

export const DEFAULT_SETTINGS = {
  sky: { ...SKY_DEFAULTS },
  fog: false,
  fogColor: '#9ccbee',
  fogNear: 20,
  fogFar: 120,
  gravity: -9.81,
  lighting: { ...LIGHTING_DEFAULTS },
};

function makeSettings(saved = {}) {
  const s = structuredClone({ ...DEFAULT_SETTINGS, ...saved });
  s.lighting = { ...LIGHTING_DEFAULTS, ...(saved.lighting || {}) };
  // Older scenes stored a plain background color.
  s.sky = { ...SKY_DEFAULTS, ...(saved.background ? { color: saved.background } : {}), ...(saved.sky || {}) };
  delete s.background;
  return s;
}

const D2R = Math.PI / 180;

export class Scene {
  constructor(engine) {
    this.engine = engine;
    this.three = new THREE.Scene();
    this.roots = [];
    this.byId = new Map();
    this.settings = makeSettings();
    this.physics = new Physics(this);
    this.lighting = new BakedLighting(this);
    this.sky = new Sky(this);
    this.playing = false;
    this.time = 0;
    this._toStart = new Set();
    this._listeners = new Set();
    this._errored = new WeakMap();
    this.applySettings();
  }

  // ---- change notifications (hierarchy panel listens) ----
  onChange(fn) { this._listeners.add(fn); return () => this._listeners.delete(fn); }
  changed(kind = 'hierarchy') { for (const fn of this._listeners) fn(kind); }

  applySettings() {
    const s = this.settings;
    this.sky?.sync();
    const fogColor = s.sky.type === 'gradient' && s.sky.matchFog ? s.sky.horizonColor : s.fogColor;
    this.three.fog = s.fog ? new THREE.Fog(fogColor, s.fogNear, s.fogFar) : null;
    this.lighting?.sync();
  }

  // ---- entity management ----
  createEntity(name = 'GameObject', parent = null, id) {
    const e = new Entity(name, id);
    this.addEntity(e, parent);
    return e;
  }

  addEntity(e, parent = null, index = -1) {
    e.scene = this;
    this.byId.set(e.id, e);
    this._link(e, parent, index);
    for (const c of e.components) this._attachComponent(c);
    for (const child of e.children) if (!child.scene) this.addEntity(child, e);
    this.changed();
    return e;
  }

  _link(e, parent, index) {
    const list = parent ? parent.children : this.roots;
    if (index < 0 || index > list.length) list.push(e); else list.splice(index, 0, e);
    e.parent = parent;
    (parent ? parent.object : this.three).add(e.object);
  }

  _unlink(e) {
    const list = e.parent ? e.parent.children : this.roots;
    const i = list.indexOf(e);
    if (i >= 0) list.splice(i, 1);
    e.object.removeFromParent();
    e.parent = null;
  }

  // Re-parent, keeping the world transform like Unity does.
  setParent(e, parent, index = -1, keepWorld = true) {
    if (parent === e || (parent && parent.isDescendantOf(e))) return false;
    e.object.updateWorldMatrix(true, false);
    const world = e.object.matrixWorld.clone();
    this._unlink(e);
    this._link(e, parent, index);
    if (keepWorld) {
      const pm = parent ? (parent.object.updateWorldMatrix(true, false), parent.object.matrixWorld.clone().invert()) : new THREE.Matrix4();
      pm.multiply(world).decompose(e.object.position, e.object.quaternion, e.object.scale);
    }
    this.changed();
    return true;
  }

  destroy(e) {
    for (const child of [...e.children]) this.destroy(child);
    for (const c of [...e.components]) this._detachComponent(c);
    this._unlink(e);
    this.byId.delete(e.id);
    e.scene = null;
    this.changed();
  }

  findById(id) { return this.byId.get(id) || null; }
  find(name) { for (const e of this.entities()) if (e.name === name) return e; return null; }

  *entities(list = this.roots) {
    for (const e of list) { yield e; yield* this.entities(e.children); }
  }

  // ---- component lifecycle ----
  _attachComponent(c) {
    if (c instanceof MissingComponent) return;
    this._safe(c, 'onAttach');
    if (this.playing) this._toStart.add(c);
  }

  _detachComponent(c) {
    this._toStart.delete(c);
    if (c instanceof MissingComponent) return;
    this._safe(c, 'onDetach');
  }

  _safe(c, method, ...args) {
    try {
      return c[method](...args);
    } catch (err) {
      // Log each distinct error once per component so a broken update() doesn't flood the console.
      const key = `${method}:${err?.message}`;
      const seen = this._errored.get(c) || new Set();
      if (!seen.has(key)) {
        seen.add(key);
        this._errored.set(c, seen);
        console.error(`${c.typeName}.${method} on "${c.entity.name}": ${err?.message || err}`, err);
      }
    }
  }

  _liveComponents() {
    const out = [];
    for (const e of this.entities()) {
      if (!e.activeInHierarchy) continue;
      for (const c of e.components) if (c.enabled && !(c instanceof MissingComponent)) out.push(c);
    }
    return out;
  }

  startPlay() {
    this.playing = true;
    this.time = 0;
    this._toStart.clear();
    for (const e of this.entities()) for (const c of e.components) if (!(c instanceof MissingComponent)) this._toStart.add(c);
  }

  update(dt) {
    this.time += dt;
    this.physics.refresh();
    const comps = this._liveComponents();
    for (const c of comps) {
      if (this._toStart.has(c)) { this._toStart.delete(c); c._started = true; this._safe(c, 'start'); }
    }
    for (const c of comps) if (c._started) this._safe(c, 'update', dt);
    for (const c of comps) if (c._started) this._safe(c, 'lateUpdate', dt);
  }

  editorUpdate(dt) {
    for (const c of this._liveComponents()) if (c.constructor.runInEditor) this._safe(c, 'editorUpdate', dt);
  }

  // ---- serialization ----
  serializeEntity(e) {
    const o = e.object;
    return {
      id: e.id,
      name: e.name,
      parent: e.parent ? e.parent.id : null,
      active: e.active,
      ...(e.static ? { static: true } : {}),
      position: o.position.toArray().map(round),
      rotation: [o.rotation.x, o.rotation.y, o.rotation.z].map((r) => round(r / D2R)),
      scale: o.scale.toArray().map(round),
      components: e.components.map((c) =>
        c instanceof MissingComponent
          ? { type: c.missingType, enabled: c.data.enabled, props: cloneValue(c.data.props) }
          : { type: c.typeName, enabled: c.enabled, props: readProps(c) }),
    };
  }

  serialize() {
    return {
      version: 1,
      settings: structuredClone(this.settings),
      entities: [...this.entities()].map((e) => this.serializeEntity(e)),
    };
  }

  // Build entities from serialized data. Returns the created top-level entities.
  instantiate(entities, parent = null, { newIds = false } = {}) {
    const idMap = new Map();
    const created = [];
    const tops = [];
    for (const d of entities) {
      const e = new Entity(d.name, newIds ? undefined : d.id);
      idMap.set(d.id, e);
      const o = e.object;
      if (d.position) o.position.fromArray(d.position);
      if (d.rotation) o.rotation.set(d.rotation[0] * D2R, d.rotation[1] * D2R, d.rotation[2] * D2R);
      if (d.scale) o.scale.fromArray(d.scale);
      e.active = d.active !== false;
      e.static = !!d.static;
      const p = d.parent != null ? idMap.get(d.parent) : null;
      if (p) this._linkDetached(e, p); else tops.push(e);
      created.push([e, d]);
    }
    for (const e of tops) {
      e.scene = this;
      this._link(e, parent, -1);
    }
    // Register all, then attach components parent-first so children can find parents.
    for (const [e] of created) { e.scene = this; this.byId.set(e.id, e); }
    for (const [e, d] of created) {
      for (const cd of d.components || []) e.addComponent(cd.type, cd.props || {}, cd.enabled !== false);
    }
    this.changed();
    return tops;
  }

  _linkDetached(e, parent) {
    parent.children.push(e);
    e.parent = parent;
    parent.object.add(e.object);
  }

  clear() {
    for (const e of [...this.roots]) this.destroy(e);
    this.time = 0;
  }

  load(data) {
    this.clear();
    this.playing = false;
    this.settings = makeSettings(data?.settings || {});
    this.applySettings();
    this.instantiate(data?.entities || []);
  }
}

function round(n) { return Math.round(n * 1e5) / 1e5; }
