// Cosmetics: hats, things to hold, the owner's crown and the mod badge.
//
//   PlayerCosmetics  puts a player's items on their avatar (GorillaAvatar adds it by itself)
//   Mirror           a real mirror: shows your whole body, also in first person and VR
//   CosmeticShop     a panel with everything there is to buy with coins
//   OutfitPanel      a panel to put your items on and take them off
//
// Coins and what you own are kept by the game's database (wallet_get, wallet_claim, cosmetic_buy):
// 2000 coins the first time you play and 500 more to claim once a day. Staff own everything. What you
// wear is kept on this device (engine.wardrobe) and sent to the other players in your lobby by
// GorillaNetwork; they only show what the database says you own. The crown only shows on the owner
// and the badge only on mods.
//
// The models are made by tools/cosmetics in the engine folder.
import * as THREE from 'three';
import { Component } from '/gorilla/engine/Component.js';
import { Assets, assetUrl } from '/gorilla/engine/Assets.js';
import { TouchPanel, PALETTE, mix, tone } from '/gorilla/engine/components/TouchPanel.js';

const DIR = 'assets/models/cosmetics/';
const STORE = 'canopy.wardrobe2';          // the free cosmetics before coins were kept in 'canopy.wardrobe'
const SLOTS = ['head', 'face', 'mouth', 'left', 'right', 'badge'];
const ON_HEAD = ['head', 'face', 'mouth'];
// at: where it sits on the bone (model units), turn: extra rotation in degrees, size; price in coins
// (the database has the real prices: cosmetic_prices)
const ITEMS = {
  cap: { name: 'Cap', kind: 'head', at: [0, 0.47, -0.02], turn: [-9, 0, 0], size: 1.05, price: 500 },
  beanie: { name: 'Beanie', kind: 'head', at: [0, 0.33, 0], turn: [-6, 0, 0], price: 600 },
  hardhat: { name: 'Hard Hat', kind: 'head', at: [0, 0.4, 0], turn: [-5, 0, 0], price: 750 },
  partyhat: { name: 'Party Hat', kind: 'head', at: [0.05, 0.53, 0], turn: [-5, 0, -9], price: 800 },
  cowboyhat: { name: 'Cowboy Hat', kind: 'head', at: [0, 0.45, -0.01], turn: [-7, 0, 0], price: 1200 },
  headphones: { name: 'Headphones', kind: 'head', at: [0, 0.2, 0], price: 1500 },
  tophat: { name: 'Top Hat', kind: 'head', at: [0, 0.45, -0.01], turn: [-4, 0, 5], price: 2000 },
  halo: { name: 'Halo', kind: 'head', at: [0, 0.8, -0.02], turn: [10, 0, 5], price: 3000 },
  glasses: { name: 'Nerd Glasses', kind: 'face', at: [0, 0.2, 0], price: 700 },
  moustache: { name: 'Moustache', kind: 'mouth', at: [0, 0.2, 0], price: 600 },
  cookie: { name: 'Cookie', kind: 'hand', price: 300 },
  banana: { name: 'Banana', kind: 'hand', price: 300 },
  pizza: { name: 'Pizza Slice', kind: 'hand', price: 400 },
  wrench: { name: 'Wrench', kind: 'hand', price: 800 },
  knife: { name: 'Knife', kind: 'hand', price: 1000 },
  crown: { name: 'Crown', kind: 'head', role: 'owner', at: [0, 0.5, 0] },
  badge: { name: 'Mod Badge', kind: 'badge', role: 'mod' },
};
const SHOP = Object.keys(ITEMS).filter((id) => !ITEMS[id].role);
const kindOf = (slot) => (slot === 'left' || slot === 'right' ? 'hand' : slot);
const fits = (id, slot) => typeof id === 'string' && Object.hasOwn(ITEMS, id) && ITEMS[id].kind === kindOf(slot);

// Only known items in the right place, role items only for that role, and (for other players) only
// what the database says they own: items null = not known yet, so none of the shop's
function cleanOutfit(o, role, items) {
  const out = {}, own = Array.isArray(items) ? new Set(items) : null;
  for (const slot of SLOTS) {
    const id = o?.[slot], ok = fits(id, slot) && (ITEMS[id].role ? ITEMS[id].role === role : !!own?.has(id));
    out[slot] = ok ? id : null;
  }
  return out;
}

export const formatCoins = (n) => (Number(n) || 0).toLocaleString('en-US');
export function waitText(sec) {
  const min = Math.max(1, Math.ceil(sec / 60)), h = Math.floor(min / 60), m = min % 60;
  return h ? (m ? `${h}h ${m}m` : `${h}h`) : `${m}m`;
}

// ---------------------------------------------------------------- what you own and wear
export function getWardrobe(engine) { return (engine.wardrobe ||= new Wardrobe(engine)); }

class Wardrobe {
  constructor(engine) {
    this.engine = engine;
    this._handlers = new Set();
    let s = null;
    try { localStorage.removeItem('canopy.wardrobe'); s = JSON.parse(localStorage.getItem(STORE)); } catch { /* none yet */ }
    const list = (x) => (Array.isArray(x) ? x.filter((id) => typeof id === 'string' && Object.hasOwn(ITEMS, id)) : []);
    this.owned = new Set(list(s?.owned).filter((id) => !ITEMS[id].role));   // what the database said last time
    this.coins = Number.isFinite(s?.coins) ? s.coins : null;
    this.prices = Object.fromEntries(SHOP.map((id) => [id, ITEMS[id].price]));
    this.claimAt = null;        // performance.now() when the daily coins can be claimed (null = not known yet)
    this.loaded = false;        // heard from the database this time
    this.busy = null;           // 'claim' or the item being bought
    this.error = '';
    this.given = new Set(list(s?.given));       // role items that were put on for you once
    this.saved = {};
    for (const slot of SLOTS) { const id = s?.outfit?.[slot]; this.saved[slot] = fits(id, slot) ? id : null; }
    this.sync();
  }

  on(event, fn) { this._handlers.add(fn); return () => this._handlers.delete(fn); }
  get role() { return this.engine.mod?.role || null; }
  get outfit() {
    const o = {};
    for (const slot of SLOTS) { const id = this.saved[slot]; o[slot] = id && fits(id, slot) && this.has(id) ? id : null; }
    return o;
  }
  has(id) { return ITEMS[id].role ? ITEMS[id].role === this.role : this.owned.has(id); }
  price(id) { return this.prices[id] ?? ITEMS[id].price ?? 0; }
  // the items you can put in a slot
  choices(slot) { return Object.keys(ITEMS).filter((id) => fits(id, slot) && this.has(id)); }
  wear(slot, id) { if (id && !(fits(id, slot) && this.has(id))) return; this.saved[slot] = id || null; this.changed(); }

  get canClaim() { return this.claimAt !== null && performance.now() >= this.claimAt; }
  get claimWait() { return this.claimAt === null ? null : Math.max(0, Math.ceil((this.claimAt - performance.now()) / 1000)); }
  // shown once when the daily coins are ready (the game's pop-up asks for it)
  takeNote() {
    if (!this.canClaim || this._noted) return null;
    this._noted = true;
    return { kind: 'coins', name: 'Daily coins ready!', color: '#ffc531', got: performance.now() };
  }

  // the database, through the game's player sign-in (Speedrun: engine.mod)
  async call(name, args = {}) {
    for (let i = 0; !this.engine.mod; i++) { if (i > 120) throw new Error('Offline'); await new Promise((r) => setTimeout(r, 500)); }
    return this.engine.mod.rpc(name, args);
  }
  take(r) {
    if (!r || typeof r !== 'object') return;
    if (Number.isFinite(r.coins)) this.coins = r.coins;
    this.owned = new Set((Array.isArray(r.owned) ? r.owned : []).filter((id) => Object.hasOwn(ITEMS, id) && !ITEMS[id].role));
    if (r.prices && typeof r.prices === 'object') for (const [id, v] of Object.entries(r.prices)) if (Object.hasOwn(this.prices, id) && Number.isFinite(v)) this.prices[id] = v;
    this.claimAt = performance.now() + Math.max(0, Number(r.claim_in) || 0) * 1000;
    this.loaded = true;
  }
  async sync() {
    clearTimeout(this._retry);
    try { this.take(await this.call('wallet_get')); this.error = ''; }
    catch (err) { console.warn('Coins:', err.message); this._retry = setTimeout(() => this.sync(), 20000); }
    this.changed();
  }
  async claim() {
    if (this.busy || !this.canClaim) return;
    this.busy = 'claim'; this.error = ''; this.changed();
    try { const r = await this.call('wallet_claim'); this.take(r); this._noted = false; this.justClaimed = r?.claimed ? performance.now() : 0; }
    catch (err) { this.error = niceError(err); }
    this.busy = null; this.changed();
  }
  async buy(id) {
    if (this.busy || !SHOP.includes(id) || this.has(id)) return;
    this.busy = id; this.error = ''; this.changed();
    try { this.take(await this.call('cosmetic_buy', { p_item: id })); }
    catch (err) { this.error = niceError(err); }
    this.busy = null; this.changed();
  }

  // the owner's crown and the mods' badge go on by themselves the first time
  checkRole() {
    const role = this.role;
    if (role === this._role) return;
    this._role = role;
    for (const [id, item] of Object.entries(ITEMS)) if (item.role && item.role === role && !this.given.has(id)) { this.given.add(id); this.saved[item.kind] = id; }
    if (this.loaded) this.sync();   // staff own everything: ask again when that changes
    this.changed();
  }

  changed() {
    try { localStorage.setItem(STORE, JSON.stringify({ owned: [...this.owned], coins: this.coins, given: [...this.given], outfit: this.saved })); } catch { /* storage full or blocked */ }
    for (const fn of [...this._handlers]) { try { fn(this); } catch (err) { console.error(err); } }
  }
}
function niceError(err) {
  const m = String(err?.message || err);
  if (/not enough coins/i.test(m)) return 'Not enough coins';
  if (/offline|fetch|network/i.test(m)) return 'Offline: try again soon';
  return m.length > 60 ? 'Something went wrong' : m;
}

// ---------------------------------------------------------------- the models
async function loadItem(name) {
  const { root } = await Assets.instantiateModel(`${DIR}${name}.glb`);
  root.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true;
    if (o.material.name === 'glow') { o.material = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }); o.castShadow = false; }
  });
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
    const want = this.wardrobe ? this.wardrobe.outfit : cleanOutfit(a.outfit, a.role, a.items);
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
    if (ON_HEAD.includes(slot)) {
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
    const badges = own.flatMap(({ a }) => { const w = a.getComponent('PlayerCosmetics')?.worn; return [w?.badge?.holder]; }).filter(Boolean).map((o) => [o, o.visible]);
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
    for (const id of Object.keys(ITEMS)) picture(id);   // all of them now, so turning a page shows them at once
    this._off = this.wardrobe.on('change', () => { this.layout(); this.draw(); });
    super.start();
  }

  onDetach() { this._off?.(); super.onDetach(); }

  drawPicture(id, x, y, size) {
    const img = picture(id);
    if (img.complete && img.naturalWidth) this.ctx.drawImage(img, x, y, size, size);
  }
}

// your coins, and the daily claim: the top right of both panels
function coinPill(panel, right, y, size = 6.4) {
  const { ctx } = panel, w = panel.wardrobe, str = w?.coins === null || w?.coins === undefined ? '…' : formatCoins(w.coins);
  const tw = panel.text(str, -999, -999, { size, weight: 700 }), pw = tw + size * 3.6, h = size * 2.3;
  ctx.fillStyle = 'rgba(0,0,0,0.35)'; roundRectPath(ctx, right - pw, y - h / 2, pw, h, h / 2); ctx.fill();
  drawCoin(ctx, right - pw + h / 2, y, size * 0.75);
  panel.text(str, right - size * 0.9 - tw, y + 0.3, { size, weight: 700, color: '#ffd75e' });
  return pw;
}
export function drawCoin(ctx, x, y, r) {
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fillStyle = '#e5a91d'; ctx.fill();
  ctx.beginPath(); ctx.arc(x, y - r * 0.08, r * 0.78, 0, Math.PI * 2); ctx.fillStyle = '#ffd75e'; ctx.fill();
  ctx.fillStyle = '#e5a91d'; ctx.fillRect(x - r * 0.12, y - r * 0.5, r * 0.24, r * 0.9);
}
function roundRectPath(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x, y, w, h, r) : ctx.rect(x, y, w, h); }

export class CosmeticShop extends WardrobePanel {
  static category = 'UI';
  static allowMultiple = false;
  static props = { ...WardrobePanel.panelSize };

  start() { this.page = 0; this.sure = null; super.start(); }
  // the wait for the next daily coins counts down
  update(dt) {
    super.update(dt);
    const t = performance.now(), w = this.wardrobe;
    if (t - (this._tick || 0) > 20000 || (w?.canClaim && !this.elements.some((e) => e.id === 'claim'))) { this._tick = t; this.layout(); this.draw(); }
  }
  get pages() { return Math.ceil(SHOP.length / 8); }

  layout() {
    const W = this.canvas.width, H = this.canvas.height, pad = 10, gap = 6, top = 40, w = this.wardrobe, page = this.page || 0;
    const els = [], cw = (W - pad * 2 - gap * 3) / 4, ch = (H - top - pad - 26 - gap) / 2;
    if (w?.canClaim) els.push({ id: 'claim', label: w.busy === 'claim' ? 'Claiming…' : 'Claim 500', color: PALETTE.green, rect: [W - pad - 64, 10, 64, 20], disabled: !!w.busy });
    SHOP.slice(page * 8, page * 8 + 8).forEach((id, i) => {
      const x = pad + (i % 4) * (cw + gap), y = top + Math.floor(i / 4) * (ch + gap);
      els.push({ id: 'card:' + id, item: id, card: true, button: false, rect: [x, y, cw, ch] });
      if (!w?.has(id)) {
        const sure = this.sure?.id === id && this.sure.until > performance.now(), poor = w?.coins !== null && w?.coins !== undefined && w.coins < w.price(id);
        els.push({ id: 'buy:' + id, item: id, label: w?.busy === id ? '…' : sure ? 'Sure?' : 'Buy', color: sure ? PALETTE.orange : PALETTE.green, rect: [x + 6, y + ch - 22, cw - 12, 17], disabled: !w?.loaded || !!w?.busy || (poor && !sure) });
      }
    });
    if (this.pages > 1) {
      els.push({ id: 'prev', icon: 'back', color: PALETTE.grey, rect: [W / 2 - 62, H - pad - 22, 30, 22], disabled: page === 0 });
      els.push({ id: 'next', icon: 'next', color: PALETTE.grey, rect: [W / 2 + 32, H - pad - 22, 30, 22], disabled: page >= this.pages - 1 });
    }
    this.elements = els;
  }

  drawContent(ctx, W, H) {
    const w = this.wardrobe, pad = 10;
    this.text('Shop', 14, 21, { size: 11, weight: 700 });
    const right = w?.canClaim ? W - pad - 64 - 6 : W - pad;
    coinPill(this, right, 20);
    if (!w?.canClaim && w?.claimWait) this.text(`Next 500 in ${waitText(w.claimWait)}`, right, 35, { size: 3.8, align: 'right', color: PALETTE.light, weight: 500 });
    for (const e of this.elements) {
      if (!e.card) continue;
      const [x, y, cw, ch] = e.rect, id = e.item, have = w?.has(id), s = Math.min(cw - 8, ch - 44);
      this.box(x, y, cw, ch, { fill: PALETTE.grey, radius: 8, edge: PALETTE.ink });
      this.drawPicture(id, x + (cw - s) / 2, y + 3, s);
      this.text(ITEMS[id].name, x + cw / 2, y + ch - 33, { size: 5, align: 'center', maxWidth: cw - 6 });
      if (have) this.text('Owned', x + cw / 2, y + ch - 14, { size: 5.4, align: 'center', color: PALETTE.green, weight: 700 });
      else {
        const p = formatCoins(w?.price(id)), tw = this.text(p, -999, -999, { size: 4.6, weight: 700 }), cx = x + cw / 2 - (tw + 7) / 2;
        drawCoin(ctx, cx + 2.5, y + ch - 26, 2.8);
        this.text(p, cx + 7, y + ch - 25.7, { size: 4.6, weight: 700, color: '#ffd75e' });
      }
    }
    for (const e of this.elements) if (!e.card) this.drawButton(e, { disabled: e.disabled, size: 5.4 });
    if (this.pages > 1) this.text(`${(this.page || 0) + 1} / ${this.pages}`, W / 2, H - pad - 11, { size: 5.4, align: 'center', color: PALETTE.light });
    if (w?.error) this.text(w.error, 14, H - pad - 11, { size: 4.4, color: '#ff8a8f', maxWidth: W / 2 - 75 });
    else if (w && !w.loaded) this.text('Loading coins…', 14, H - pad - 11, { size: 4.4, color: PALETTE.light, maxWidth: W / 2 - 75 });
  }

  // Buy asks once more before it spends your coins
  onPress(e) {
    const w = this.wardrobe;
    if (e.id === 'claim') w.claim();
    else if (e.id === 'prev' || e.id === 'next') { this.page = Math.max(0, Math.min(this.pages - 1, (this.page || 0) + (e.id === 'next' ? 1 : -1))); this.sure = null; }
    else if (e.id.startsWith('buy:')) {
      if (this.sure?.id === e.item && this.sure.until > performance.now()) { this.sure = null; w.buy(e.item); }
      else { this.sure = { id: e.item, until: performance.now() + 4000 }; w.error = ''; setTimeout(() => { if (this.sure?.id === e.item) { this.sure = null; this.layout(); this.draw(); } }, 4100); }
    }
    this.layout(); this.draw();
  }
}

const ROWS = { head: 'Head', face: 'Face', mouth: 'Mouth', left: 'Left hand', right: 'Right hand', badge: 'Badge' };

export class OutfitPanel extends WardrobePanel {
  static category = 'UI';
  static allowMultiple = false;
  static props = { ...WardrobePanel.panelSize };

  start() { this.slot = 'head'; super.start(); }

  layout() {
    const W = this.canvas.width, H = this.canvas.height, w = this.wardrobe, top = 40, pad = 10, gap = 5;
    this.rows = SLOTS.filter((slot) => slot !== 'badge' || w?.choices(slot).length);
    if (!this.rows.includes(this.slot)) this.slot = 'head';
    const left = 112, rowH = Math.min(30, (H - top - pad + gap) / this.rows.length - gap);
    this.elements = this.rows.map((slot, r) => ({ id: `slot:${slot}`, slot, tab: true, selected: slot === this.slot, rect: [pad, top + r * (rowH + gap), left - pad - 6, rowH] }));
    // what you own for that slot
    const gx = left, gw = W - pad - gx, cols = 3, size = (gw - gap * (cols - 1)) / cols;
    (w?.choices(this.slot) || []).forEach((item, i) => this.elements.push({ id: `${this.slot}:${item}`, slot: this.slot, item, rect: [gx + (i % cols) * (size + gap), top + Math.floor(i / cols) * (size + gap), size, size] }));
  }

  drawContent(ctx, W, H) {
    const w = this.wardrobe, outfit = w?.outfit || {}, pad = 10;
    this.text('Outfit', 14, 21, { size: 11, weight: 700 });
    coinPill(this, W - pad, 20);
    for (const e of this.elements) {
      const [x, y, ew, h] = e.rect;
      if (e.tab) {
        const hot = this.hover === e.id, fill = e.selected ? PALETTE.blue : PALETTE.slate;
        this.box(x, y, ew, h, { fill: hot ? tone(fill, 0.1) : fill, radius: 7, edge: hot ? PALETTE.white : PALETTE.ink, inset: !e.selected });
        const on = outfit[e.slot];
        this.text(ROWS[e.slot], x + 7, y + h / 2, { size: 5.2, maxWidth: on ? ew - h - 8 : ew - 12 });
        if (on) this.drawPicture(on, x + ew - h + 2, y + 2, h - 4);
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
    if (w && !w.choices(this.slot).length) {
      const msg = this.slot === 'badge' ? '' : ['left', 'right'].includes(this.slot) ? 'Buy something to hold in the shop' : `Buy something for your ${ROWS[this.slot].toLowerCase()} in the shop`;
      this.text(msg, (112 + W - pad) / 2, 60, { size: 5, align: 'center', color: PALETTE.light, maxWidth: W - 112 - pad - 8 });
    } else this.text('Press to put on, again to take off', (112 + W - pad) / 2, H - pad - 4, { size: 3.8, align: 'center', color: PALETTE.light, weight: 500 });
  }

  // press to put it on, press again to take it off
  onPress(e) {
    if (e.tab) { this.slot = e.slot; this.layout(); this.draw(); return; }
    this.wardrobe.wear(e.slot, this.wardrobe.outfit[e.slot] === e.item ? null : e.item);
  }
}
