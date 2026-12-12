// Base class for everything you attach to an Entity (like a MonoBehaviour in Unity).
//
//   import { Component } from '/gorilla/engine/Component.js';
//   export default class Spinner extends Component {
//     static props = { speed: { type: 'number', default: 90 } };
//     update(dt) { this.object.rotation.y += THREE.MathUtils.degToRad(this.speed) * dt; }
//   }
//
// Prop types: number, int, bool, string, color, vec3, enum (options: [...]),
//             asset (ext: ['.glb']), entity (stores an entity id).
//
// Lifecycle:
//   onAttach()          added to an entity (edit mode AND play mode) - build visuals here
//   onPropsChanged(key) a prop was edited in the inspector
//   start()             play mode begins (or the component was added during play)
//   update(dt)          every frame while playing
//   lateUpdate(dt)      after every update() ran - cameras, IK
//   editorUpdate(dt)    every frame in edit mode, only if static runInEditor = true
//   onDetach()          removed / entity destroyed / scene unloaded - clean up here

export class Component {
  static props = {};
  static category = 'Scripts';
  static runInEditor = false;
  static allowMultiple = true;

  constructor(entity) {
    this.entity = entity;
    this.enabled = true;
    this._started = false;
  }

  get object() { return this.entity.object; }
  get scene() { return this.entity.scene; }
  get engine() { return this.entity.scene?.engine; }
  get typeName() { return this.constructor.typeName || this.constructor.name; }

  getComponent(type) { return this.entity.getComponent(type); }
  getComponentInParent(type) {
    for (let e = this.entity; e; e = e.parent) { const c = e.getComponent(type); if (c) return c; }
    return null;
  }
  getComponentInChildren(type) {
    const stack = [this.entity];
    while (stack.length) {
      const e = stack.shift();
      const c = e.getComponent(type);
      if (c) return c;
      stack.push(...e.children);
    }
    return null;
  }
  // Resolve an 'entity' prop (stored as an id) to the Entity.
  ref(id) { return id ? this.scene?.findById(id) ?? null : null; }

  onAttach() {}
  onDetach() {}
  onPropsChanged(_key) {}
  start() {}
  update(_dt) {}
  lateUpdate(_dt) {}
  editorUpdate(_dt) {}
}

// Deep-ish copy of a prop value so arrays are never shared between instances.
export function cloneValue(v) {
  if (Array.isArray(v)) return v.map(cloneValue);
  if (v && typeof v === 'object') return JSON.parse(JSON.stringify(v));
  return v;
}

export function defaultFor(def) {
  if ('default' in def) return cloneValue(def.default);
  switch (def.type) {
    case 'number': case 'int': return 0;
    case 'bool': return false;
    case 'color': return '#ffffff';
    case 'vec3': return [0, 0, 0];
    case 'enum': return def.options?.[0] ?? '';
    default: return '';
  }
}

// Read every declared prop off a component into a plain object.
export function readProps(comp) {
  const out = {};
  for (const key of Object.keys(comp.constructor.props || {})) out[key] = cloneValue(comp[key]);
  return out;
}
