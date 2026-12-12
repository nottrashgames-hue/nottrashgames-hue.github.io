// Collision queries against static colliders.
//
// Every collider exposes an exact signed distance function (sdf). Casts are done by
// sphere tracing that function, which gives exact first-contact distances for boxes,
// spheres and capsules without any physics library.
//
// Like Unity: a sphereCast/raycast ignores colliders it already overlaps at its start.
import * as THREE from 'three';

const _p = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const EPS = 1e-5;

export class Physics {
  constructor(scene) {
    this.scene = scene;
    this.colliders = new Set();
  }

  add(c) { this.colliders.add(c); c.updateCache?.(); }
  remove(c) { this.colliders.delete(c); }

  // Recompute world-space caches (called once per frame before updates).
  refresh() { for (const c of this.colliders) c.updateCache(); }

  isActive(c) { return c.enabled && c.entity.activeInHierarchy && !c.isTrigger; }

  // True while a collider's model is still downloading (its surfaces don't exist yet).
  // Players should wait for this, or they fall through floors that haven't loaded.
  get loading() {
    for (const c of this.colliders) if (this.isActive(c) && c.pending) return true;
    return false;
  }

  /**
   * Sweep a sphere from origin along direction.
   * @returns {{distance:number, point:THREE.Vector3, normal:THREE.Vector3, collider, entity}|null}
   */
  sphereCast(origin, direction, radius, maxDistance, filter = null) {
    const len = direction.length();
    if (len < 1e-9 || maxDistance < 0) return null;
    const dir = _a.copy(direction).divideScalar(len);
    let bestT = Infinity;
    let best = null;
    for (const c of this.colliders) {
      if (!this.isActive(c) || (filter && !filter(c))) continue;
      if (segmentPointDistance(origin, dir, maxDistance, c.boundsCenter) > c.boundsRadius + radius) continue;
      if (c.sphereCast) {   // mesh colliders sweep exactly, and ignore only the triangles already touched
        const t = c.sphereCast(origin, dir, radius, Math.min(maxDistance, bestT));
        if (t !== null && t < bestT) { bestT = t; best = c; }
        continue;
      }
      if (c.sdf(origin) < radius - EPS) continue; // already overlapping at the start: ignored
      const t = march(c, origin, dir, radius, Math.min(maxDistance, bestT));
      if (t !== null && t < bestT) { bestT = t; best = c; }
    }
    if (!best) return null;
    const center = new THREE.Vector3().copy(origin).addScaledVector(dir, bestT);
    const normal = this.normalAt(best, center, dir);
    const point = center.clone().addScaledVector(normal, -radius);
    return { distance: bestT, point, normal, collider: best, entity: best.entity };
  }

  raycast(origin, direction, maxDistance, filter = null) {
    return this.sphereCast(origin, direction, 0, maxDistance, filter);
  }

  // Signed distance from p to the nearest active collider.
  distance(p, filter = null) {
    let d = Infinity, hit = null;
    for (const c of this.colliders) {
      if (!this.isActive(c) || (filter && !filter(c))) continue;
      const cd = c.sdf(p);
      if (cd < d) { d = cd; hit = c; }
    }
    return { distance: d, collider: hit };
  }

  // Every collider the sphere overlaps, with the direction to push the sphere out.
  overlapSphere(center, radius, filter = null) {
    const out = [];
    for (const c of this.colliders) {
      if (!this.isActive(c) || (filter && !filter(c))) continue;
      if (center.distanceTo(c.boundsCenter) > c.boundsRadius + radius) continue;
      const d = c.sdf(center);
      if (d < radius) out.push({ collider: c, entity: c.entity, distance: d, depth: radius - d, normal: this.normalAt(c, center) });
    }
    return out;
  }

  normalAt(c, p, dir = null) {
    if (c.normalAt) return c.normalAt(p, dir);
    const h = 1e-4;
    const n = new THREE.Vector3(
      c.sdf(_b.set(p.x + h, p.y, p.z)) - c.sdf(_b.set(p.x - h, p.y, p.z)),
      c.sdf(_b.set(p.x, p.y + h, p.z)) - c.sdf(_b.set(p.x, p.y - h, p.z)),
      c.sdf(_b.set(p.x, p.y, p.z + h)) - c.sdf(_b.set(p.x, p.y, p.z - h)),
    );
    if (n.lengthSq() < 1e-14) return n.set(0, 1, 0);
    return n.normalize();
  }
}

function march(c, origin, dir, radius, maxDistance) {
  let t = 0;
  for (let i = 0; i < 160; i++) {
    _p.copy(origin).addScaledVector(dir, t);
    const d = c.sdf(_p) - radius;
    if (d < EPS) return t;
    t += d;
    if (t > maxDistance) return null;
  }
  return null;
}

function segmentPointDistance(origin, dir, length, point) {
  const t = Math.max(0, Math.min(length, _b.copy(point).sub(origin).dot(dir)));
  return _b.copy(origin).addScaledVector(dir, t).distanceTo(point);
}

// ---- SDF helpers used by collider components ----
const _q = new THREE.Vector3();
export function sdBox(localPoint, half) {
  _q.set(Math.abs(localPoint.x) - half.x, Math.abs(localPoint.y) - half.y, Math.abs(localPoint.z) - half.z);
  const outside = Math.hypot(Math.max(_q.x, 0), Math.max(_q.y, 0), Math.max(_q.z, 0));
  const inside = Math.min(Math.max(_q.x, _q.y, _q.z), 0);
  return outside + inside;
}

export function sdCapsuleY(localPoint, halfHeight, radius) {
  const y = Math.max(-halfHeight, Math.min(halfHeight, localPoint.y));
  return Math.hypot(localPoint.x, localPoint.y - y, localPoint.z) - radius;
}
