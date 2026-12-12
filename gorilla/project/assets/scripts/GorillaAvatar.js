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
    modelScale: { type: 'number', default: 0.5, min: 0.01, step: 0.01, tooltip: 'Size on desktop. In VR the avatar is sized so its arms match the player\'s real arms instead.' },
    vrArmRatio: { type: 'number', default: 0.4, min: 0.2, max: 0.8, step: 0.01, tooltip: 'VR: the player\'s arm length (shoulder to hand) as a fraction of their eye height. The avatar is sized so its arms are that long.' },
    eyeOffset: { type: 'vec3', default: [0, 1.45, 0.28], tooltip: 'Where the eyes are in model space (unscaled)' },
    bodyTurnSpeed: { type: 'number', default: 540, min: 0, step: 10, tooltip: 'Degrees/second the body turns toward the head (0 = instant)' },
    headPitchLimit: { type: 'number', default: 60, min: 0, max: 90 },
    hideHeadInFirstPerson: { type: 'bool', default: true },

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
      return { upper: bones[0], fore: bones[1], hand: bones[2], rest: bones.map((b) => b.quaternion.clone()), hint };
    };
    this.arms = [
      arm(this.leftUpperArm, this.leftForearm, this.leftHand, 'leftElbowHint'),
      arm(this.rightUpperArm, this.rightForearm, this.rightHand, 'rightElbowHint'),
    ];
    this.head = find(this.headBone);
    this.headRest = this.head?.quaternion.clone();

    // Measure the model's arm (shoulder → elbow → hand) in model units, in its bind pose.
    this.object.updateMatrixWorld(true);
    const unit = this.object.getWorldScale(new THREE.Vector3()).x || 1;
    const lens = this.arms.filter(Boolean).map((a) => {
      const [u, f, h] = [a.upper, a.fore, a.hand].map((b) => b.getWorldPosition(new THREE.Vector3()));
      return (u.distanceTo(f) + f.distanceTo(h)) / unit;
    });
    this.modelArmLength = lens.length ? Math.max(...lens) : 0;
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

    // Reset to the bind pose, then pose the head and solve the arms.
    for (const a of this.arms) if (a) { a.upper.quaternion.copy(a.rest[0]); a.fore.quaternion.copy(a.rest[1]); a.hand.quaternion.copy(a.rest[2]); }
    if (this.head) {
      const pitch = THREE.MathUtils.clamp(-p.pitch, -this.headPitchLimit * D2R, this.headPitchLimit * D2R);
      const yawOff = Math.atan2(Math.sin(target - this.bodyYaw), Math.cos(target - this.bodyYaw));
      this.head.quaternion.copy(this.headRest).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, yawOff, 0, 'YXZ')));
      this.head.scale.setScalar((p.firstPerson || p.uiFirstPerson) && this.hideHeadInFirstPerson ? 1e-4 : 1);
    }
    this.object.updateMatrixWorld(true);

    for (let i = 0; i < 2; i++) {
      const a = this.arms[i];
      if (!a) continue;
      const tgt = p.lastHand[i].clone().addScaledVector(UP, this.handLift);
      const hint = new THREE.Vector3().fromArray(this[a.hint]).applyQuaternion(q).normalize();
      solveTwoBone(a, tgt, hint);
      if (p.vr && p.handQuat) setWorldQuaternion(a.hand, p.handQuat[i]);
    }
  }
}

// ---------------------------------------------------------------- size
// Desktop: Model Scale. VR: sized so the avatar's arms are as long as the player's real arms
// (estimated from their standing eye height), with its eyes on the player's eyes. Like Gorilla
// Tag, the body hangs below your head; a character with long gorilla arms ends up small.
// Other players' avatars use the size their owner sent.
GorillaAvatar.prototype.scaleFor = function (p) {
  if (this.remoteSource) return p.scale > 0 ? p.scale : this.modelScale;
  if (!p.vr || !(p.standHeight > 0) || !(this.modelArmLength > 0)) return this.modelScale;
  return THREE.MathUtils.clamp((p.standHeight * this.vrArmRatio) / this.modelArmLength, 0.05, 3);
};

// ---------------------------------------------------------------- two-bone IK
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3();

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
