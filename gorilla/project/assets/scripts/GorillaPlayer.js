// Gorilla locomotion: you move only by pushing the world with your hands.
//
// The core (hand sticking, sliding, velocity history, release/jump) is a port of
// GorillaLocomotion by Another Axiom (MIT licence) from Unity to this engine.
// Each hand is a small sphere. When it hits a surface it stays where it hit, and the
// body moves by however far the real hand moved away from that point. Letting go
// while the body is moving keeps that velocity, which is how you jump and swing.
//
// VR works like Gorilla Tag: you have no legs. Your head is held a gorilla height off the ground,
// so your hands reach the ground and you run on your knuckles. Player Scale makes the whole player
// bigger (camera and eyes, head and hand movement, colliders, avatar) like scaling the rig, so you
// don't feel tiny; your arms stay in proportion to you. Body Scale then sizes the gorilla body (avatar
// and its colliders) within that rig. Hands tap the ground with a thump and a buzz in the controller.
//
// Input:
//   VR (standalone player → Enter VR): your real head and controllers.
//   Desktop: mouse look, WASD knuckle-run, Space push off, hold left/right mouse to
//            drive that hand with the mouse, V first/third person.
//
// Put this on a root entity. Give it a child with a Camera component, and a child with
// ModelRenderer + GorillaAvatar for the body.
import * as THREE from 'three';
import { Component } from '/gorilla/engine/Component.js';
import { assetUrl } from '/gorilla/engine/Assets.js';

// Ice: how much a hand still holds along it. SLIP_GRIP moves the body (per frame), ICE_PUSH changes its
// speed: speed drifts toward how your hands move over the ice (skating), and you glide a long way.
const SLIP_GRIP = 0.05, ICE_PUSH = 0.014;
const BOUNCY_JUMP = 3;   // jumps pushed off a bouncy surface are this many times faster
// Stretchy arms (VR): hold an arm out straight and it stretches, for as long as you hold it. Bend it a
// little and it stops there; bend it more and it comes back.
const STRETCH_AT = 0.92, STRETCH_KEEP = 0.8;   // how straight the arm is (part of your full reach)
const STRETCH_WAIT = 0.2;                      // seconds held straight first, so running and climbing swings don't do it
const UP = new THREE.Vector3(0, 1, 0);
const DOWN = new THREE.Vector3(0, -1, 0);
const D2R = Math.PI / 180;

export default class GorillaPlayer extends Component {
  static category = 'Gorilla';
  static allowMultiple = false;
  static props = {
    maxArmLength: { type: 'number', default: 1.5, min: 0.2, max: 3, step: 0.01, header: 'Locomotion', tooltip: 'Hands are kept within this distance of the head' },
    unStickDistance: { type: 'number', default: 1, min: 0.1, step: 0.05, tooltip: 'A stuck hand lets go when the real hand is this far from it' },
    velocityLimit: { type: 'number', default: 0.4, min: 0, step: 0.05, tooltip: 'Below this speed, letting go adds no momentum' },
    maxJumpSpeed: { type: 'number', default: 6.5, min: 0, step: 0.1 },
    jumpMultiplier: { type: 'number', default: 1.1, min: 0, step: 0.05 },
    minimumRaycastDistance: { type: 'number', default: 0.05, min: 0.005, step: 0.005, label: 'Hand Radius' },
    defaultSlideFactor: { type: 'number', default: 0.03, min: 0, max: 1, step: 0.005, label: 'Slide Factor' },
    defaultPrecision: { type: 'number', default: 0.995, min: 0.9, max: 0.9999, step: 0.0005, label: 'Precision' },
    velocityHistorySize: { type: 'int', default: 3, min: 1, max: 20 },

    headRadius: { type: 'number', default: 0.2, min: 0.05, step: 0.01, header: 'Body' },
    bodyRadius: { type: 'number', default: 0.32, min: 0.05, step: 0.01 },
    bodyOffset: { type: 'number', default: 0.6, min: 0, step: 0.01, tooltip: 'How far below the head the body sphere sits' },
    groundFriction: { type: 'number', default: 5, min: 0, step: 0.5, tooltip: 'How quickly sliding on the body stops' },

    mouseSensitivity: { type: 'number', default: 0.12, min: 0.01, max: 1, step: 0.01, header: 'Desktop Controls' },
    stanceHeight: { type: 'number', default: 1.0, min: 0.3, max: 2, step: 0.01, tooltip: 'How high the knuckles hold the head off the ground' },
    strideLength: { type: 'number', default: 0.8, min: 0.1, max: 2, step: 0.01 },
    strideRate: { type: 'number', default: 1.6, min: 0.2, max: 6, step: 0.05, tooltip: 'Arm cycles per second' },
    sprintMultiplier: { type: 'number', default: 1.5, min: 1, max: 4, step: 0.05 },
    jumpPush: { type: 'number', default: 0.5, min: 0.05, max: 1.2, step: 0.01, tooltip: 'How far the hands shove down when you press Space' },
    mouseHandSpeed: { type: 'number', default: 0.004, min: 0.0005, max: 0.03, step: 0.0005, tooltip: 'Metres per pixel when driving a hand with the mouse' },
    thirdPerson: { type: 'bool', default: true },
    cameraDistance: { type: 'number', default: 2.4, min: 0.5, max: 10, step: 0.1 },

    snapTurnAngle: { type: 'number', default: 45, min: 0, max: 180, header: 'VR' },
    playerScale: { type: 'number', default: 1.5, min: 0.3, max: 3, step: 0.05, tooltip: 'VR: the size of the whole player (camera, eyes, hands, colliders, avatar) compared to the world. Bigger = the world looks smaller and you feel bigger. Your arms stay in proportion to you' },
    bodyScale: { type: 'number', default: 0.65, min: 0.2, max: 2, step: 0.05, tooltip: 'VR: the size of your gorilla body compared to the rig (Player Scale stays the same). Scales the avatar and how high the head is held' },
    vrHeadRadius: { type: 'number', default: 0.15, min: 0.05, max: 0.5, step: 0.01, tooltip: 'VR head collider (before Player Scale). 0.15 = the original Gorilla Tag rig' },
    vrBodyRadius: { type: 'number', default: 0.15, min: 0.05, max: 0.5, step: 0.01, tooltip: 'VR body collider (before Player Scale), resting on the ground below the head. 0.15 = the original Gorilla Tag rig\'s capsule' },
    vrFriction: { type: 'number', default: 0.6, min: 0, max: 2, step: 0.05, tooltip: 'VR: friction when the body slides along the ground (like Unity\'s default physics material, 0.6, which the original Gorilla Tag rig uses)' },
    vrVelocityHistorySize: { type: 'int', default: 8, min: 1, max: 20, tooltip: 'VR: frames averaged for the throw when you let go (8 in the original Gorilla Tag rig)' },
    vrHeadHeight: { type: 'number', default: 0.75, min: 0.3, max: 2, step: 0.01, tooltip: 'How high your head is held off the ground (like Gorilla Tag), before Player Scale and Body Scale. Lower = the ground is easier to reach' },
    tapHaptics: { type: 'bool', default: true, tooltip: 'Buzz the controller when a hand hits something' },
    tapSounds: { type: 'bool', default: true, tooltip: 'A thump when a hand hits something' },
    tapVolume: { type: 'number', default: 0.5, min: 0, max: 2, step: 0.05 },
    tapSoundFiles: { type: 'string', default: 'assets/audio/hand-tap-{n}.wav', tooltip: 'Hit sounds: {n} runs from 1 to Tap Sound Count, one picked at random per hit. Empty = a built-in thump' },
    tapSoundCount: { type: 'int', default: 8, min: 0, max: 32 },
    leftHandOffset: { type: 'vec3', default: [0, 0, -0.04] },
    rightHandOffset: { type: 'vec3', default: [0, 0, -0.04] },

    showDebug: { type: 'bool', default: false, header: 'Debug', tooltip: 'Red = where your hand wants to be, green = where it is held' },
  };

  // ------------------------------------------------------------------ setup
  start() {
    if (this.entity.parent) console.warn('GorillaPlayer works best on a root entity (no parent).');
    const physics = this.scene.physics;
    const self = this.entity;
    this.filter = (c) => c.entity !== self && !c.entity.isDescendantOf(self);
    this.physics = physics;

    this.camComp = this.getComponentInChildren('Camera');
    // The way the spawn point faces (its -Z), whatever mix of rotations it was given.
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.object.quaternion);
    this.yaw = Math.atan2(-fwd.x, -fwd.z);
    this.object.rotation.set(0, 0, 0);
    this.vrActive = false;
    this.standHeight = this.stanceHeight;   // VR: the player's real standing eye height (measured)
    this.pitch = -8 * D2R;
    this.firstPerson = !this.thirdPerson;
    this.velocity = new THREE.Vector3();
    this.grounded = false;

    this.headOffset = new THREE.Vector3(0, this.stanceHeight, 0);
    this.headQuat = new THREE.Quaternion();
    this.lastHeadPosition = this.headPosition();
    this.lastPosition = this.object.position.clone();
    this.velocityHistory = Array.from({ length: this.velocityHistorySize }, () => new THREE.Vector3());
    this.velocityIndex = 0;
    this.denormalizedVelocityAverage = new THREE.Vector3();

    // Desktop hand animation state (poses are in head-yaw space: x right, y up, z forward)
    this.gaitPhase = 0;
    this.pose = [this.idlePose(0), this.idlePose(1)];
    this.step = [null, null];
    this.manual = [null, null];
    this.jumpT = -1;
    this.releaseT = 0;

    // Controllers first: the game may start while already in VR (e.g. a scene loaded from a menu).
    this.handQuat = [new THREE.Quaternion(), new THREE.Quaternion()];
    this.setupXR();
    // Start the hands a little above where they want to be so they land on surfaces cleanly.
    this.lastHand = [0, 1].map((i) => this.reachableHand(this.currentHandPosition(i).addScaledVector(UP, 0.15)));
    this.wasTouching = [false, false];
    this.touching = [false, false];
    // Set by a Menu Screen: world points a desktop hand should reach for (to press a button),
    // and whether the menu's laser pointer is using the mouse buttons.
    this.uiReach = [null, null];
    this.uiCapture = false;
    this.uiFirstPerson = false;   // a menu wants the first-person view while you use it
    // Fly mode (the map maker): no gravity or hand collisions; hands just follow the controllers
    // and another script moves the rig.
    this.flyMode = false;

    if (this.showDebug) this.makeDebug();
  }

  onDetach() {
    for (const g of this.grips || []) g.removeFromParent();
    this.debug?.forEach((m) => m.removeFromParent());
  }

  setupXR() {
    const xr = this.engine.renderer.xr;
    const wake = () => { const ac = (GorillaPlayer.audio ||= (window.canopyAudio ||= THREE.AudioContext.getContext())); if (ac.state !== 'running') ac.resume().catch(() => {}); if (this.tapSounds) this.loadTaps(ac); };
    if (!GorillaPlayer._wakeHooked) {
      GorillaPlayer._wakeHooked = true;
      for (const e of ['pointerdown', 'keydown']) window.addEventListener(e, wake, true);
      xr.addEventListener('sessionstart', () => xr.getSession()?.addEventListener('selectstart', wake));
      xr.getSession()?.addEventListener('selectstart', wake);
    }
    // The controller grips belong to the renderer and are shared by every scene: listen once, and
    // keep what they already know (their 'connected' event won't fire again after a scene change).
    this.grips = [0, 1].map((i) => {
      const grip = xr.getControllerGrip(i);
      if (!grip.userData.canopyListening) {
        grip.userData.canopyListening = true;
        grip.userData.handedness ??= null;
        grip.addEventListener('connected', (e) => { grip.userData.handedness = e.data.handedness; grip.userData.source = e.data; });
        grip.addEventListener('disconnected', () => { grip.userData.handedness = null; grip.userData.source = null; });
      }
      this.object.add(grip);
      return grip;
    });
    this.snapReady = true;
  }

  get vr() { return this.engine.renderer.xr.isPresenting; }

  // ------------------------------------------------------------------ positions
  headPosition(target = new THREE.Vector3()) { return target.copy(this.object.position).add(this.headOffset); }

  // Forward / right on the ground for the current look direction.
  forward(t = new THREE.Vector3()) { return t.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw)); }
  right(t = new THREE.Vector3()) { return t.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw)); }

  // Where a hand should be: where the player's real hand is, plus how far the arm is stretched.
  currentHandPosition(i) {
    const p = this.realHandPosition(i);
    return this.stretch ? p.add(this.stretch[i]) : p;
  }

  // Where the player's real hand is (VR controller, or the desktop hand animation). During a run it's kept within arm's reach.
  realHandPosition(i) {
    const head = this.headPosition();
    let p;
    const grip = this.vr ? this.gripFor(i) : null;
    if (grip) {
      const offset = new THREE.Vector3().fromArray(i === 0 ? this.leftHandOffset : this.rightHandOffset);
      if (grip.parent === this.object) {
        // From the controller's pose in the play space and where the rig is right now (the world
        // matrices lag a step behind when the body has just moved, which made a planted hand
        // push the body the wrong way and shake). Tracked positions scale with the rig.
        const rig = this.object, s = this.rigScale;
        const q = rig.quaternion.clone().multiply(grip.quaternion);
        p = grip.position.clone().add(offset.applyQuaternion(grip.quaternion)).multiplyScalar(s).applyQuaternion(rig.quaternion).add(rig.position);
        this.handQuat[i]?.copy(q);
      } else {
        grip.updateWorldMatrix(true, false);
        const q = grip.getWorldQuaternion(new THREE.Quaternion());
        p = grip.getWorldPosition(new THREE.Vector3()).add(offset.applyQuaternion(q));
        this.handQuat[i]?.copy(q);
        if (this.rigScale !== 1) p.sub(this.object.position).multiplyScalar(this.rigScale).add(this.object.position);
      }
    } else {
      const pose = this.pose[i];
      p = head.clone()
        .addScaledVector(this.right(), pose.x)
        .addScaledVector(UP, pose.y)
        .addScaledVector(this.forward(), pose.z);
    }
    const toHand = p.clone().sub(head);
    const stretching = !this.vr && (this.uiReach?.[i] || this.uiGhostT?.[i] > 0);   // desktop: a click sent it to a menu
    if (!stretching && !this.canStretch && toHand.length() > this.maxArmLength) p = head.add(toHand.setLength(this.maxArmLength));
    return p;
  }

  // Arms stretch everywhere except while a run is being timed (mapRules: the map's script), so everyone
  // races with the same arms.
  get canStretch() { return !this.mapRules?.clock?.running; }
  isStretched(i) { return !!this.stretch && this.stretch[i].lengthSq() > 1e-4; }
  // Desktop: how far away a menu can be clicked.
  get menuReach() { return this.canStretch ? Infinity : this.maxArmLength; }

  stretchArms(dt) {
    this.stretch ??= [new THREE.Vector3(), new THREE.Vector3()];   // what's added to each hand
    this.uiGhostT ??= [0, 0]; this._len ??= [0, 0]; this._straightT ??= [0, 0]; this._reach ??= [0, 0];
    for (let i = 0; i < 2; i++) {
      const off = this.stretch[i];
      if (!this.vr || this.flyMode || !this.gripFor(i) || !this.canStretch) {
        if (this.isStretched(i)) this.uiGhostT[i] = 0.12;   // it snaps back without dragging you along
        off.set(0, 0, 0); this._len[i] = this._straightT[i] = 0;
        continue;
      }
      const s = this.rigScale, k = this.armLength / 0.64;   // a person's shoulder: ~0.19 m to the side, 0.25 m below and 0.06 m behind the eyes
      const dir = this.realHandPosition(i).sub(this.headPosition().addScaledVector(this.right(), (i ? 0.19 : -0.19) * k).addScaledVector(UP, -0.25 * k).addScaledVector(this.forward(), -0.06 * k));
      const r = dir.length();
      if (r > 1e-4) dir.divideScalar(r);
      // your full reach, learned from how far you do reach (it fades slowly, so it always fits you). A hand
      // further off than any arm is a controller that isn't tracked or held: it teaches nothing. The limits
      // leave room for sitting down, where the measured height makes your arms look shorter than they are.
      const arm = this.armLength / s, most = Math.max(1.15 * arm, 0.72), usual = Math.max(arm, 0.62);
      const real = r / s, held = real < 1, was = this._reach[i], learn = Math.min(real, most);
      this._reach[i] = Math.max(held && learn > was ? was + (learn - was) * Math.min(1, 4 * dt) : was * (1 - (was > usual ? 0.1 : 0.02) * dt), 0.85 * arm, 0.48);
      const straight = held ? real / this._reach[i] : 0;
      const down = dir.y < -0.6;                    // toward the ground: that's walking, not reaching
      const back = straight < STRETCH_KEEP || down;
      if (back && this.isStretched(i)) this.uiGhostT[i] = 0.12;   // coming back it passes through things, so it can't drag or fling you
      const holding = this.wasTouching?.[i];             // holding on to something: don't grow
      this._straightT[i] = straight > STRETCH_AT && !back && !holding ? this._straightT[i] + dt : 0;
      const t = this._straightT[i] - STRETCH_WAIT;
      if (back) this._len[i] = Math.max(0, this._len[i] - (4 * s + 8 * this._len[i]) * dt);
      else if (t > 0) this._len[i] += Math.min(8, 1.5 + 5 * t) * s * dt;   // faster the longer you hold it
      if (!this._len[i]) { off.set(0, 0, 0); continue; }
      // steady the aim: a small shake of your hand is a big one at the end of a long arm
      const aim = off.lengthSq() > 1e-8 ? off.clone().normalize().lerp(dir, 1 - Math.exp(-18 * dt)).normalize() : dir;
      // the stretched part gives way to walls and floors, so only your real arm pushes you around
      if (!back) {
        const hit = this.physics.sphereCast(this.realHandPosition(i), aim, this.minimumRaycastDistance, this._len[i] + 0.002, this.filter);
        if (hit) this._len[i] = Math.max(0, hit.distance - 0.002);
      }
      off.copy(aim).multiplyScalar(this._len[i]);
    }
  }

  // Where a hand can be put straight away: on the line from the head toward where the real hand
  // is, stopping at the first surface. A hand is never placed under the floor or behind a wall.
  reachableHand(target) {
    const head = this.headPosition();
    const to = target.clone().sub(head);
    const len = to.length();
    if (len < 1e-6 || !this.physics) return target;
    const hit = this.physics.sphereCast(head, to, this.minimumRaycastDistance, len, this.filter);
    return hit ? head.addScaledVector(to.divideScalar(len), Math.max(0, hit.distance - 0.002)) : target;
  }

  // A held hand that ended up on the far side of a surface (spawning, a scene change, a menu
  // press through a wall) would stay stuck there: bring it back to where the real hand can reach.
  rescueHands(ghost) {
    const head = this.headPosition();
    for (let i = 0; i < 2; i++) {
      if (ghost[i]) continue;
      const to = this.lastHand[i].clone().sub(head);
      const len = to.length();
      if (len < 1e-4) continue;
      // cut off from the head, while the real hand is somewhere open and well away from it
      // (holding the top of a ledge you're climbing is fine: there the real hand presses into it)
      if (!this.physics.raycast(head, to, len - 1e-3, this.filter)) continue;
      const real = this.currentHandPosition(i);
      const toReal = real.clone().sub(head);
      if (real.distanceTo(this.lastHand[i]) < 0.25) continue;
      if (toReal.lengthSq() > 1e-8 && this.physics.raycast(head, toReal, toReal.length(), this.filter)) continue;
      this.lastHand[i].copy(real);
      this.wasTouching[i] = false;
    }
  }

  gripFor(i) {
    const want = i === 0 ? 'left' : 'right';
    return this.grips?.find((g) => g.userData.handedness === want) || null;
  }

  // ------------------------------------------------------------------ frame
  update(dt) {
    if (dt <= 0) return;
    const input = this.engine.input;

    if (input.getKeyDown('KeyV')) this.firstPerson = !this.firstPerson;
    if (this.vr !== this.vrActive) this.onVRChanged(this.vr);
    this.applyRigScale();
    const headReady = this.vr ? this.readVRHead(dt) : (this.readDesktop(dt), true);
    this.stretchArms(dt);

    if (this.flyMode || this.engine.loading) {   // hold still (and while a loading screen is up)
      for (let i = 0; i < 2; i++) { this.lastHand[i].copy(this.currentHandPosition(i)); this.wasTouching[i] = this.touching[i] = false; }
      this.lastHeadPosition = this.headPosition();
      this.lastPosition.copy(this.object.position);
      this.velocity.set(0, 0, 0);
      this._placeVR = false;
      this.placeCamera();
      return;
    }

    // Hold still until the world's colliders have loaded (a big level model can take a few
    // seconds to download), so you don't fall through a floor that isn't there yet.
    this.waitTime = (this.waitTime || 0) + dt;
    if (!headReady || (this.physics.loading && this.waitTime < 20)) {
      for (let i = 0; i < 2; i++) this.lastHand[i].copy(this.reachableHand(this.currentHandPosition(i)));
      this.lastHeadPosition = this.headPosition();
      this.lastPosition.copy(this.object.position);
      this.velocity.set(0, 0, 0);
      this.placeCamera();
      return;
    }

    if (this._placeVR) this.placeVRHead();
    this.ride();
    this.rigidbodyStep(dt);
    this.locomotion(dt);
    this.placeCamera();
    if (this.showDebug) this.updateDebug();
  }

  // Entering VR: the play space turns to face the way the player was facing, and the hands start
  // where the controllers are. Leaving VR: back to the desktop rig.
  onVRChanged(vr) {
    this.vrActive = vr;
    this.object.quaternion.setFromAxisAngle(UP, vr ? this.yaw : 0);
    this.standHeight = this.stanceHeight;
    this._standSamples = 0;
    if (vr) { this.readVRHead(); this._placeVR = true; }
    else this.headOffset.set(0, this.stanceHeight, 0);
    for (let i = 0; i < 2; i++) this.lastHand[i].copy(this.reachableHand(this.currentHandPosition(i)));
    this.lastHeadPosition = this.headPosition();
    this.lastPosition.copy(this.object.position);
    this.velocity.set(0, 0, 0);
    // the throw is averaged over more frames in VR (as in the original rig)
    const n = Math.max(1, vr ? this.vrVelocityHistorySize : this.velocityHistorySize);
    this.velocityHistory = Array.from({ length: n }, () => new THREE.Vector3());
    this.velocityIndex = 0;
    this.denormalizedVelocityAverage.set(0, 0, 0);
  }

  // ---- VR head + snap turn
  // Reads the headset straight from this frame's WebXR pose (the camera only gets it once it has
  // been rendered, so right after a scene change it would still be at the floor).
  // Returns false when the headset hasn't reported a pose this frame.
  readVRHead(dt = 0) {
    const cam = this.camComp?.camera;
    if (!cam) return false;
    // The XR system draws from the camera; keep its entity at the rig origin (the play-space floor).
    this.camComp.entity.object.position.set(0, 0, 0);
    this.camComp.entity.object.quaternion.identity();
    // the headset's eyes (and how far apart they are) scale with the rig
    this.camComp.entity.object.scale.setScalar(this.rigScale);
    const xr = this.engine.renderer.xr;
    const pose = xr.getFrame?.()?.getViewerPose(xr.getReferenceSpace());
    if (!pose) return false;
    const { position: p, orientation: o } = pose.transform;
    const local = new THREE.Vector3(p.x, p.y, p.z);
    this.headOffset.copy(local).multiplyScalar(this.rigScale).applyQuaternion(this.object.quaternion);
    this.headQuat.copy(this.object.quaternion).multiply(new THREE.Quaternion(o.x, o.y, o.z, o.w));
    const e = new THREE.Euler().setFromQuaternion(this.headQuat, 'YXZ');
    this.yaw = e.y;
    this.pitch = e.x;
    this.firstPerson = true;

    // Standing eye height: jumps straight up to the tallest reading, drifts down very slowly
    // (so crouching doesn't shrink the avatar, but a re-centred headset settles within a minute or two).
    const h = local.y;
    if (h > 0.5 && h < 2.4) {
      if ((this._standSamples = (this._standSamples || 0) + 1) < 3 || h > this.standHeight) this.standHeight = h;
      else this.standHeight += (h - this.standHeight) * Math.min(1, dt / 60);
    }

    // Snap turn with the right thumbstick
    const gp = this.gripFor(1)?.userData.source?.gamepad;
    const x = gp?.axes?.[2] ?? 0;
    if (Math.abs(x) < 0.3) this.snapReady = true;
    else if (this.snapReady && Math.abs(x) > 0.75 && this.snapTurnAngle > 0) {
      this.snapReady = false;
      this.turnAroundHead(-Math.sign(x) * this.snapTurnAngle * D2R, true);
    }
    return true;
  }

  // VR: drop the play space so the head is at gorilla height above the ground under it
  // (instead of falling there from your real height when VR starts or a scene loads).
  placeVRHead() {
    this._placeVR = false;
    const head = this.headPosition();
    const hit = this.physics.raycast(head.clone().addScaledVector(UP, 0.5), DOWN, 4, this.filter);
    if (hit && hit.normal.y > 0.6) this.object.position.y += hit.point.y + this.headHeight - head.y;
    for (let i = 0; i < 2; i++) this.lastHand[i].copy(this.reachableHand(this.currentHandPosition(i).addScaledVector(UP, 0.05)));
    this.lastHeadPosition = this.headPosition();
    this.lastPosition.copy(this.object.position);
    this.velocity.set(0, 0, 0);
  }

  // VR: how big the player is (1 on desktop), and how high the head is held off the ground.
  get rigScale() { return this.vr ? this.playerScale : 1; }
  // VR: the gorilla body's size (avatar and body colliders) on top of the rig (1 on desktop).
  get bodyScaleVR() { return this.vr ? this.bodyScale : 1; }
  get headHeight() { return this.vrHeadHeight * this.rigScale * this.bodyScaleVR; }
  // VR: the player's arm (shoulder to hand) in the game, from their measured standing eye height.
  get armLength() { return 0.4 * this.standHeight * this.rigScale; }

  // Sizes that grow with the player (colliders, reach, jumps), from their values at start. VR uses the
  // original Gorilla Tag rig's head and body colliders.
  applyRigScale() {
    const s = this.rigScale, vr = !!this.vr;
    if (s === this._appliedScale && vr === this._appliedVR) return;
    this._appliedScale = s; this._appliedVR = vr;
    this._baseSizes ??= Object.fromEntries(['headRadius', 'bodyRadius', 'minimumRaycastDistance', 'maxArmLength', 'unStickDistance', 'maxJumpSpeed', 'velocityLimit'].map((k) => [k, this[k]]));
    for (const [k, v] of Object.entries(this._baseSizes)) this[k] = v * s;
    if (vr) { this.headRadius = this.vrHeadRadius * s; this.bodyRadius = this.vrBodyRadius * s; }
    if (!this.vr && this.camComp) this.camComp.entity.object.scale.setScalar(1);
  }

  // How far below the head the body sphere sits: in VR, so that its bottom is VR Head Height down.
  get bodyDrop() { return this.vr ? Math.max(0, this.headHeight - this.bodyRadius) : this.bodyOffset; }

  // Put the player standing at feet (world point), optionally facing yaw (radians, 0 = -Z). Stops all motion.
  teleport(feet, yaw = null) {
    if (yaw !== null && yaw !== undefined) {
      if (this.vr) this.turnAroundHead(yaw - this.yaw, true);
      else { this.turnAroundHead(yaw - this.yaw, false); this.yaw = yaw; this.headQuat.setFromEuler(new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ')); }
    }
    const head = feet.clone().addScaledVector(UP, this.vr ? this.headHeight : this.stanceHeight);
    this.object.position.add(head.sub(this.headPosition()));
    this._placeVR = false;
    for (let i = 0; i < 2; i++) {
      if (this.stretch) { this.stretch[i].set(0, 0, 0); this._len[i] = this._straightT[i] = 0; }
      this.lastHand[i].copy(this.reachableHand(this.currentHandPosition(i).addScaledVector(UP, 0.05)));
      this.wasTouching[i] = this.touching[i] = false;
    }
    this.lastHeadPosition = this.headPosition();
    this.lastPosition.copy(this.object.position);
    this.velocity.set(0, 0, 0);
    this._carrier = this._groundEnt = null; this._handEnt = [null, null];
    this.touchedSurfaces?.clear();
    for (const v of this.velocityHistory || []) v.set(0, 0, 0);
    this.denormalizedVelocityAverage?.set(0, 0, 0);
  }

  // Rotate the whole rig around the head (keeps held hands in place relative to the turn).
  turnAroundHead(angle, rotateRig) {
    const head = this.headPosition();
    const q = new THREE.Quaternion().setFromAxisAngle(UP, angle);
    for (const h of this.lastHand) h.sub(head).applyQuaternion(q).add(head);
    for (const v of this.stretch || []) v.applyQuaternion(q);
    if (rotateRig) {
      const before = this.object.position.clone();
      this.object.position.sub(head).applyQuaternion(q).add(head);
      this.object.quaternion.premultiply(q);
      const moved = this.object.position.clone().sub(before);
      this.lastPosition.add(moved);
      this.lastHeadPosition.add(moved);
      this.headOffset.applyQuaternion(q);
    }
  }

  // ---- desktop controls → head rotation + hand poses
  readDesktop(dt) {
    const input = this.engine.input;
    this.headOffset.set(0, this.stanceHeight, 0);
    const reach = this.uiReach || [null, null];
    const lmb = input.getMouseButton(0) && !this.uiCapture && !reach[0];
    const rmb = input.getMouseButton(2) && !this.uiCapture && !reach[1];
    const dx = input.mouseDelta.x, dy = input.mouseDelta.y;

    // Mouse drives held hands; otherwise it looks around.
    for (const [i, held] of [[0, lmb], [1, rmb]]) {
      if (held && !this.manual[i]) this.manual[i] = new THREE.Vector3(this.pose[i].x, -this.stanceHeight - 0.03, this.pose[i].z);
      if (!held) this.manual[i] = null;
      if (this.manual[i]) {
        const m = this.manual[i];
        m.x += dx * this.mouseHandSpeed;
        m.z -= dy * this.mouseHandSpeed;
        m.y = -this.stanceHeight - 0.03 + (input.getKey('KeyQ') ? 0.4 : 0);
        const flat = Math.hypot(m.x, m.z), maxFlat = this.canStretch ? Infinity : Math.sqrt(Math.max(0, this.maxArmLength ** 2 - m.y * m.y)) * 0.98;
        if (flat > maxFlat) { m.x *= maxFlat / flat; m.z *= maxFlat / flat; }
      }
    }
    if (!lmb && !rmb) {
      const yawDelta = -dx * this.mouseSensitivity * D2R;
      if (yawDelta) { this.yaw += yawDelta; this.turnAroundHead(yawDelta, false); }
      this.pitch = THREE.MathUtils.clamp(this.pitch - dy * this.mouseSensitivity * D2R, -85 * D2R, 85 * D2R);
    }
    // Arrow keys also look around (handy on a trackpad, or when the mouse isn't captured).
    const turn = input.axis('ArrowRight', 'ArrowLeft') * 120 * D2R * dt;
    if (turn) { this.yaw += turn; this.turnAroundHead(turn, false); }
    this.pitch = THREE.MathUtils.clamp(this.pitch + input.axis('ArrowDown', 'ArrowUp') * 80 * D2R * dt, -85 * D2R, 85 * D2R);
    this.headQuat.setFromEuler(new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ'));

    // Movement keys → gait
    const mx = input.axis('KeyA', 'KeyD'), mz = input.axis('KeyS', 'KeyW');
    const moving = mx !== 0 || mz !== 0;
    const sprint = input.getKey('ShiftLeft') || input.getKey('ShiftRight');
    const dir = new THREE.Vector2(mx, mz);
    if (moving) dir.normalize();
    if (moving) this.gaitPhase += dt * this.strideRate * (sprint ? this.sprintMultiplier : 1);

    // Jump: shove both hands down fast, then lift them off the ground.
    if (input.getKeyDown('Space') && this.jumpT < 0 && (this.wasTouching[0] || this.wasTouching[1])) {
      this.jumpT = 0;
      this.jumpBase = [this.pose[0].clone(), this.pose[1].clone()];
    }
    const JUMP_TIME = 0.13, RELEASE_TIME = 0.3;
    if (this.jumpT >= 0) {
      this.jumpT += dt;
      const k = Math.min(1, this.jumpT / JUMP_TIME);
      for (let i = 0; i < 2; i++) {
        const b = this.jumpBase[i];
        this.pose[i].set(b.x, -this.stanceHeight - this.jumpPush * k * k, b.z - 0.15 * k);
        this.step[i] = null;
      }
      if (k >= 1) { this.jumpT = -1; this.releaseT = RELEASE_TIME; }
      return;
    }
    if (this.releaseT > 0) {
      this.releaseT -= dt;
      for (let i = 0; i < 2; i++) { this.pose[i].y = -this.stanceHeight + 0.45; this.step[i] = null; }
      return;
    }

    for (let i = 0; i < 2; i++) {
      const desired = reach[i] ? this.worldToPose(reach[i])
        : this.manual[i] ? this.manual[i].clone()
        : moving ? this.gaitPose(i, dir) : this.idlePose(i);
      this.followPose(i, desired, dt);
    }
  }

  // World point -> desktop hand pose (head-yaw space: x right, y up, z forward).
  worldToPose(w) {
    const d = w.clone().sub(this.headPosition());
    return new THREE.Vector3(d.dot(this.right()), d.y, d.dot(this.forward()));
  }

  idlePose(i) {
    const side = i === 0 ? -1 : 1;
    return new THREE.Vector3(side * 0.34, -this.stanceHeight, 0.3);
  }

  // Knuckle-walk cycle: half the cycle the hand is planted and sweeps backwards (pushing the
  // body forwards), the other half it swings forward through the air. Hands alternate.
  gaitPose(i, dir) {
    const side = i === 0 ? -1 : 1;
    const p = ((this.gaitPhase + (i === 0 ? 0 : 0.5)) % 1 + 1) % 1;
    const front = this.strideLength * 0.55, back = this.strideLength * 0.45;
    let along, lift = 0;
    if (p < 0.5) along = front - (front + back) * (p / 0.5);
    else {
      const u = (p - 0.5) / 0.5;
      along = -back + (front + back) * u;
      lift = Math.sin(Math.PI * u) * 0.28;
    }
    return new THREE.Vector3(side * 0.34 + dir.x * along, -this.stanceHeight + lift, 0.22 + dir.y * along);
  }

  // Follow a desired pose; big jumps become a short lifted step so planted hands don't drag the body.
  followPose(i, desired, dt) {
    const STEP_TIME = 0.18;
    let s = this.step[i];
    if (!s && this.pose[i].distanceTo(desired) > 0.12) s = this.step[i] = { from: this.pose[i].clone(), t: 0 };
    if (s) {
      s.t += dt / STEP_TIME;
      const t = Math.min(1, s.t);
      const e = t * t * (3 - 2 * t);
      this.pose[i].copy(s.from).lerp(desired, e);
      this.pose[i].y += Math.sin(Math.PI * t) * 0.22;
      if (t >= 1) this.step[i] = null;
    } else this.pose[i].copy(desired);
  }

  // ---- simple rigidbody for the head + body spheres (gravity, sliding, ground friction)
  // Special surfaces (an entity's .surface, set by the map maker):
  //   slippery: hands slide on it (a little grip, so you can skate), the body keeps its speed;
  //   bouncy:   hands hold on as usual, but a jump pushed off it is BOUNCY_JUMP times faster
  //             (the body landing on it bounces off);
  //   respawn:  touching it is reported in touchedSurfaces (the game sends you back to the start).
  // touchedSurfaces holds what the hands, head and body touched this frame.
  surfaceOf(hit) { return hit?.entity?.surface || null; }

  bounce(i, n, into) {
    this._bounceT ??= [0, 0, 0];
    const now = performance.now();
    if (now - this._bounceT[i] < 250) return;   // just bounced off it: no second kick while leaving
    const s = this.rigScale;
    const speed = THREE.MathUtils.clamp(into * 1.3, 4.5 * s, 13 * s);
    this.velocity.addScaledVector(n, speed - this.velocity.dot(n));
    this._bounceT[i] = now;
    this._bounced = true;
  }
  get recentlyBounced() { return (this._bounceT || []).some((t) => performance.now() - t < 250); }

  // Moving platforms (the map sets .moveDelta and .moveVel on a moving block's entity each frame).
  // A hand holding on to one, or the body standing on one, is carried along with it, and your own
  // speed is kept relative to it: so letting go or stepping off keeps its speed, and a jump off it
  // adds its speed to yours (a jump the way it's going goes further, against it goes less far).
  ride() {
    const hands = this._handEnt || [null, null];
    const held = [0, 1].filter((i) => this.wasTouching[i] && hands[i]?.moveVel);
    for (const i of held) this.lastHand[i].add(hands[i].moveDelta);
    const ground = this._groundEnt?.moveVel ? this._groundEnt : null;
    const carrier = held.length ? hands[held[0]] : ground;
    if (carrier !== this._carrier) {
      if (this._carrier?.moveVel) this.velocity.add(this._carrier.moveVel);   // off it: its speed is now yours
      if (carrier) this.velocity.sub(carrier.moveVel);                       // on it: your speed is relative to it
      this._carrier = carrier;
    }
    if (!carrier) return;
    const d = carrier.moveDelta;
    this.object.position.add(d);
    this.lastHeadPosition.add(d);
    this.lastPosition.add(d);   // so the throw you measure is your own push, on top of its speed
  }

  rigidbodyStep(dt) {
    this._groundEnt = null;
    (this.touchedSurfaces ||= new Set()).clear();
    this._icy = false;
    // Gravity grows with the rig, so jumps and falls feel the same for your body at any Player Scale.
    this.velocity.y += this.scene.settings.gravity * this.rigScale * dt;
    const disp = this.velocity.clone().multiplyScalar(dt);
    const steps = Math.min(10, Math.max(1, Math.ceil(disp.length() / (Math.min(this.headRadius, this.bodyRadius) * 0.5))));
    disp.divideScalar(steps);
    this.grounded = false;
    for (let s = 0; s < steps; s++) {
      this.object.position.add(disp);
      this.resolveBody();
    }
    if (this.grounded && this.vr) {
      // VR: plain sliding friction, like the original rig on Unity's default material
      const h = Math.hypot(this.velocity.x, this.velocity.z);
      const dv = this.vrFriction * (this._icy ? 0.04 : 1) * Math.abs(this.scene.settings.gravity) * this.rigScale * dt;
      const k = h > dv ? (h - dv) / h : 0;
      this.velocity.x *= k;
      this.velocity.z *= k;
    } else if (this.grounded && this.groundFriction > 0) {
      const k = Math.max(0, 1 - this.groundFriction * (this._icy ? 0.04 : 1) * dt);
      this.velocity.x *= k;
      this.velocity.z *= k;
    }
  }

  resolveBody() {
    for (let iter = 0; iter < 3; iter++) {
      let pushed = false;
      for (const [center, r] of [[this.headPosition(), this.headRadius], [this.headPosition().addScaledVector(UP, -this.bodyDrop), this.bodyRadius]]) {
        for (const hit of this.physics.overlapSphere(center, r, this.filter)) {
          this.object.position.addScaledVector(hit.normal, hit.depth + 1e-4);
          center.addScaledVector(hit.normal, hit.depth + 1e-4);
          const vn = this.velocity.dot(hit.normal);
          const surface = this.surfaceOf(hit);
          if (surface) this.touchedSurfaces.add(surface);
          if (surface === 'bouncy' && vn < -1 * this.rigScale) this.bounce(2, hit.normal, -vn);
          else if (vn < 0) this.velocity.addScaledVector(hit.normal, -vn);
          if (hit.normal.y > 0.6) { this.grounded = true; this._groundEnt = hit.entity; if (surface === 'slippery') this._icy = true; }
          pushed = true;
        }
      }
      if (!pushed) break;
    }
  }

  // ---- the hand locomotion (port of Player.Update from GorillaLocomotion)
  locomotion(dt) {
    const colliding = [false, false];
    const firstIteration = [new THREE.Vector3(), new THREE.Vector3()];
    const gravityNudge = new THREE.Vector3(0, -2 * 9.8 * this.rigScale * dt * dt, 0);
    // A hand pressing a Menu Screen button passes through walls (and for a moment after),
    // so pushing a button never shoves the gorilla around.
    this.uiGhostT ??= [0, 0];
    const ghost = [0, 1].map((i) => (this.uiGhostT[i] = this.uiReach?.[i] ? 0.4 : Math.max(0, this.uiGhostT[i] - dt)) > 0);
    this.rescueHands(ghost);

    const grip = [false, false];   // a hand holding on to a surface (that's what throws you)
    const springy = [false, false];   // ... and that surface is bouncy
    this._bounced = false;
    this.touchedSurfaces ||= new Set();
    const handEnt = (this._handEnt = [null, null]);   // what each hand holds (moving platforms carry it)
    for (let i = 0; i < 2; i++) {
      if (ghost[i]) continue;
      const current = this.currentHandPosition(i);
      const travel = current.clone().sub(this.lastHand[i]).add(gravityNudge);
      const final = this.iterativeCollisionSphereCast(this.lastHand[i], this.minimumRaycastDistance, travel, this.defaultPrecision, true);
      if (final) {
        const hit = this._castHit, surface = this.surfaceOf(hit), n = hit?.normal;
        handEnt[i] = hit?.entity || null;
        if (surface) this.touchedSurfaces.add(surface);
        if (this.wasTouching[i]) firstIteration[i].copy(this.lastHand[i]).sub(current);
        else firstIteration[i].copy(final).sub(current);
        if (surface === 'slippery' && n) {
          // a little grip along the surface (skating), the rest slides
          const along = firstIteration[i].dot(n);
          const tangent = firstIteration[i].clone().addScaledVector(n, -along);
          firstIteration[i].copy(n).multiplyScalar(along).addScaledVector(tangent, SLIP_GRIP);
          const vn = this.velocity.dot(n);
          if (vn < 0) this.velocity.addScaledVector(n, -vn);
          this.velocity.addScaledVector(tangent, ICE_PUSH / Math.max(dt, 1e-3));
          if (this.velocity.length() > this.maxJumpSpeed) this.velocity.setLength(this.maxJumpSpeed);
        } else {
          this.velocity.set(0, 0, 0);
          grip[i] = true;
          if (surface === 'bouncy') springy[i] = true;
        }
        colliding[i] = true;
      }
    }

    const both = (colliding[0] || this.wasTouching[0]) && (colliding[1] || this.wasTouching[1]);
    const movement = firstIteration[0].clone().add(firstIteration[1]);
    if (both) movement.multiplyScalar(0.5);

    // Don't let the hands push the head through anything.
    const head = this.headPosition();
    const headTravel = head.clone().add(movement).sub(this.lastHeadPosition);
    const headFinal = this.iterativeCollisionSphereCast(this.lastHeadPosition, this.headRadius, headTravel, this.defaultPrecision, false);
    if (headFinal && this.surfaceOf(this._castHit)) this.touchedSurfaces.add(this.surfaceOf(this._castHit));
    if (headFinal) {
      movement.copy(headFinal).sub(this.lastHeadPosition);
      const check = head.clone().sub(this.lastHeadPosition).add(movement);
      if (this.physics.raycast(this.lastHeadPosition, check, check.length() + this.headRadius * this.defaultPrecision * 0.999, this.filter)) {
        movement.copy(this.lastHeadPosition).sub(head);
      }
    }
    if (movement.lengthSq() > 0) this.object.position.add(movement);
    this.lastHeadPosition = this.headPosition();

    // Final hand positions
    for (let i = 0; i < 2; i++) {
      const current = this.currentHandPosition(i);
      if (ghost[i]) { this.lastHand[i].copy(current); continue; }
      const travel = current.clone().sub(this.lastHand[i]);
      const final = this.iterativeCollisionSphereCast(this.lastHand[i], this.minimumRaycastDistance, travel, this.defaultPrecision, !both);
      if (final) {
        this.lastHand[i].copy(final); colliding[i] = true;
        handEnt[i] = this._castHit?.entity || handEnt[i];
        const surface = this.surfaceOf(this._castHit);
        if (surface) this.touchedSurfaces.add(surface);
        if (surface !== 'slippery') grip[i] = true;
        if (surface === 'bouncy') springy[i] = true;
      }
      else this.lastHand[i].copy(current);
    }

    this.storeVelocities(dt);
    this.tapFeedback(colliding, dt);

    // Letting go while moving throws the body (this is the jump).
    if ((grip[0] || grip[1]) && !this._bounced && !this.recentlyBounced) {
      const avg = this.denormalizedVelocityAverage;
      const speed = avg.length();
      if (speed > this.velocityLimit) {
        if (speed * this.jumpMultiplier > this.maxJumpSpeed) this.velocity.copy(avg).setLength(this.maxJumpSpeed);
        else this.velocity.copy(avg).multiplyScalar(this.jumpMultiplier);
      }
    }
    // Letting go of something bouncy: the throw is BOUNCY_JUMP times faster. (Done on release, so the
    // push itself feels like any surface and the jump is exactly that many times your normal one.)
    const gripping = grip[0] || grip[1];
    if (!gripping && this._springy && this.velocity.lengthSq() > 0) {
      this.velocity.multiplyScalar(BOUNCY_JUMP);
      const cap = this.maxJumpSpeed * BOUNCY_JUMP;
      if (this.velocity.length() > cap) this.velocity.setLength(cap);
    }
    this._springy = gripping && (springy[0] || springy[1]);

    // Unstick a hand that got left far behind (unless something is between it and the head).
    for (let i = 0; i < 2; i++) {
      const current = this.currentHandPosition(i);
      if (colliding[i] && current.distanceTo(this.lastHand[i]) > this.unStickDistance) {
        const h = this.headPosition();
        const toHand = current.clone().sub(h);
        const blocked = this.physics.sphereCast(h, toHand, this.minimumRaycastDistance * this.defaultPrecision, toHand.length() - this.minimumRaycastDistance, this.filter);
        if (!blocked) { this.lastHand[i].copy(current); colliding[i] = false; }
      }
    }

    this.wasTouching = colliding;
    this.touching = colliding;
  }

  // A hand that just hit something: a thump and a controller buzz, stronger the faster it hit.
  tapFeedback(colliding, dt) {
    this._realPrev ??= [null, null];
    this._tapT ??= [0, 0];
    this._offT ??= [1, 1];
    for (let i = 0; i < 2; i++) {
      const real = this.currentHandPosition(i);
      const prev = this._realPrev[i];
      const speed = prev ? real.distanceTo(prev) / dt : 0;
      this._realPrev[i] = real;
      this._tapT[i] += dt;
      const off = this._offT[i];
      this._offT[i] = colliding[i] ? 0 : off + dt;
      if (!colliding[i] || this.wasTouching[i] || this._tapT[i] < 0.08 || off < 0.06 || speed < 0.25) continue;
      this._tapT[i] = 0;
      const k = Math.min(1, speed / 4);
      if (this.tapHaptics && this.vr) {
        const act = this.gripFor(i)?.userData.source?.gamepad?.hapticActuators?.[0];
        try { act?.pulse?.(0.25 + 0.75 * k, 25 + 35 * k); } catch { /* no haptics */ }
      }
      if (this.tapSounds && this.tapVolume > 0) this.playTap(k, i);
    }
  }

  // the hit sound files, decoded once and shared
  loadTaps(ac) {
    const key = `${this.tapSoundFiles}|${this.tapSoundCount}`;
    if (GorillaPlayer._tapKey === key) return GorillaPlayer.taps;
    GorillaPlayer._tapKey = key;
    GorillaPlayer.taps = [];
    if (!this.tapSoundFiles || !this.tapSoundCount) return GorillaPlayer.taps;
    const list = GorillaPlayer.taps;
    for (let n = 1; n <= this.tapSoundCount; n++) {
      fetch(assetUrl(this.tapSoundFiles.replace('{n}', n)))
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(r.status))))
        .then((b) => ac.decodeAudioData(b))
        .then((buf) => { if (GorillaPlayer.taps === list) list.push(buf); })
        .catch(() => { /* missing: the built-in thump plays instead */ });
    }
    return list;
  }

  playTap(k, i) {
    try {
      const ac = (GorillaPlayer.audio ||= (window.canopyAudio ||= THREE.AudioContext.getContext()));
      if (ac.state !== 'running') { ac.resume().catch(() => {}); if (ac.state !== 'running') return; }
      const t = ac.currentTime;
      const taps = this.loadTaps(ac);
      if (taps.length) {
        // a random hit (not the same one twice in a row), pitched a touch per hand, louder when faster
        let n = Math.floor(Math.random() * taps.length);
        if (taps.length > 1 && n === this._lastTap) n = (n + 1) % taps.length;
        this._lastTap = n;
        const src = ac.createBufferSource(), g = ac.createGain();
        src.buffer = taps[n];
        src.playbackRate.value = (i ? 1.03 : 0.97) * (0.94 + Math.random() * 0.12);
        g.gain.value = this.tapVolume * (0.3 + 0.9 * k);
        src.connect(g).connect(ac.destination);
        src.start(t);
        return;
      }
      // a short low thump: a falling sine plus a click of filtered noise
      const o = ac.createOscillator(), og = ac.createGain();
      o.frequency.setValueAtTime(150 + 60 * k + (i ? 12 : 0), t);
      o.frequency.exponentialRampToValueAtTime(55, t + 0.09);
      og.gain.setValueAtTime(this.tapVolume * (0.25 + 0.6 * k), t);
      og.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
      const n = ac.createBufferSource();
      const buf = (GorillaPlayer.noise ||= (() => { const b = ac.createBuffer(1, ac.sampleRate * 0.05, ac.sampleRate); const d = b.getChannelData(0); for (let j = 0; j < d.length; j++) d[j] = (Math.random() * 2 - 1) * (1 - j / d.length); return b; })());
      n.buffer = buf;
      const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 900 + 1500 * k;
      const ng = ac.createGain(); ng.gain.value = this.tapVolume * 0.3 * k;
      o.connect(og).connect(ac.destination); n.connect(lp).connect(ng).connect(ac.destination);
      o.start(t); o.stop(t + 0.13); n.start(t);
    } catch { /* no audio */ }
  }

  storeVelocities(dt) {
    const n = this.velocityHistory.length;
    this.velocityIndex = (this.velocityIndex + 1) % n;
    const oldest = this.velocityHistory[this.velocityIndex];
    const current = this.object.position.clone().sub(this.lastPosition).divideScalar(dt);
    this.denormalizedVelocityAverage.add(current.clone().sub(oldest).divideScalar(n));
    oldest.copy(current);
    this.lastPosition.copy(this.object.position);
  }

  iterativeCollisionSphereCast(start, sphereRadius, movement, precision, singleHand) {
    const first = this.collisionsSphereCast(start, sphereRadius * precision, movement, precision);
    this._castHit = first?.hit || null;
    if (first) {
      // Slide a little along the surface, so two-handed grabs and braced pushes aren't 100% sticky.
      // Ice: slide all the way.
      const firstPosition = first.final;
      const slip = this.surfaceOf(first.hit) === 'slippery' ? 1 : !singleHand ? this.defaultSlideFactor : 0.001;
      const target = start.clone().add(movement);
      const slide = projectOnPlane(target.clone().sub(firstPosition), first.hit.normal).multiplyScalar(slip);
      const a = this.collisionsSphereCast(firstPosition, sphereRadius, slide, precision * precision);
      if (a) return a.final;
      const slid = slide.clone().add(firstPosition);
      const b = this.collisionsSphereCast(slid, sphereRadius, target.clone().sub(slid), precision * precision * precision);
      if (b) return b.final;
      return firstPosition;
    }
    // Sanity check with a smaller sphere, in case we started already touching a surface.
    const len = movement.length();
    if (len > 1e-9) {
      const m = movement.clone().setLength(len + sphereRadius * precision * 0.34);
      const inside = this.collisionsSphereCast(start, sphereRadius * precision * 0.66, m, precision * 0.66);
      if (inside) { this._castHit = inside.hit; return start.clone(); }
    }
    return null;
  }

  collisionsSphereCast(start, sphereRadius, movement, precision) {
    const ph = this.physics, f = this.filter;
    const len = movement.length();
    let hit = ph.sphereCast(start, movement, sphereRadius * precision, len + sphereRadius * (1 - precision), f);
    if (hit) {
      let final = hit.point.clone().addScaledVector(hit.normal, sphereRadius);
      const toFinal = final.clone().sub(start);
      const tl = toFinal.length();
      const inner = ph.sphereCast(start, toFinal, sphereRadius * precision * precision, tl + sphereRadius * (1 - precision * precision), f);
      if (inner) {
        final = start.clone().add(toFinal.normalize().multiplyScalar(Math.max(0, hit.distance - sphereRadius * (1 - precision * precision))));
        hit = inner;
      } else {
        const ray = ph.raycast(start, toFinal, tl + sphereRadius * precision * precision * 0.999, f);
        if (ray) return { hit: ray, final: start.clone() };
      }
      return { hit, final };
    }
    const ray = ph.raycast(start, movement, len + sphereRadius * precision * 0.999, f);
    if (ray) return { hit: ray, final: start.clone() };
    return null;
  }

  // ------------------------------------------------------------------ camera
  placeCamera() {
    if (!this.camComp || this.vr) return;
    const camEntity = this.camComp.entity;
    this.camComp.camera.position.set(0, 0, 0);
    this.camComp.camera.quaternion.identity();
    const head = this.headPosition();
    if (this.firstPerson || this.uiFirstPerson) {
      camEntity.setWorldPose(head, this.headQuat);
      return;
    }
    const look = new THREE.Vector3(0, 0, -1).applyQuaternion(this.headQuat);
    const pivot = head.clone().addScaledVector(UP, 0.25);
    const back = look.clone().negate();
    const hit = this.physics.sphereCast(pivot, back, 0.15, this.cameraDistance, this.filter);
    const dist = hit ? Math.max(0.3, hit.distance - 0.05) : this.cameraDistance;
    camEntity.setWorldPose(pivot.clone().addScaledVector(back, dist), this.headQuat);
  }

  // ------------------------------------------------------------------ debug spheres
  makeDebug() {
    const g = new THREE.SphereGeometry(1, 12, 8);
    const mk = (color) => {
      const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color, wireframe: true, depthTest: false }));
      m.renderOrder = 999;
      this.scene.three.add(m);
      return m;
    };
    this.debug = [mk(0xff4040), mk(0xff4040), mk(0x40ff60), mk(0x40ff60), mk(0xffffff), mk(0xffffff)];
  }
  updateDebug() {
    if (!this.debug) this.makeDebug();
    for (let i = 0; i < 2; i++) {
      this.debug[i].position.copy(this.currentHandPosition(i));
      this.debug[i].scale.setScalar(this.minimumRaycastDistance);
      this.debug[i + 2].position.copy(this.lastHand[i]);
      this.debug[i + 2].scale.setScalar(this.minimumRaycastDistance * 1.2);
    }
    this.debug[4].position.copy(this.headPosition()); this.debug[4].scale.setScalar(this.headRadius);
    this.debug[5].position.copy(this.headPosition()).addScaledVector(UP, -this.bodyDrop); this.debug[5].scale.setScalar(this.bodyRadius);
  }

  // ------------------------------------------------------------------ for other scripts (GorillaAvatar)
  get handPositions() { return this.lastHand; }
  get headWorldPosition() { return this.headPosition(); }
}

function projectOnPlane(v, n) { return v.sub(n.clone().multiplyScalar(v.dot(n))); }
