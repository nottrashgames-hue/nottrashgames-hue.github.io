// An Entity is a node in the scene (a GameObject in Unity terms): a Three.js Group
// for its transform, a list of components and a list of child entities.
import * as THREE from 'three';
import { Registry, MissingComponent } from './Registry.js';
import { defaultFor, cloneValue } from './Component.js';

let counter = 0;
export function newId() {
  return Date.now().toString(36) + (counter++).toString(36) + Math.random().toString(36).slice(2, 6);
}

const _m = new THREE.Matrix4();

export class Entity {
  constructor(name = 'GameObject', id = newId()) {
    this.id = id;
    this._name = name;
    this.object = new THREE.Group();
    this.object.name = name;
    this.object.userData.entity = this;
    this.components = [];
    this.children = [];
    this.parent = null;
    this.scene = null;
    this._active = true;
    this.static = false; // never moves: included in baked lighting (Unity's Static flag)
  }

  get name() { return this._name; }
  set name(v) { this._name = v; this.object.name = v; }

  get active() { return this._active; }
  set active(v) { this._active = !!v; this.object.visible = !!v; }
  get activeInHierarchy() {
    for (let e = this; e; e = e.parent) if (!e._active) return false;
    return true;
  }

  addComponent(type, props = {}, enabled = true) {
    const cls = typeof type === 'string' ? Registry.get(type) : type;
    let comp;
    if (!cls) {
      comp = new MissingComponent(this, type, { props: cloneValue(props), enabled });
    } else {
      comp = new cls(this);
      for (const [k, def] of Object.entries(cls.props || {})) comp[k] = k in props ? cloneValue(props[k]) : defaultFor(def);
      comp.enabled = enabled;
    }
    this.components.push(comp);
    if (this.scene) this.scene._attachComponent(comp);
    return comp;
  }

  removeComponent(comp) {
    const i = this.components.indexOf(comp);
    if (i < 0) return;
    if (this.scene) this.scene._detachComponent(comp);
    this.components.splice(i, 1);
  }

  getComponent(type) {
    return this.components.find((c) => matches(c, type)) || null;
  }

  getComponents(type) {
    return this.components.filter((c) => matches(c, type));
  }

  // World-space helpers
  getWorldPosition(target = new THREE.Vector3()) { this.object.updateWorldMatrix(true, false); return this.object.getWorldPosition(target); }
  getWorldQuaternion(target = new THREE.Quaternion()) { this.object.updateWorldMatrix(true, false); return this.object.getWorldQuaternion(target); }

  // Place this entity at a world position / rotation regardless of its parent.
  setWorldPose(position, quaternion) {
    const o = this.object;
    const parent = o.parent;
    if (!parent) {
      if (position) o.position.copy(position);
      if (quaternion) o.quaternion.copy(quaternion);
      return;
    }
    parent.updateWorldMatrix(true, false);
    _m.copy(parent.matrixWorld).invert();
    if (position) o.position.copy(position).applyMatrix4(_m);
    if (quaternion) {
      const pq = new THREE.Quaternion();
      parent.getWorldQuaternion(pq);
      o.quaternion.copy(pq.invert().multiply(quaternion));
    }
  }

  isDescendantOf(other) {
    for (let e = this.parent; e; e = e.parent) if (e === other) return true;
    return false;
  }
}

function matches(c, type) {
  if (c instanceof MissingComponent) return false;
  if (typeof type === 'string') return c.typeName === type;
  return c instanceof type;
}
