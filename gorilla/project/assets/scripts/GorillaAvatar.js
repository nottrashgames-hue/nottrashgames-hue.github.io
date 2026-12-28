// Puts a rigged model on a GorillaPlayer: the body follows the head, and two-bone IK
// bends each arm so the hand bone lands on the player's (collision-held) hand position.
//
// Put this on the entity that has the ModelRenderer (a child of the GorillaPlayer).
// Bone names are the names in your model file; defaults match the imported gorilla rig.
import * as THREE from 'three';
import { Component } from '/gorilla/engine/Component.js';

const UP = new THREE.Vector3(0, 1, 0);
const D2R = Math.PI / 180;

export default class GorillaAvatar extends Component {
  static category = 'Gorilla';
  static allowMultiple = false;
  static props = {
    player: { type: 'entity', default: '', tooltip: 'The GorillaPlayer to follow (empty = nearest parent with one)' },
    modelScale: { type: 'number', default: 0.5, min: 0.01, step: 0.01, tooltip: 'Size on desktop. In VR the avatar is sized so its eyes are at the player\'s head height (VR Head Height × Player Scale × Body Scale) with its feet on the ground.' },
    eyeOffset: { type: 'vec3', default: [0, 1.45, 0.28], tooltip: 'Where the eyes are in model space (unscaled)' },
    bodyTurnSpeed: { type: 'number', default: 540, min: 0, step: 10, tooltip: 'Degrees/second the body turns toward the head (0 = instant)' },
    headPitchLimit: { type: 'number', default: 60, min: 0, max: 90 },
    hideHeadInFirstPerson: { type: 'bool', default: true },
    armsOnlyInFirstPerson: { type: 'bool', default: true, tooltip: 'In first person (and always in VR) you see only your own arms; the rest of your body is hidden from you. Other players always see all of it' },

    headBone: { type: 'string', default: 'Head', header: 'Bones' },
    leftUpperArm: { type: 'string', default: 'UpperArm.L' },
    leftForearm: { type: 'string', default: 'LowerArm.L' },
    leftHand: { type: 'string', default: 'Hand.L' },
    rightUpperArm: { type: 'string', default: 'UpperArm.R' },
    rightForearm: { type: 'string', default: 'LowerArm.R' },
    rightHand: { type: 'string', default: 'Hand.R' },

    leftElbowHint: { type: 'vec3', default: [0.6, -0.5, -1], header: 'Arm IK', tooltip: 'Direction the left elbow points (model space)' },
    rightElbowHint: { type: 'vec3', default: [-0.6, -0.5, -1] },
    handLift: { type: 'number', default: 0.03, min: -0.2, max: 0.2, step: 0.005, tooltip: 'Raise the visual hands so they sit on surfaces instead of in them' },
    forearmRoll: { type: 'number', default: 0.75, min: 0, max: 1, step: 0.05, tooltip: 'VR: how much of a hand roll the forearm does (like a real arm). The rest happens at the wrist; all at the wrist pinches it' },
    wristBendLimit: { type: 'number', default: 70, min: 10, max: 120, step: 1, tooltip: 'VR: the furthest the wrist bends (degrees), so hands never fold back unnaturally' },
    fitArmsInVR: { type: 'bool', default: true, tooltip: 'VR: the avatar\'s arms are made the length of the player\'s arms (real arm × Player Scale), so your arms fill the model\'s arms and you don\'t feel small inside it' },

    tintMaterial: { type: 'string', default: 'Body', header: 'Player Colour', tooltip: 'Material that takes the player\'s chosen colour (empty = none). Your own avatar uses your saved colour; other players\' avatars use theirs.' },
  };

  start() {
    // remoteSource: set by GorillaNetwork for other players (head, yaw, pitch and hands from the network)
    this.playerComp = this.remoteSource || this.ref(this.player)?.getComponent('GorillaPlayer') || this.getComponentInParent('GorillaPlayer');
    if (!this.playerComp) { console.warn(`GorillaAvatar on "${this.entity.name}" has no GorillaPlayer to follow.`); return; }
    this.model = this.getComponent('ModelRenderer');
    if (!this.model) { console.warn('GorillaAvatar needs a ModelRenderer on the same entity.'); return; }
    this.bodyYaw = null;
    this.model.ready.then(() => this.bind());
    // your own avatar wears your saved colour (other players' colours come from GorillaNetwork)
    if (!this.remoteSource) {
      const profile = this.engine.profile;
      this.setTint(profile.color);
      this._offProfile = profile.on('change', (p) => this.setTint(p.color));
    }
    // hats, things in the hands, the badge (Cosmetics.js). Other players': outfit and role come from GorillaNetwork
    if (!this.getComponent('PlayerCosmetics')) this.entity.addComponent('PlayerCosmetics');
  }

  onDetach() { this._offProfile?.(); }

  // Colour the Tint Material (e.g. the hoodie). Each avatar gets its own copy of the material.
  setTint(hex) {
    this._tint = hex;
    this._tintRoot = null;   // apply on the next frame (the model may still be loading)
  }

  applyTint() {
    const root = this.model?.root;
    this._tintRoot = root;
    if (!root || !this._tint || !this.tintMaterial) return;
    this._owned ||= new WeakSet();
    root.traverse((o) => {
      if (!o.isMesh) return;
      const multi = Array.isArray(o.material);
      const mats = multi ? [...o.material] : [o.material];
      let changed = false;
      mats.forEach((m, k) => {
        const slot = o.userData.slotNames?.[k] ?? m?.name;
        if (!m || (slot !== this.tintMaterial && m.name !== this.tintMaterial)) return;
        if (!this._owned.has(m)) { mats[k] = m.clone(); this._owned.add(mats[k]); changed = true; }
        mats[k].color.set(this._tint);
      });
      if (changed) o.material = multi ? mats : mats[0];
    });
  }

  bind() {
    const find = (name) => {
      const b = this.model.findNode(name);
      if (!b) console.warn(`GorillaAvatar: bone "${name}" not found in ${this.model.model}`);
      return b;
    };
    const arm = (u, f, h, hint) => {
      const bones = [find(u), find(f), find(h)];
      if (bones.some((b) => !b)) return null;
      return { upper: bones[0], fore: bones[1], hand: bones[2], rest: bones.map((b) => b.quaternion.clone()), restPos: [bones[1].position.clone(), bones[2].position.clone()], hint };
    };
    this.arms = [
      arm(this.leftUpperArm, this.leftForearm, this.leftHand, 'leftElbowHint'),
      arm(this.rightUpperArm, this.rightForearm, this.rightHand, 'rightElbowHint'),
    ];
    this.head = find(this.headBone);
    this.headRest = this.head?.quaternion.clone();

    // The model's arm length (shoulder → elbow → hand, model units), to fit its arms to the player's.
    this.object.updateMatrixWorld(true);
    const unit = this.object.getWorldScale(new THREE.Vector3()).x || 1;
    const lens = this.arms.filter(Boolean).map((a) => {
      const [u, f, h] = [a.upper, a.fore, a.hand].map((b) => b.getWorldPosition(new THREE.Vector3()));
      return (u.distanceTo(f) + f.distanceTo(h)) / unit;
    });
    this.modelArm = lens.length ? Math.max(...lens) : 0;
    // the right shoulder relative to the eyes (model units, model faces +Z)
    const r = this.arms[1] || this.arms[0];
    this.shoulderFromEye = r ? this.object.worldToLocal(r.upper.getWorldPosition(new THREE.Vector3())).sub(new THREE.Vector3().fromArray(this.eyeOffset)) : null;
  }

  // How much the arm bones are lengthened (>1) or shortened (<1) so the avatar's arms are the
  // player's arms. Other players' avatars use what their owner sent.
  armFitFor(p, s) {
    if (this.remoteSource) return p.armFit > 0 ? p.armFit : 1;
    if (!p.vr || !this.fitArmsInVR || !(this.modelArm > 0) || !(p.armLength > 0)) return 1;
    // The player's arm, plus how far the model's shoulder is from where the player's shoulder is
    // (gorilla shoulders sit lower), so the avatar's hands reach wherever the player's hands go.
    let want = p.armLength;
    if (this.shoulderFromEye) {
      const k = p.armLength / 0.64;   // a person's shoulder sits ~0.19 m to the side, 0.25 m below and 0.06 m behind the eyes
      const yours = new THREE.Vector3(Math.sign(this.shoulderFromEye.x || -1) * 0.19, -0.25, -0.06).multiplyScalar(k);
      want += this.shoulderFromEye.clone().multiplyScalar(s).distanceTo(yours);
    }
    return THREE.MathUtils.clamp(want / (this.modelArm * s), 0.3, 2);
  }

  lateUpdate(dt) {
    if (this._tint && this.model?.root && this._tintRoot !== this.model.root) this.applyTint();
    const p = this.playerComp;
    if (!p || !this.arms || !p.lastHand) return;

    // Body yaw eases toward the head yaw (model faces +Z, the camera looks down -Z, hence + PI).
    const target = p.yaw + Math.PI;
    if (this.bodyYaw === null || this.bodyTurnSpeed <= 0) this.bodyYaw = target;
    else {
      const diff = Math.atan2(Math.sin(target - this.bodyYaw), Math.cos(target - this.bodyYaw));
      const maxStep = this.bodyTurnSpeed * D2R * dt;
      this.bodyYaw += Math.abs(diff) > 70 * D2R ? diff - Math.sign(diff) * 70 * D2R : THREE.MathUtils.clamp(diff, -maxStep, maxStep);
    }
    const q = new THREE.Quaternion().setFromAxisAngle(UP, this.bodyYaw);
    const s = this.currentScale = this.scaleFor(p);
    const eye = new THREE.Vector3().fromArray(this.eyeOffset).multiplyScalar(s).applyQuaternion(q);
    this.entity.setWorldPose(p.headPosition().sub(eye), q);
    this.object.scale.setScalar(s);

    // Reset to the bind pose (arms fitted to the player's length), then pose the head and solve the arms.
    const k = this.armFit = this.armFitFor(p, s);
    for (const a of this.arms) if (a) {
      a.upper.quaternion.copy(a.rest[0]); a.fore.quaternion.copy(a.rest[1]); a.hand.quaternion.copy(a.rest[2]);
      a.fore.position.copy(a.restPos[0]).multiplyScalar(k); a.hand.position.copy(a.restPos[1]).multiplyScalar(k);
    }
    if (this.head) {
      const pitch = THREE.MathUtils.clamp(-p.pitch, -this.headPitchLimit * D2R, this.headPitchLimit * D2R);
      const yawOff = Math.atan2(Math.sin(target - this.bodyYaw), Math.cos(target - this.bodyYaw));
      this.head.quaternion.copy(this.headRest).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, yawOff, 0, 'YXZ')));
      this.head.scale.setScalar((p.firstPerson || p.uiFirstPerson) && this.hideHeadInFirstPerson ? 1e-4 : 1);
    }
    if (!this.remoteSource) this.showArmsOnly(this.armsOnlyInFirstPerson && (p.firstPerson || p.uiFirstPerson));
    this.object.updateMatrixWorld(true);

    for (let i = 0; i < 2; i++) {
      const a = this.arms[i];
      if (!a) continue;
      const tgt = p.lastHand[i].clone().addScaledVector(UP, this.handLift);
      stretchArm(a, tgt);
      const hint = new THREE.Vector3().fromArray(this[a.hint]).applyQuaternion(q).normalize();
      solveTwoBone(a, tgt, hint);
      if (p.vr && p.handQuat) poseWrist(a, p.handQuat[i], this.forearmRoll, this.wristBendLimit * D2R);
    }
  }
}

// ---------------------------------------------------------------- your own body
// Your own avatar gets its own copy of the meshes with the arm triangles (upper arm, forearm, hand
// and anything below them) sorted first, so hiding the body is just drawing fewer triangles.
// Other players' avatars keep the shared meshes and are always drawn whole.
GorillaAvatar.prototype.showArmsOnly = function (on) {
  const root = this.model?.root;
  this.armsOnly = !!on;
  if (!root) return;
  if (this._splitRoot !== root) {
    const armRoots = (this.arms || []).filter(Boolean).map((a) => a.upper);
    if (!armRoots.length) return;
    this._splitRoot = root;
    this._split = [];
    root.traverse((o) => { if (o.isSkinnedMesh && o.skeleton) this._split.push(splitArms(o, armRoots)); });
  }
  for (const m of this._split) m.geometry.setDrawRange(0, on ? m.armCount : Infinity);
};

function splitArms(mesh, armRoots) {
  const isArm = mesh.skeleton.bones.map((b) => { for (let o = b; o; o = o.parent) if (armRoots.includes(o)) return true; return false; });
  const g = mesh.geometry = mesh.geometry.clone();
  const n = g.attributes.position.count;
  const si = g.attributes.skinIndex, sw = g.attributes.skinWeight;
  const armVert = new Uint8Array(n);
  for (let v = 0; v < n; v++) {
    let w = 0;
    for (let k = 0; k < si.itemSize; k++) if (isArm[si.getComponent(v, k)]) w += sw.getComponent(v, k);
    armVert[v] = w >= 0.5 ? 1 : 0;
  }
  const idx = g.index ? Array.from(g.index.array) : Array.from({ length: n }, (_, i) => i);
  const arms = [], rest = [];
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const tri = [idx[t], idx[t + 1], idx[t + 2]];
    (armVert[tri[0]] && armVert[tri[1]] && armVert[tri[2]] ? arms : rest).push(...tri);
  }
  const all = arms.concat(rest);
  g.setIndex(n > 65535 ? new THREE.Uint32BufferAttribute(all, 1) : new THREE.Uint16BufferAttribute(all, 1));
  g.clearGroups();
  return { geometry: g, armCount: arms.length };
}

// ---------------------------------------------------------------- size
// Desktop: Model Scale. VR: the eyes at the player's head height (VR Head Height × Player Scale × Body Scale)
// with the feet on the ground, so the avatar grows with the player. Other players' avatars use the size
// their owner sent.
GorillaAvatar.prototype.scaleFor = function (p) {
  if (this.remoteSource) return p.scale > 0 ? p.scale : this.modelScale;
  const eyeY = this.eyeOffset[1];
  if (!p.vr || !(p.headHeight > 0) || !(eyeY > 0)) return this.modelScale;
  return THREE.MathUtils.clamp(p.headHeight / eyeY, 0.05, 3);
};

// ---------------------------------------------------------------- wrist
// Turn the hand to the controller's orientation the way a real arm does: the roll around the
// forearm is shared between the forearm (most of it) and the wrist, and the wrist's bend is
// limited. (Putting the whole roll on the wrist twists the skin there into a pinch.)
function poseWrist(arm, want, share, limit) {
  const H0 = arm.hand.getWorldQuaternion(new THREE.Quaternion());    // hand in line with the forearm
  const F = arm.fore.getWorldQuaternion(new THREE.Quaternion());
  const axis = arm.hand.getWorldPosition(new THREE.Vector3()).sub(arm.fore.getWorldPosition(new THREE.Vector3())).normalize();
  // the turn from a straight wrist to the controller, split into roll (around the forearm) and bend
  const delta = want.clone().multiply(H0.clone().invert());
  const along = axis.x * delta.x + axis.y * delta.y + axis.z * delta.z;
  const roll = new THREE.Quaternion(axis.x * along, axis.y * along, axis.z * along, delta.w);
  if (roll.lengthSq() < 1e-12) roll.identity(); else roll.normalize();
  if (roll.w < 0) roll.set(-roll.x, -roll.y, -roll.z, -roll.w);
  let bend = delta.clone().multiply(roll.clone().invert());
  if (bend.w < 0) bend.set(-bend.x, -bend.y, -bend.z, -bend.w);
  const angle = 2 * Math.acos(Math.min(1, bend.w));
  if (angle > limit) bend = new THREE.Quaternion().slerp(bend, limit / angle);
  // the forearm turns about its own length, so the wrist stays where the IK put it
  setWorldQuaternion(arm.fore, new THREE.Quaternion().slerp(roll, share).multiply(F));
  setWorldQuaternion(arm.hand, bend.multiply(roll).multiply(H0));
}

// ---------------------------------------------------------------- two-bone IK
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3();

// A hand far out of reach (stretched to a menu): lengthen the arm so it gets there. A little out of
// reach leaves the arm as it is, just straight.
function stretchArm(arm, target) {
  const A = arm.upper.getWorldPosition(_a), B = arm.fore.getWorldPosition(_b), C = arm.hand.getWorldPosition(_c);
  const r = A.distanceTo(target) / Math.max(1e-4, A.distanceTo(B) + B.distanceTo(C));
  if (r <= 1.1) return;
  const k = 1 + (r * 1.001 - 1) * Math.min(1, (r - 1.1) / 0.25);
  arm.fore.position.multiplyScalar(k); arm.hand.position.multiplyScalar(k);
  arm.upper.updateMatrixWorld(true);
}

function solveTwoBone(arm, target, hint) {
  const A = arm.upper.getWorldPosition(new THREE.Vector3());
  const B = arm.fore.getWorldPosition(new THREE.Vector3());
  const C = arm.hand.getWorldPosition(new THREE.Vector3());
  const l1 = A.distanceTo(B), l2 = B.distanceTo(C);
  const toT = target.clone().sub(A);
  const d = THREE.MathUtils.clamp(toT.length(), Math.abs(l1 - l2) + 1e-4, (l1 + l2) * 0.9995);
  const dir = toT.lengthSq() > 1e-10 ? toT.normalize() : new THREE.Vector3(0, -1, 0);

  // Elbow lies in the plane of (shoulder→target) and the hint direction.
  const bend = hint.clone().addScaledVector(dir, -hint.dot(dir));
  if (bend.lengthSq() < 1e-8) bend.set(0, -1, 0).addScaledVector(dir, -dir.y);
  bend.normalize();
  const cosA = THREE.MathUtils.clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1);
  const elbow = A.clone().addScaledVector(dir, l1 * cosA).addScaledVector(bend, l1 * Math.sqrt(1 - cosA * cosA));
  const reach = A.clone().addScaledVector(dir, d);

  aimBone(arm.upper, B, elbow);
  aimBone(arm.fore, arm.hand.getWorldPosition(C), reach);
}

// Rotate a bone so the direction to its child points at a world position.
function aimBone(bone, childWorld, desiredWorld) {
  const origin = bone.getWorldPosition(_a);
  const cur = _b.copy(childWorld).sub(origin).normalize();
  const want = _c.copy(desiredWorld).sub(origin).normalize();
  const delta = new THREE.Quaternion().setFromUnitVectors(cur, want);
  const world = bone.getWorldQuaternion(new THREE.Quaternion());
  setWorldQuaternion(bone, delta.multiply(world));
}

function setWorldQuaternion(bone, worldQuat) {
  const parentQ = bone.parent.getWorldQuaternion(new THREE.Quaternion());
  bone.quaternion.copy(parentQ.invert().multiply(worldQuat));
  bone.updateMatrixWorld(true);
}
