// Cosmetics: hats, things to hold, the owner's crown and the mod badge.
//
//   PlayerCosmetics  puts a player's items on their avatar (GorillaAvatar adds it by itself)
//   Mirror           a real mirror: shows your whole body, also in first person and VR
//   CosmeticShop     a panel with everything there is to get (it's all free)
//   OutfitPanel      a panel to put your items on and take them off
//
// What you own and wear is kept on this device (engine.wardrobe) and sent to the other players in
// your lobby by GorillaNetwork. The crown and the badge can't be picked up: the crown only shows on
// the owner and the badge only on mods, and for other players that role comes from the game's
// database, not from what their game says.
//
// The models are made by tools/cosmetics in the engine folder.
import * as THREE from 'three';
import { Component } from '/gorilla/engine/Component.js';
import { Assets, assetUrl } from '/gorilla/engine/Assets.js';
import { TouchPanel, PALETTE, mix, tone } from '/gorilla/engine/components/TouchPanel.js';

const DIR = 'assets/models/cosmetics/';
const STORE = 'canopy.wardrobe';
const SLOTS = ['head', 'left', 'right', 'badge'];
// at: where it sits on the bone (model units), turn: extra rotation in degrees, size
const ITEMS = {
  tophat: { name: 'Top Hat', kind: 'head', at: [0, 0.45, -0.01], turn: [-4, 0, 5] },
  cap: { name: 'Cap', kind: 'head', at: [0, 0.47, -0.02], turn: [-9, 0, 0], size: 1.05 },
  partyhat: { name: 'Party Hat', kind: 'head', at: [0.05, 0.53, 0], turn: [-5, 0, -9] },
  cookie: { name: 'Cookie', kind: 'hand' },
  banana: { name: 'Banana', kind: 'hand' },
  knife: { name: 'Knife', kind: 'hand' },
  crown: { name: 'Crown', kind: 'head', role: 'owner', at: [0, 0.5, 0] },
  badge: { name: 'Mod Badge', kind: 'badge', role: 'mod' },
};
const kindOf = (slot) => (slot === 'left' || slot === 'right' ? 'hand' : slot);
const fits = (id, slot) => typeof id === 'string' && Object.hasOwn(ITEMS, id) && ITEMS[id].kind === kindOf(slot);

// Only known items in the right place, and role items only for that role.
function cleanOutfit(o, role) {
  const out = {};
  for (const slot of SLOTS) { const id = o?.[slot]; out[slot] = fits(id, slot) && (!ITEMS[id].role || ITEMS[id].role === role) ? id : null; }
  return out;
}

// ---------------------------------------------------------------- what you own and wear
function getWardrobe(engine) { return (engine.wardrobe ||= new Wardrobe(engine)); }

class Wardrobe {
  constructor(engine) {
    this.engine = engine;
    this._handlers = new Set();
    let s = null;
    try { s = JSON.parse(localStorage.getItem(STORE)); } catch { /* none yet */ }
    const list = (x) => (Array.isArray(x) ? x.filter((id) => typeof id === 'string' && Object.hasOwn(ITEMS, id)) : []);
    this.owned = new Set(list(s?.owned).filter((id) => !ITEMS[id].role));
    this.given = new Set(list(s?.given));       // role items that were put on for you once
    this.saved = {};
    for (const slot of SLOTS) { const id = s?.outfit?.[slot]; this.saved[slot] = fits(id, slot) && (ITEMS[id].role || this.owned.has(id)) ? id : null; }
  }

  on(event, fn) { this._handlers.add(fn); return () => this._handlers.delete(fn); }
  get role() { return this.engine.mod?.role || null; }
  get outfit() { return cleanOutfit(this.saved, this.role); }
  has(id) { return ITEMS[id].role ? ITEMS[id].role === this.role : this.owned.has(id); }
  // the items you can put in a slot
  choices(slot) { return Object.keys(ITEMS).filter((id) => fits(id, slot) && this.has(id)); }

  take(id) { if (ITEMS[id].role || this.owned.has(id)) return; this.owned.add(id); this.changed(); }
  wear(slot, id) { if (id && !(fits(id, slot) && this.has(id))) return; this.saved[slot] = id || null; this.changed(); }

  // the owner's crown and the mods' badge go on by themselves the first time
  checkRole() {
    const role = this.role;
    if (role === this._role) return;
    this._role = role;
    for (const [id, item] of Object.entries(ITEMS)) if (item.role && item.role === role && !this.given.has(id)) { this.given.add(id); this.saved[item.kind] = id; }
    this.changed();
  }

  changed() {
    try { localStorage.setItem(STORE, JSON.stringify({ owned: [...this.owned], given: [...this.given], outfit: this.saved })); } catch { /* storage full or blocked */ }
    for (const fn of [...this._handlers]) { try { fn(this); } catch (err) { console.error(err); } }
  }
}

// ---------------------------------------------------------------- the models
async function loadItem(name) {
  const { root } = await Assets.instantiateModel(`${DIR}${name}.glb`);
  root.traverse((o) => { if (o.isMesh) o.castShadow = true; });
  return root;
}

// ---------------------------------------------------------------- worn by an avatar
const FAR = 30;   // metres: past this, other players' small items aren't drawn

export class PlayerCosmetics extends Component {
  static category = 'Gorilla';
  static allowMultiple = false;
  static props = {};

  start() {
    this.avatar = this.getComponent('GorillaAvatar');
    this.worn = {};       // slot -> { id, holder }
    if (this.avatar && !this.avatar.remoteSource) this.wardrobe = getWardrobe(this.engine);
  }

  onDetach() { for (const slot of Object.keys(this.worn || {})) this.remove(slot); }

  remove(slot) { this.worn[slot]?.holder.removeFromParent(); delete this.worn[slot]; }

  lateUpdate() {
    const a = this.avatar;
    if (!a?.arms || !a.head) return;
    this.wardrobe?.checkRole();
    const want = this.wardrobe ? this.wardrobe.outfit : cleanOutfit(a.outfit, a.role);
    for (const slot of SLOTS) if ((this.worn[slot]?.id || null) !== want[slot]) { this.remove(slot); if (want[slot]) this.put(slot, want[slot]); }

    // nothing in a hand that holds the camera; the badge goes away with your own body in first person
    const held = this.wardrobe && a.playerComp?.cameraHeld;
    let far = false;
    if (!this.wardrobe) {
      const cam = this.engine.getMainCamera();
      far = !!cam && cam.getWorldPosition(_p).distanceToSquared(a.playerComp.head) > FAR * FAR;
    }
    for (const [slot, i] of [['left', 0], ['right', 1]]) {
      const holder = this.worn[slot]?.holder;
      if (!holder) continue;
      holder.visible = !far && !held?.[i];
      if (holder.visible) this.steady(holder, i);
    }
    if (this.worn.badge) this.worn.badge.holder.visible = !far && !a.armsOnly;
  }

  // In VR an item sits in the hand like the controller does: it sticks out on the thumb's side.
  // Without a controller there's no telling how a hand is turned, so it follows the forearm: upright
  // when the arm points ahead, pointing ahead when the arm hangs down.
  steady(holder, i) {
    const a = this.avatar, p = a.playerComp, bone = a.arms[i].hand.getWorldQuaternion(new THREE.Quaternion());
    if (p.vr && p.handQuat) { holder.quaternion.copy(bone.invert().multiply(p.handQuat[i]).multiply(GRIP)); return; }
    const body = a.object.getWorldQuaternion(new THREE.Quaternion());
    const ahead = new THREE.Vector3(0, 0, 1).applyQuaternion(body), arm = new THREE.Vector3(i ? -1 : 1, 0, 0).applyQuaternion(bone);
    holder.quaternion.copy(bone.invert().multiply(new THREE.Quaternion().setFromUnitVectors(ahead, arm)).multiply(body));
  }

  // An empty object on the bone, turned so +Y is up and +Z is forwards for the item
  put(slot, id) {
    const a = this.avatar, item = ITEMS[id], holder = new THREE.Group();
    holder.name = `Cosmetic ${slot}`;
    let bone;
    if (slot === 'head') {
      bone = a.head;
      const up = a.object.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(bone.parent.getWorldQuaternion(new THREE.Quaternion())).multiply(a.headRest);
      holder.quaternion.copy(up.invert());
    } else if (slot === 'badge') {
      bone = a.model.findNode('Chest');
      holder.position.set(-0.17, 0.2, 0.49);
      holder.rotation.set(-0.16, -0.1, 0.04);
      holder.scale.setScalar(0.72);
    } else {
      const s = slot === 'left' ? 1 : -1;        // the middle of the fist, along the forearm; steady() turns it
      bone = a.arms[slot === 'left' ? 0 : 1]?.hand;
      holder.position.set(s * 0.12, 0, 0.02);
    }
    if (!bone) return;
    if (item.at) holder.position.fromArray(item.at);
    if (item.turn) holder.quaternion.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(...item.turn.map((d) => d * Math.PI / 180))));
    if (item.size) holder.scale.setScalar(item.size);
    bone.add(holder);
    this.worn[slot] = { id, holder };
    loadItem(id).then((root) => holder.add(root), (err) => console.warn(`Cosmetic "${id}" could not be loaded: ${err.message}`));
  }
}
const _p = new THREE.Vector3();
// a WebXR grip: -Z points out of the fist past the thumb, -Y where the knuckles point
const GRIP = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, -1, 0)));

// ---------------------------------------------------------------- the mirror
// Before each frame the room is drawn once more from your eye's mirror image behind the glass, with
// the glass itself as the window, so every pixel of the picture is used. In VR each eye gets its own.
const GLASS_VERT = `
  uniform vec3 uMid; uniform vec3 uRight; uniform float uEyes;
  varying vec2 vUv; varying float vEye;
  #include <common>
  void main() {
    vUv = uv;
    vEye = uEyes > 1.5 && dot(cameraPosition - uMid, uRight) > 0.0 ? 1.0 : 0.0;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;
const GLASS_FRAG = `
  uniform sampler2D uMap; uniform float uOn; uniform float uTexel; uniform float uLinear; uniform float uPart; uniform float uEyes;
  varying vec2 vUv; varying float vEye;
  #include <common>
  void main() {
    vec2 p = clamp(vec2(1.0 - vUv.x, vUv.y) * uPart, vec2(uTexel), vec2(uPart - uTexel));
    vec3 c = texture2D(uMap, vec2((p.x + vEye) / uEyes, p.y)).rgb * vec3(0.97, 0.99, 1.0);
    // a faint sheen across the glass, and a darker edge
    float band = smoothstep(0.0, 0.05, abs(fract((vUv.x * 0.7 + vUv.y) * 0.9 + 0.13) - 0.5) - 0.43);
    vec2 e = min(vUv, 1.0 - vUv);
    c = mix(vec3(0.2, 0.23, 0.28), c, uOn) + band * 0.05;
    c *= 0.9 + 0.1 * smoothstep(0.0, 0.06, min(e.x, e.y));
    // the picture already looks the way it should on screen; photos are drawn in linear colours
    gl_FragColor = vec4(mix(c, pow(c, vec3(2.2)), uLinear), 1.0);
  }`;

export class Mirror extends Component {
  static category = 'Gorilla';
  static allowMultiple = false;
  static props = {
    width: { type: 'number', default: 1.2, min: 0.2, max: 6, step: 0.01, tooltip: 'Glass width in metres (faces the blue arrow)' },
    height: { type: 'number', default: 1.7, min: 0.2, max: 6, step: 0.01 },
    frame: { type: 'bool', default: true, tooltip: 'The frame with light bulbs (made for 1.2 x 1.7 m)' },
    distance: { type: 'number', default: 6.5, min: 1, max: 50, step: 0.5, tooltip: 'The mirror is only live while you are this close (m)' },
    detail: { type: 'number', default: 520, min: 64, max: 1500, step: 10, tooltip: 'Picture pixels per metre up close (VR uses three quarters of it, for each eye)' },
  };

  onAttach() {
    this.material = new THREE.ShaderMaterial({
      vertexShader: GLASS_VERT, fragmentShader: GLASS_FRAG,
      uniforms: { uMap: { value: null }, uOn: { value: 0 }, uTexel: { value: 0.001 }, uEyes: { value: 1 }, uLinear: { value: 0 }, uPart: { value: 1 }, uMid: { value: new THREE.Vector3() }, uRight: { value: new THREE.Vector3(1, 0, 0) } },
    });
    this.glass = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.material);
    this.glass.position.z = 0.02;
    this.object.add(this.glass);
    this.camera = new THREE.PerspectiveCamera();
    this.camera.matrixAutoUpdate = this.camera.matrixWorldAutoUpdate = false;
    this.apply();
  }

  onPropsChanged() { this.apply(); }

  apply() {
    this.glass.scale.set(this.width, this.height, 1);
    if (this.frame && !this.frameRoot && !this._loading) {
      this._loading = true;
      loadItem('mirror').then((root) => {
        this._loading = false;
        if (this.gone || !this.frame) return;
        root.traverse((o) => {
          if (!o.isMesh) return;
          o.castShadow = false;
          // the bulbs shine
          if (o.material.name === 'glow') o.material = this.glow = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false, fog: false });
        });
        this.frameRoot = root; this.object.add(root);
      }, (err) => console.warn('Mirror frame:', err.message));
    } else if (!this.frame && this.frameRoot) { this.frameRoot.removeFromParent(); this.frameRoot = null; }
  }

  start() {
    const three = this.scene.three, before = three.onBeforeRender;
    three.onBeforeRender = this._hook = (r, s, camera, target) => { before.call(three, r, s, camera, target); this.reflect(r, camera); };
    this._unhook = () => { if (three.onBeforeRender === this._hook) three.onBeforeRender = before; };
  }

  onDetach() {
    this.gone = true;
    this._unhook?.();
    this.glass.removeFromParent(); this.glass.geometry.dispose(); this.material.dispose();
    this.frameRoot?.removeFromParent(); this.glow?.dispose();
    this.target?.dispose();
  }

  reflect(r, camera) {
    if (this.drawing || this.gone || !this.object.visible || !camera.isPerspectiveCamera && !camera.isArrayCamera) return;
    const U = this.material.uniforms, eyes = camera.isArrayCamera && camera.cameras.length ? camera.cameras.slice(0, 2) : [camera];
    const toGlass = _m.copy(this.glass.matrixWorld).invert();
    // where each eye is: metres right of, above and in front of the middle of the glass
    const at = eyes.map((c) => { const v = new THREE.Vector3().setFromMatrixPosition(c.matrixWorld).applyMatrix4(toGlass); v.x *= this.width; v.y *= this.height; return v; });
    const near = at.every((v) => v.z > 0.03 && v.length() < this.distance);
    if (!near || !eyes.some((c) => this.inView(c))) { U.uOn.value = near ? U.uOn.value : 0; return; }

    const vr = eyes.length > 1, fine = /high|ultra/.test(this.engine.qualityLevel), samples = vr ? 2 : fine ? 4 : 0;   // smoothing is cheap on a headset, not on a small PC
    const px = this.detail * (vr ? 0.75 : fine ? 1.2 : 1), w = Math.round(this.width * px), h = Math.round(this.height * px);
    if (!this.target || this.target.width !== w * eyes.length || this.target.height !== h || this.target.samples !== samples) {
      this.target?.dispose();
      this.target = new THREE.WebGLRenderTarget(w * eyes.length, h, { colorSpace: r.outputColorSpace, internalFormat: 'RGBA8', samples });
      this.target.isXRRenderTarget = true;   // same output as the screen, so no material has to switch its shader for the mirror
      U.uMap.value = this.target.texture; U.uTexel.value = 0.5 / Math.min(w, h);
    }
    // further away the mirror looks smaller, so a smaller part of the picture is drawn
    const part = THREE.MathUtils.clamp(Math.round(16 / Math.max(...at.map((v) => v.length()))) / 10, 0.4, 1), pw = Math.round(w * part), ph = Math.round(h * part);
    U.uPart.value = part;
    U.uEyes.value = eyes.length;
    const screen = r.getRenderTarget();
    U.uLinear.value = screen && !screen.isXRRenderTarget ? 1 : 0;
    if (vr) {
      const [a, b] = eyes.map((c) => new THREE.Vector3().setFromMatrixPosition(c.matrixWorld));
      U.uMid.value.copy(a).add(b).multiplyScalar(0.5); U.uRight.value.copy(b).sub(a).normalize();
    }

    // your own avatar with its head and body, and without the mirror's glass
    const own = [];
    for (const e of this.scene.entities()) for (const c of e.components) if (c.typeName === 'GorillaAvatar' && !c.remoteSource && c.head) own.push({ a: c, only: !!c.armsOnly, head: c.head.scale.x });
    const badges = own.map(({ a }) => a.getComponent('PlayerCosmetics')?.worn?.badge?.holder).filter(Boolean).map((o) => [o, o.visible]);
    const target = r.getRenderTarget(), xr = r.xr.enabled, shadows = r.shadowMap.autoUpdate, clear = r.autoClear;
    this.drawing = true;
    this.glass.visible = false;
    try {
      for (const { a } of own) { a.showArmsOnly(false); a.head.scale.setScalar(1); }
      for (const [o] of badges) o.visible = true;
      r.xr.enabled = false; r.shadowMap.autoUpdate = false; r.autoClear = true;
      this.target.scissorTest = true;
      at.forEach((v, i) => {
        this.aim(v);
        this.target.viewport.set(i * w, 0, pw, ph); this.target.scissor.set(i * w, 0, pw, ph);
        r.setRenderTarget(this.target);
        r.render(this.scene.three, this.camera);
      });
      U.uOn.value = 1;
    } catch (err) {
      if (!this._warned) { this._warned = true; console.warn('Mirror:', err.message); }
    } finally {
      for (const { a, only, head } of own) { a.showArmsOnly(only); a.head.scale.setScalar(head); a.head.updateMatrixWorld(true); }
      for (const [o, on] of badges) o.visible = on;
      r.xr.enabled = xr; r.shadowMap.autoUpdate = shadows; r.autoClear = clear;
      r.setRenderTarget(target);
      this.glass.visible = true;
      this.drawing = false;
    }
  }

  inView(c) {
    _f.setFromProjectionMatrix(_m2.multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse));
    return _f.intersectsObject(this.glass);
  }

  // the camera at the mirror image of an eye (v, in metres from the middle of the glass), looking out through it
  aim(v) {
    const c = this.camera, w = this.width / 2, h = this.height / 2;
    c.matrixWorld.copy(this.glass.matrixWorld).multiply(_m2.makeScale(1 / this.width, 1 / this.height, 1))
      .multiply(_m2.set(-1, 0, 0, v.x, 0, 1, 0, v.y, 0, 0, -1, -v.z, 0, 0, 0, 1));
    c.matrixWorldInverse.copy(c.matrixWorld).invert();
    c.near = v.z; c.far = 1500;
    c.projectionMatrix.makePerspective(v.x - w, v.x + w, h - v.y, -h - v.y, c.near, c.far);
    c.projectionMatrixInverse.copy(c.projectionMatrix).invert();
  }
}
const _m = new THREE.Matrix4(), _m2 = new THREE.Matrix4(), _f = new THREE.Frustum();

// ---------------------------------------------------------------- the two panels
const pictures = {};
function picture(id) {
  if (!pictures[id]) {
    const img = pictures[id] = new Image();
    img.onload = () => TouchPanel.redrawAll();
    img.src = assetUrl(`${DIR}thumbs/${id}.png`);
  }
  return pictures[id];
}

class WardrobePanel extends TouchPanel {
  static panelSize = {
    width: { type: 'number', default: 1.1, min: 0.3, max: 10, step: 0.01, tooltip: 'Panel width in metres' },
    height: { type: 'number', default: 1.1, min: 0.2, max: 10, step: 0.01, tooltip: 'Panel height in metres' },
    ...TouchPanel.panelProps,
  };

  start() {
    this.wardrobe = getWardrobe(this.engine);
    this._off = this.wardrobe.on('change', () => { this.layout(); this.draw(); });
    super.start();
  }

  onDetach() { this._off?.(); super.onDetach(); }

  drawPicture(id, x, y, size) {
    const img = picture(id);
    if (img.complete && img.naturalWidth) this.ctx.drawImage(img, x, y, size, size);
  }
}

export class CosmeticShop extends WardrobePanel {
  static category = 'UI';
  static allowMultiple = false;
  static props = { ...WardrobePanel.panelSize };

  layout() {
    const W = this.canvas.width, H = this.canvas.height, pad = 12, gap = 8, top = 42;
    const w = (W - pad * 2 - gap * 2) / 3, h = (H - top - pad - gap) / 2;
    this.elements = Object.keys(ITEMS).filter((id) => !ITEMS[id].role).map((id, i) => ({
      id, rect: [pad + (i % 3) * (w + gap), top + Math.floor(i / 3) * (h + gap), w, h], disabled: !!this.wardrobe?.owned.has(id),
    }));
  }

  drawContent(ctx, W) {
    this.text('Shop', 16, 24, { size: 12, weight: 700 });
    this.text('Everything is free', W - 16, 24, { size: 6, color: PALETTE.light, align: 'right' });
    for (const e of this.elements) {
      const [x, y, w, h] = e.rect, have = e.disabled, hot = !have && this.hover === e.id, bh = 25, s = Math.min(w - 10, h - bh - 24);
      this.box(x, y, w, h, { fill: hot ? tone(PALETTE.grey, 0.08) : PALETTE.grey, radius: 9, edge: hot ? PALETTE.white : PALETTE.ink });
      this.drawPicture(e.id, x + (w - s) / 2, y + 5, s);
      this.text(ITEMS[e.id].name, x + w / 2, y + h - bh - 11, { size: 6.6, align: 'center', maxWidth: w - 10 });
      if (have) this.text('Got it', x + w / 2, y + h - bh / 2 - 2, { size: 6.4, align: 'center', color: PALETTE.green });
      else this.drawButton({ id: e.id, rect: [x + 8, y + h - bh - 1, w - 16, bh - 6], label: 'Get' }, { color: PALETTE.green, size: 6.4 });
    }
  }

  onPress(e) { this.wardrobe.take(e.id); }
}

const ROWS = { head: 'Head', left: 'Left hand', right: 'Right hand', badge: 'Badge' };

export class OutfitPanel extends WardrobePanel {
  static category = 'UI';
  static allowMultiple = false;
  static props = { ...WardrobePanel.panelSize };

  layout() {
    const W = this.canvas.width, H = this.canvas.height, w = this.wardrobe, top = 42, pad = 12, gap = 6;
    this.rows = SLOTS.filter((slot) => slot !== 'badge' || w?.choices(slot).length);
    const rowH = (H - top - pad + gap) / this.rows.length - gap, left = 78, size = Math.min(rowH - 10, (W - left - pad - 6 - gap * 3) / 4);
    this.elements = [];
    this.rows.forEach((slot, r) => {
      const y = top + r * (rowH + gap);
      this.elements.push({ id: `row:${slot}`, slot, button: false, rect: [pad, y, W - pad * 2, rowH] });
      (w?.choices(slot) || []).forEach((item, i) => this.elements.push({ id: `${slot}:${item}`, slot, item, rect: [left + i * (size + gap), y + (rowH - size) / 2, size, size] }));
    });
  }

  drawContent(ctx, W) {
    const w = this.wardrobe, outfit = w?.outfit || {};
    this.text('Outfit', 16, 24, { size: 12, weight: 700 });
    for (const e of this.elements) {
      const [x, y, ew, h] = e.rect;
      if (e.button === false) {
        this.box(x, y, ew, h, { fill: PALETTE.slate, radius: 9, inset: true });
        const words = ROWS[e.slot].split(' ');
        words.forEach((t, i) => this.text(t, x + 12, y + h / 2 + (i - (words.length - 1) / 2) * 11, { size: 6.6 }));
        if (w && !w.choices(e.slot).length) this.text(e.slot === 'head' ? 'Get a hat from the shop' : 'Get something to hold from the shop', x + 70, y + h / 2, { size: 5.6, color: PALETTE.light, maxWidth: ew - 80 });
        continue;
      }
      const on = outfit[e.slot] === e.item, hot = this.hover === e.id, fill = on ? PALETTE.blue : PALETTE.grey;
      this.box(x, y, ew, h, { fill: hot ? tone(fill, 0.1) : fill, radius: 8, edge: hot ? PALETTE.white : PALETTE.ink, pressed: on });
      this.drawPicture(e.item, x + 3, y + 3, ew - 6);
      if (on) {   // a tick in the corner
        ctx.beginPath(); ctx.arc(x + ew - 7, y + 8, 6.5, 0, Math.PI * 2); ctx.fillStyle = PALETTE.green; ctx.fill();
        ctx.strokeStyle = PALETTE.ink; ctx.lineWidth = 1.2; ctx.stroke();
        ctx.beginPath(); ctx.moveTo(x + ew - 10, y + 8); ctx.lineTo(x + ew - 7.8, y + 10.4); ctx.lineTo(x + ew - 3.8, y + 5.6);
        ctx.strokeStyle = PALETTE.white; ctx.lineWidth = 1.8; ctx.lineCap = 'round'; ctx.stroke();
      }
    }
  }

  // press to put it on, press again to take it off
  onPress(e) { this.wardrobe.wear(e.slot, this.wardrobe.outfit[e.slot] === e.item ? null : e.item); }
}
