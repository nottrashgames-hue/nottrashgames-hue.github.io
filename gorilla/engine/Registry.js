// Component type registry. Built-ins register on import; project scripts register when loaded.
import { Component } from './Component.js';

const types = new Map();
const listeners = new Set();

export const Registry = {
  register(cls, name = Object.hasOwn(cls, 'typeName') ? cls.typeName : cls.name, source = 'builtin') {
    if (!(cls.prototype instanceof Component)) return false;
    cls.typeName = name;
    cls.source = source;
    types.set(name, cls);
    for (const fn of listeners) fn(name, cls);
    return true;
  },
  get(name) { return types.get(name); },
  has(name) { return types.has(name); },
  all() { return [...types.entries()].map(([name, cls]) => ({ name, cls, category: cls.category || 'Scripts' })); },
  onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
};

// Placeholder for a component whose script is missing or failed to load.
// Keeps the saved data so nothing is lost when the scene is saved again.
export class MissingComponent extends Component {
  static category = 'Hidden';
  constructor(entity, typeName, data) {
    super(entity);
    this.missingType = typeName;
    this.data = data;
  }
  get typeName() { return this.missingType; }
}
