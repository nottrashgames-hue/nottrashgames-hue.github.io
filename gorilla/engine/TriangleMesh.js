// Collision shape made of triangles (for the Mesh Collider).
//
// Triangles are thin, two-sided surfaces: you can stand on a floor, lean on a wall or be inside a
// hollow hull like a spaceship. A bounding volume hierarchy keeps queries fast on big meshes.
//
//   distance(p)                -> unsigned distance to the nearest triangle
//   closest(p)                 -> { distance, point, tri }
//   sphereCast(o, dir, r, max) -> exact first-contact distance of a swept sphere, ignoring
//                                 triangles the sphere already overlaps at its start (like Unity)
import * as THREE from 'three';

const LEAF = 6;
const EPS = 1e-5;

export class TriangleMesh {
  // tris: Float32Array, 9 numbers (3 corners) per triangle, in world space.
  constructor(tris) {
    this.tris = tris;
    this.count = tris.length / 9;
    this.min = new THREE.Vector3(Infinity, Infinity, Infinity);
    this.max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
    this.order = new Uint32Array(this.count);
    for (let i = 0; i < this.count; i++) this.order[i] = i;
    this.root = this.count ? this.build(0, this.count) : null;
    if (this.root) { this.min.fromArray(this.root.min); this.max.fromArray(this.root.max); }
  }

  build(start, end) {
    const t = this.tris, o = this.order;
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    const cmin = [Infinity, Infinity, Infinity], cmax = [-Infinity, -Infinity, -Infinity];
    for (let k = start; k < end; k++) {
      const b = o[k] * 9;
      for (let a = 0; a < 3; a++) {
        const v0 = t[b + a], v1 = t[b + 3 + a], v2 = t[b + 6 + a];
        min[a] = Math.min(min[a], v0, v1, v2);
        max[a] = Math.max(max[a], v0, v1, v2);
        const c = (v0 + v1 + v2) / 3;
        cmin[a] = Math.min(cmin[a], c); cmax[a] = Math.max(cmax[a], c);
      }
    }
    const node = { min, max, start, end, left: null, right: null };
    if (end - start <= LEAF) return node;
    const axis = [0, 1, 2].reduce((m, a) => (cmax[a] - cmin[a] > cmax[m] - cmin[m] ? a : m), 0);
    const ids = Array.from(o.subarray(start, end));
    const cen = (i) => t[i * 9 + axis] + t[i * 9 + 3 + axis] + t[i * 9 + 6 + axis];
    ids.sort((x, y) => cen(x) - cen(y));
    o.set(ids, start);
    const mid = (start + end) >> 1;
    node.left = this.build(start, mid);
    node.right = this.build(mid, end);
    return node;
  }

  // Slide every triangle by (x, y, z), keeping the hierarchy (a moving platform: much cheaper than a rebuild).
  translate(x, y, z) {
    const t = this.tris, d = [x, y, z];
    for (let i = 0; i < t.length; i += 3) { t[i] += x; t[i + 1] += y; t[i + 2] += z; }
    const walk = (n) => { if (!n) return; for (let a = 0; a < 3; a++) { n.min[a] += d[a]; n.max[a] += d[a]; } walk(n.left); walk(n.right); };
    walk(this.root);
    this.min.add({ x, y, z }); this.max.add({ x, y, z });
  }

  // Nearest triangle to p.
  closest(p, maxDistance = Infinity) {
    const best = { distance: maxDistance, point: new THREE.Vector3(), tri: -1 };
    if (!this.root) return best;
    let best2 = maxDistance === Infinity ? Infinity : maxDistance * maxDistance;
    const stack = [this.root];
    while (stack.length) {
      const n = stack.pop();
      if (boxDist2(p, n) >= best2) continue;
      if (!n.left) {
        for (let k = n.start; k < n.end; k++) {
          const i = this.order[k];
          closestOnTri(p, this.tris, i * 9, _q);
          const d2 = _q.distanceToSquared(p);
          if (d2 < best2) { best2 = d2; best.point.copy(_q); best.tri = i; }
        }
      } else {
        const dl = boxDist2(p, n.left), dr = boxDist2(p, n.right);
        if (dl < dr) stack.push(n.right, n.left); else stack.push(n.left, n.right);
      }
    }
    best.distance = Math.sqrt(best2);
    return best;
  }

  distance(p) { return this.closest(p).distance; }

  normal(i, out = new THREE.Vector3()) {
    const t = this.tris, b = i * 9;
    _e1.set(t[b + 3] - t[b], t[b + 4] - t[b + 1], t[b + 5] - t[b + 2]);
    _e2.set(t[b + 6] - t[b], t[b + 7] - t[b + 1], t[b + 8] - t[b + 2]);
    return out.crossVectors(_e1, _e2).normalize();
  }

  // Exact swept-sphere test. dir must be unit length. Returns the distance travelled, or null.
  sphereCast(origin, dir, radius, maxDistance) {
    if (!this.root) return null;
    let bestT = maxDistance;
    let hit = false;
    const inv = [1 / dir.x, 1 / dir.y, 1 / dir.z];
    const skip2 = radius > EPS ? (radius - EPS) * (radius - EPS) : -1;
    const stack = [this.root];
    while (stack.length) {
      const n = stack.pop();
      if (!segmentHitsBox(origin, inv, bestT, n, radius)) continue;
      if (n.left) { stack.push(n.left, n.right); continue; }
      for (let k = n.start; k < n.end; k++) {
        const b = this.order[k] * 9;
        if (skip2 > 0) {
          closestOnTri(origin, this.tris, b, _q);
          if (_q.distanceToSquared(origin) < skip2) continue;   // already touching it: ignored
        }
        const t = sweepTri(origin, dir, radius, this.tris, b, bestT);
        if (t !== null && t <= bestT) { bestT = t; hit = true; }
      }
    }
    return hit ? bestT : null;
  }
}

// ---------------------------------------------------------------- helpers
const _q = new THREE.Vector3(), _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3();
const _e1 = new THREE.Vector3(), _e2 = new THREE.Vector3(), _n = new THREE.Vector3(), _m = new THREE.Vector3();
const _p = new THREE.Vector3(), _ab = new THREE.Vector3(), _ac = new THREE.Vector3(), _ap = new THREE.Vector3();
const _bp = new THREE.Vector3(), _cp = new THREE.Vector3();

function boxDist2(p, n) {
  let d = 0;
  for (let a = 0; a < 3; a++) {
    const v = a === 0 ? p.x : a === 1 ? p.y : p.z;
    if (v < n.min[a]) d += (n.min[a] - v) ** 2;
    else if (v > n.max[a]) d += (v - n.max[a]) ** 2;
  }
  return d;
}

// Does the segment origin + dir*[0, len] pass within `pad` of the box?
function segmentHitsBox(o, inv, len, n, pad) {
  let t0 = 0, t1 = len;
  const ov = [o.x, o.y, o.z];
  for (let a = 0; a < 3; a++) {
    const lo = n.min[a] - pad, hi = n.max[a] + pad;
    if (!isFinite(inv[a])) { if (ov[a] < lo || ov[a] > hi) return false; continue; }
    let ta = (lo - ov[a]) * inv[a], tb = (hi - ov[a]) * inv[a];
    if (ta > tb) [ta, tb] = [tb, ta];
    t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
    if (t0 > t1) return false;
  }
  return true;
}

// Closest point on triangle (tris[b..b+8]) to p (Ericson, Real-Time Collision Detection 5.1.5).
function closestOnTri(p, t, b, out) {
  _a.set(t[b], t[b + 1], t[b + 2]); _b.set(t[b + 3], t[b + 4], t[b + 5]); _c.set(t[b + 6], t[b + 7], t[b + 8]);
  _ab.subVectors(_b, _a); _ac.subVectors(_c, _a); _ap.subVectors(p, _a);
  const d1 = _ab.dot(_ap), d2 = _ac.dot(_ap);
  if (d1 <= 0 && d2 <= 0) return out.copy(_a);
  _bp.subVectors(p, _b);
  const d3 = _ab.dot(_bp), d4 = _ac.dot(_bp);
  if (d3 >= 0 && d4 <= d3) return out.copy(_b);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return out.copy(_a).addScaledVector(_ab, d1 / (d1 - d3));
  _cp.subVectors(p, _c);
  const d5 = _ab.dot(_cp), d6 = _ac.dot(_cp);
  if (d6 >= 0 && d5 <= d6) return out.copy(_c);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return out.copy(_a).addScaledVector(_ac, d2 / (d2 - d6));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    return out.copy(_b).addScaledVector(_c.clone().sub(_b), w);
  }
  const denom = 1 / (va + vb + vc);
  return out.copy(_a).addScaledVector(_ab, vb * denom).addScaledVector(_ac, vc * denom);
}

// First t in [0, maxT] where a sphere of radius r at o + d*t touches the triangle, or null.
function sweepTri(o, d, r, t, b, maxT) {
  _a.set(t[b], t[b + 1], t[b + 2]); _b.set(t[b + 3], t[b + 4], t[b + 5]); _c.set(t[b + 6], t[b + 7], t[b + 8]);
  _e1.subVectors(_b, _a); _e2.subVectors(_c, _a);
  _n.crossVectors(_e1, _e2);
  const nl = _n.length();
  if (nl < 1e-12) return null;              // degenerate
  _n.divideScalar(nl);
  let best = null;
  // 1) the face: approach the plane from whichever side we start on
  const dist0 = _m.subVectors(o, _a).dot(_n);
  const side = dist0 >= 0 ? 1 : -1;
  const approach = -d.dot(_n) * side;       // speed towards the plane
  if (approach > 1e-12) {
    const tf = (Math.abs(dist0) - r) / approach;
    if (tf >= -EPS && tf <= maxT) {
      _p.copy(o).addScaledVector(d, Math.max(0, tf)).addScaledVector(_n, -r * side);
      if (insideTri(_p)) return Math.max(0, tf);   // a face hit is always the first contact
    }
  }
  if (r <= EPS) return null;
  // 2) edges (capsules) and 3) corners (spheres)
  const edge = (p0, p1) => {
    const ed = _ab.subVectors(p1, p0), m = _ap.subVectors(o, p0);
    const dd = ed.dot(ed), nd = d.dot(ed), md = m.dot(ed), mn = m.dot(d), mm = m.dot(m);
    const A = dd - nd * nd, B = dd * mn - nd * md, C = dd * (mm - r * r) - md * md;
    if (Math.abs(A) < 1e-12) return;
    const disc = B * B - A * C;
    if (disc < 0) return;
    const te = (-B - Math.sqrt(disc)) / A;
    if (te < 0 || te > maxT || (best !== null && te >= best)) return;
    const s = (md + te * nd) / dd;
    if (s >= 0 && s <= 1) best = te;
  };
  const corner = (v) => {
    const m = _ap.subVectors(o, v);
    const bb = m.dot(d), cc = m.dot(m) - r * r;
    if (cc < 0) return;
    const disc = bb * bb - cc;
    if (disc < 0) return;
    const tv = -bb - Math.sqrt(disc);
    if (tv >= 0 && tv <= maxT && (best === null || tv < best)) best = tv;
  };
  const A = _a.clone(), B = _b.clone(), C = _c.clone();
  edge(A, B); edge(B, C); edge(C, A);
  corner(A); corner(B); corner(C);
  return best;
}

function insideTri(p) {
  // uses _a, _b, _c, _n from sweepTri
  const e0 = _ab.subVectors(_b, _a), e1 = _ac.subVectors(_c, _b), e2 = _bp.subVectors(_a, _c);
  const c0 = _cp.subVectors(p, _a).cross(e0).dot(_n);
  const c1 = _cp.subVectors(p, _b).cross(e1).dot(_n);
  const c2 = _cp.subVectors(p, _c).cross(e2).dot(_n);
  return (c0 <= 1e-9 && c1 <= 1e-9 && c2 <= 1e-9) || (c0 >= -1e-9 && c1 >= -1e-9 && c2 >= -1e-9);
}
