// Shared base for in-world screens with buttons you press with your hands (Menu Screen, Lobby Screen).
//
// Pressing: in VR push a button with your hand. On desktop, walk up to the screen, look at a
// button and click (left click pokes with the left hand, right click with the right).
// The panel faces its entity's +Z axis (the blue arrow). Width/Height are in metres.
//
// Subclasses fill this.elements in layout() (each { id, rect:[x,y,w,h] in canvas pixels, ... };
// set button:false for things that can't be pressed), draw them in drawContent(ctx, W, H),
// and react in onPress(element). Elements with drag:true (sliders) get onDrag(element, x, y)
// every frame while a hand holds them, with x, y in canvas pixels.
//
// The look: a dark surface with hand-cut, slightly uneven edges, chunky cartoon buttons that sit
// on a shadow, colour emoji icons (Fluent Emoji, engine/ui/icons) and the Biscuit Crab font. Layout is in canvas units (320 across); the canvas is drawn at a higher
// resolution so text stays sharp up close. Draw with the helpers below (box, text, drawButton).
import * as THREE from 'three';
import { Component } from '../Component.js';
import { PixelFont } from '../ui/PixelFont.js';
import { ICONS } from '../ui/Icons.js';

const CW = 320;                  // canvas width in layout units (height follows the panel's shape)
const RES = 3;                   // canvas pixels per layout unit

// The colours the panels use.
export const PALETTE = {
  bg: '#121419', slate: '#1c1f26', grey: '#2a2e37', light: '#8e96a3', white: '#eef0f3', ink: '#07080a',
  green: '#2fb873', blue: '#3a6ff0', sky: '#5aa9ff', red: '#d9434b', orange: '#e8833a', yellow: '#f0c04a',
};

// hex colour helpers: mix towards white (k > 0) or black (k < 0)
const rgbOf = (hex) => { const c = new THREE.Color(hex).convertLinearToSRGB(); return [c.r * 255, c.g * 255, c.b * 255]; };
export function tone(hex, k) {
  const t = k > 0 ? 255 : 0, a = Math.abs(k);
  return '#' + rgbOf(hex).map((v) => Math.round(v + (t - v) * a).toString(16).padStart(2, '0')).join('');
}
export function mix(hexA, hexB, k) {
  const a = rgbOf(hexA), b = rgbOf(hexB);
  return '#' + a.map((v, i) => Math.round(v + (b[i] - v) * k).toString(16).padStart(2, '0')).join('');
}
const TOUCH_FRONT = 0.07;        // a hand counts as touching this close in front of the panel (m)
const TOUCH_BEHIND = 0.12;       // ...or this far through it

export class TouchPanel extends Component {
  static panelProps = {
    accent: { type: 'color', default: PALETTE.yellow, header: 'Look' },
    background: { type: 'color', default: PALETTE.bg },
    clickSounds: { type: 'bool', default: true },
    firstPersonNearby: { type: 'bool', default: true, label: 'First Person Nearby', tooltip: 'Desktop: switch to first person while standing at the screen, so your own body does not block it' },
  };

  onAttach() {
    LIVE.add(this);
    this.hover = null;           // id of the button under a hand / your aim
    this.flash = null;           // { id, until } short highlight after a press
    this.elements = [];
    this.surface = document.createElement('canvas');      // the real canvas (RES x the layout size)
    this.canvas = { width: CW, height: 64 };               // layout size: what subclasses lay out in
    this.ctx = this.surface.getContext('2d');
    this.texture = new THREE.CanvasTexture(this.surface);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 8;
    this.texture.minFilter = THREE.LinearMipmapLinearFilter;
    // the rounded corners are see-through
    this.material = new THREE.MeshBasicMaterial({ map: this.texture, toneMapped: false, fog: false, transparent: true, alphaTest: 0.02 });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.material);
    this.object.add(this.mesh);
    this.reticle = new THREE.Mesh(new THREE.RingGeometry(0.007, 0.011, 24), new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false, depthTest: false, transparent: true, opacity: 0.9 }));
    this.reticle.renderOrder = 10;
    this.reticle.visible = false;
    this.object.add(this.reticle);
    this.apply();
  }

  onPropsChanged() { this.apply(); }

  apply() {
    this.mesh.scale.set(this.width, this.height, 1);
    const ch = Math.max(64, Math.round(CW * this.height / this.width));
    if (this.canvas.width !== CW || this.canvas.height !== ch) {
      this.canvas.width = CW; this.canvas.height = ch;
      this.surface.width = CW * RES; this.surface.height = ch * RES;
      this.texture.dispose();   // size changed: re-upload
    }
    this.layout();
    this.draw();
  }

  onDetach() {
    LIVE.delete(this);
    this.mesh.removeFromParent(); this.reticle.removeFromParent();
    this.mesh.geometry.dispose(); this.material.dispose(); this.texture.dispose();
    this.reticle.geometry.dispose(); this.reticle.material.dispose();
    if (this.player) { this.player.uiReach = [null, null]; this.player.uiFirstPerson = false; }
  }

  layout() { this.elements = []; }
  drawContent() {}
  onPress() {}
  onDrag() {}

  _drag(e, x, y, start) {
    if (start) this.click();
    this.onDrag(e, x, y);
    this.draw();
  }

  // ------------------------------------------------------------------ drawing helpers
  static srgb(hex) { return new THREE.Color(hex).convertLinearToSRGB(); }
  static css(c, a = 1) { return `rgba(${Math.round(c.r * 255)},${Math.round(c.g * 255)},${Math.round(c.b * 255)},${a})`; }
  static font(weight, px) { return `normal ${Math.round(px)}px ${PixelFont.FAMILY}`; }

  // redraw every panel (the font or the icons just arrived)
  static redrawAll() { for (const p of LIVE) { try { p.layout(); p.draw(); } catch { /* not ready */ } } }

  // A filled rounded rectangle (n = corner radius in layout units). Kept under its old name.
  notched(x, y, w, h, n, color) {
    const { ctx } = this;
    ctx.fillStyle = color;
    roundRect(ctx, x, y, w, h, Math.max(0, Math.min(n * 2, w / 2, h / 2)));
    ctx.fill();
  }

  // A control surface: flat fill, rounded corners. inset: a well (text box, track). pressed: a
  // little darker. edge: an outline colour (ink = none).
  box(x, y, w, h, { fill, edge = PALETTE.ink, notch = 2, pressed = false, inset = false, radius } = {}) {
    const { ctx } = this;
    const r = Math.max(0, Math.min(radius ?? Math.min(6, notch * 2 + 2), w / 2, h / 2));
    if (inset) {   // a well (text box, track): sunk in, darker
      ctx.fillStyle = mix(fill, '#000000', 0.35);
      roundRect(ctx, x, y, w, h, r); ctx.fill();
      ctx.save(); roundRect(ctx, x, y, w, h, r); ctx.clip();
      ctx.fillStyle = 'rgba(0,0,0,0.35)'; ctx.fillRect(x, y, w, 1.6);
      ctx.restore();
      ctx.strokeStyle = 'rgba(255,255,255,0.07)'; ctx.lineWidth = 1; roundRect(ctx, x, y, w, h, r); ctx.stroke();
    } else {
      // a chunky cartoon block: it sits on its own dark shadow and drops onto it when pressed
      const drop = Math.min(2.2, h * 0.09), down = pressed ? drop * 0.7 : 0;
      ctx.fillStyle = mix(fill, '#000000', 0.55);
      roundRect(ctx, x, y + drop, w, h, r); ctx.fill();
      ctx.fillStyle = pressed ? tone(fill, -0.1) : fill;
      roundRect(ctx, x, y + down, w, h, r); ctx.fill();
      ctx.save(); roundRect(ctx, x, y + down, w, h, r); ctx.clip();   // a band of light along the top
      ctx.fillStyle = 'rgba(255,255,255,0.1)'; ctx.fillRect(x, y + down, w, Math.min(2.2, h * 0.14));
      ctx.restore();
      ctx.strokeStyle = 'rgba(0,0,0,0.5)'; ctx.lineWidth = 1;
      roundRect(ctx, x, y + down, w, h, r); ctx.stroke();
    }
    if (edge && edge !== PALETTE.ink) {
      ctx.strokeStyle = edge === PALETTE.white ? 'rgba(255,255,255,0.75)' : edge;
      ctx.lineWidth = 1.4;
      roundRect(ctx, x + 0.4, y + 0.4 + (pressed && !inset ? Math.min(2.2, h * 0.09) * 0.7 : 0), w - 0.8, h - 0.8, Math.max(0, r - 0.4));
      ctx.stroke();
    }
  }

  // Text. size: capital height in layout units (or scale: 1 = 7 units). maxWidth shrinks it a
  // little, then cuts it with '…'. weight: 400 regular, 600 semibold, 700 bold.
  text(str, x, y, { size, scale, color = PALETTE.white, align = 'left', shadow = null, maxWidth, weight = 600, tracking = 0 } = {}) {
    let s = scale || (size || 7) / PixelFont.CAP;
    str = String(str ?? '');
    if (maxWidth) {
      const w = PixelFont.measure(str, s, weight);
      if (w > maxWidth) {
        s = Math.max(s * 0.8, s * maxWidth / w);
        if (PixelFont.measure(str, s, weight) > maxWidth) str = PixelFont.clip(str, maxWidth, s, weight);
      }
    }
    return PixelFont.draw(this.ctx, str, x, y, { scale: s, color, align, shadow, weight, tracking });
  }

  // A small label above a group of controls (quiet, spaced capitals).
  caption(str, x, y, { color = PALETTE.light, align = 'left' } = {}) {
    return this.text(String(str).toUpperCase(), x, y, { size: 4.2, color, align, weight: 700, tracking: 0.6 });
  }

  draw() {
    const { ctx } = this, W = this.canvas.width, H = this.canvas.height;
    ctx.setTransform(RES, 0, 0, RES, 0, 0);
    ctx.clearRect(0, 0, W, H);
    this.drawFrame(ctx, W, H);
    ctx.textBaseline = 'middle';
    this.drawContent(ctx, W, H);
    this.texture.needsUpdate = true;
  }

  // The panel itself: dark, with hand-cut uneven edges (kept inside the canvas so the wobble isn't
  // cut off). Subclasses can draw their own shape, e.g. with tabs sticking out.
  drawFrame(ctx, W, H) {
    this.drawSheet(ctx, 2.5, 2.5, W - 5, H - 5);
  }

  drawSheet(ctx, x, y, w, h, r = 12) {
    const B = this.background;
    const g = ctx.createLinearGradient(0, y, 0, y + h);
    g.addColorStop(0, tone(B, 0.06)); g.addColorStop(1, tone(B, -0.08));
    ctx.fillStyle = g;
    roundRect(ctx, x, y, w, h, r, 2.2); ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.13)'; ctx.lineWidth = 1.6;
    roundRect(ctx, x + 0.7, y + 0.7, w - 1.4, h - 1.4, r - 0.7, 2.2); ctx.stroke();
  }

  // A button with a label. Neutral buttons are grey; coloured ones are for the main action.
  // scale/size set the text size (default: fits the button).
  drawButton(e, { color, label = e.label, size, scale, disabled = false, selected = false, icon = e.icon } = {}) {
    const [x, y, w, h] = e.rect;
    const C = color || e.color || PALETTE.grey;
    const now = performance.now();
    const hot = !disabled && this.hover === e.id;
    const flash = this.flash?.id === e.id && this.flash.until > now;
    let fill = disabled ? mix(C, this.background, 0.6) : flash ? tone(C, 0.22) : hot ? tone(C, 0.1) : selected ? tone(C, 0.14) : C;
    this.box(x, y, w, h, { fill: flash ? C : fill, pressed: flash, edge: hot ? PALETTE.white : PALETTE.ink, radius: Math.min(7, h / 2.6) });
    if (selected && !disabled) {   // a small accent bar along the bottom
      this.ctx.fillStyle = this.accent;
      roundRect(this.ctx, x + w * 0.3, y + h - 3, w * 0.4, 1.6, 0.8); this.ctx.fill();
    }
    if (!label && !icon) return;
    const lum = luminance(fill);
    const textColor = disabled ? mix(PALETTE.white, this.background, 0.55) : lum > 0.62 ? PALETTE.ink : PALETTE.white;
    const iconRoom = icon ? Math.min(h * 0.42, 9) + 4 : 0;
    let s = scale || (size ? size / PixelFont.CAP : PixelFont.fit(label || 'M', w - 14 - iconRoom, h * 0.3, 0.8));
    s = Math.min(s, PixelFont.fit(label || 'M', w - 8 - iconRoom, h - 6));
    const cy = y + h / 2 + (flash ? Math.min(2.2, h * 0.09) * 0.7 : 0);
    if (icon) {
      const is = Math.min(h * 0.5, 11);
      const ia = disabled ? 0.35 : 1;
      if (!label) { drawIcon(this.ctx, icon, x + w / 2, cy, is, textColor, ia); return; }
      const tw = PixelFont.measure(label, s);
      const total = is + 4 + tw;
      drawIcon(this.ctx, icon, x + (w - total) / 2 + is / 2, cy, is, textColor, ia);
      PixelFont.draw(this.ctx, label, x + (w - total) / 2 + is + 4, cy, { scale: s, color: textColor });
      return;
    }
    PixelFont.draw(this.ctx, label, x + w / 2, cy, { scale: s, align: 'center', color: textColor });
  }

  // ------------------------------------------------------------------ hit testing
  // World point -> panel-local metres (x right, y up, z out of the panel).
  toLocal(p) { return this.mesh.worldToLocal(p.clone()).multiply(new THREE.Vector3(this.width, this.height, 1)); }
  toCanvas(local) {
    return [(local.x / this.width + 0.5) * this.canvas.width, (0.5 - local.y / this.height) * this.canvas.height];
  }
  elementAt(cx, cy, margin = 0) {
    for (const e of this.elements) {
      if (e.button === false || e.disabled) continue;
      const [x, y, w, h] = e.rect;
      if (cx >= x - margin && cx <= x + w + margin && cy >= y - margin && cy <= y + h + margin) return e;
    }
    return null;
  }
  raycast(origin, dir, maxDist = 8) {
    const ray = new THREE.Ray(origin, dir.clone().normalize());
    this.mesh.updateWorldMatrix(true, false);
    const n = new THREE.Vector3(0, 0, 1).transformDirection(this.mesh.matrixWorld);
    const c = new THREE.Vector3().setFromMatrixPosition(this.mesh.matrixWorld);
    if (ray.direction.dot(n) >= 0) return null;   // looking at the back
    const t = ray.distanceToPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(n, c));
    if (t === null || t > maxDist) return null;
    const point = ray.at(t, new THREE.Vector3());
    const local = this.toLocal(point);
    if (Math.abs(local.x) > this.width / 2 || Math.abs(local.y) > this.height / 2) return null;
    const [cx, cy] = this.toCanvas(local);
    return { point, local, cx, cy, distance: t };
  }

  press(e) {
    if (!e) return;
    this.flash = { id: e.id, until: performance.now() + 180 };
    this.click();
    this.onPress(e);
    this.draw();
  }

  click() {
    if (this.clickSounds) TouchPanel.playClick();
  }

  // The UI click (engine/ui/sounds/click.mp3), on the same audio context as the rest of the game.
  // Any UI can call it: TouchPanel.playClick().
  static playClick(volume = 0.9) {
    try {
      const ac = THREE.AudioContext.getContext();
      if (ac.state === 'suspended') ac.resume();
      const sound = loadClick(ac);
      if (!sound.buffer) { sound.ready.then(() => TouchPanel.playClick(volume)); return; }   // first click: still decoding
      const src = ac.createBufferSource(), g = ac.createGain();
      src.buffer = sound.buffer; g.gain.value = volume;
      src.connect(g).connect(ac.destination);
      src.start(0, sound.offset);
    } catch { /* no audio */ }
  }

  // ------------------------------------------------------------------ play mode
  start() {
    this.handLock = [false, false];
    this._poked = [false, false];
    this._dragging = [null, null];
    this._prevZ = [Infinity, Infinity];
    this.layout();
    this.draw();
  }

  findPlayer() {
    if (this.player?.entity?.scene === this.scene) return this.player;
    this.player = null;
    for (const e of this.scene.entities()) {
      const p = e.components.find((c) => c.typeName === 'GorillaPlayer');
      if (p) { this.player = p; break; }
    }
    return this.player;
  }

  mainCamera() {
    if (this.player?.camComp?.camera) return this.player.camComp.camera;
    for (const e of this.scene.entities()) {
      const c = e.components.find((c) => c.typeName === 'Camera' && c.main && c.enabled);
      if (c?.camera) return c.camera;
    }
    return null;
  }

  update() {
    const player = this.findPlayer();
    const vr = !!this.engine.renderer.xr.isPresenting;
    this.reticle.visible = false;
    const hover = this.updateTouch(player, vr);
    if (player) {
      const local = this.toLocal(player.headPosition());
      const near = local.z > 0 && local.z < player.maxArmLength + 0.4 && Math.abs(local.x) < this.width / 2 + 1 && Math.abs(local.y) < this.height / 2 + 1.5;
      // several panels may share one player: only the one you stand at turns first person on
      if (near && this.firstPersonNearby && !vr) { player.uiFirstPerson = true; player._uiPanel = this; }
      else if (player._uiPanel === this || !player._uiPanel) { player.uiFirstPerson = false; player._uiPanel = null; }
    }
    let redraw = hover !== this.hover;
    if (this.flash && this.flash.until < performance.now()) { this.flash = null; redraw = true; }
    this.hover = hover;
    if (redraw) this.draw();
  }

  // Hands press buttons. Desktop: clicking while looking at a button sends that hand to poke it.
  updateTouch(player, vr) {
    let hover = null;
    const input = this.engine.input;
    if (player && !vr) {
      const cam = this.mainCamera();
      const hit = cam ? this.raycast(cam.getWorldPosition(new THREE.Vector3()), cam.getWorldDirection(new THREE.Vector3())) : null;
      const reach = hit && hit.point.distanceTo(player.headPosition()) <= (player.menuReach ?? player.maxArmLength);
      if (hit) {
        this.reticle.visible = true;
        this.reticle.position.set(hit.local.x, hit.local.y, 0.004);
        this.reticle.material.color.set(reach ? 0xffffff : 0x777777);
        this.reticle.scale.setScalar(this.width / 1.2);
      }
      player.uiReach ??= [null, null];
      if (hit) player._uiAim = this;
      for (const [i, b] of [[0, 0], [1, 2]]) {
        if (player._uiAim !== this) continue;   // another panel is being aimed at
        const held = input.getMouseButton(b);
        // one click = one poke: after pressing, the hand comes back until the button is released
        if (this._poked[i]) { player.uiReach[i] = null; if (!held) this._poked[i] = false; continue; }
        if (held && reach && (input.getMouseButtonDown(b) || player.uiReach[i])) {
          // aim a little behind the surface so the hand ends up pressing into it
          const n = new THREE.Vector3(0, 0, 1).transformDirection(this.mesh.matrixWorld);
          player.uiReach[i] = hit.point.clone().addScaledVector(n, -0.03);
        } else player.uiReach[i] = null;
      }
      if (!hit) {
        // looked away: stop reaching for this panel
        if (player._uiAim === this) { player._uiAim = null; player.uiReach = [null, null]; }
        if (!input.getMouseButton(0)) this._poked[0] = false;
        if (!input.getMouseButton(2)) this._poked[1] = false;
      }
    } else if (player) player.uiReach = [null, null];

    (player?.lastHand || []).forEach((h, i) => {
      if (!h) return;
      const local = this.toLocal(h);
      const prevZ = this._prevZ[i];
      this._prevZ[i] = local.z;
      const aimed = player._uiAim === this ? player.uiReach?.[i] : null;
      const dragging = this._dragging[i] && this.elements.find((x) => x.id === this._dragging[i]);
      if (aimed) {
        // desktop poke: press the button you aimed at once the hand gets there
        const [tx, ty] = this.toCanvas(this.toLocal(aimed));
        const te = dragging || this.elementAt(tx, ty, 6);
        if (te) hover = te.id;
        if (dragging) this._drag(dragging, tx, ty, false);          // keep sliding while the button is held
        else if (te && h.distanceTo(aimed) < 0.08) {
          if (te.drag) { this._dragging[i] = te.id; this._drag(te, tx, ty, true); }
          else { this._poked[i] = true; this.handLock[i] = true; this.press(te); }
        }
        return;
      }
      if (!vr) this._dragging[i] = null;
      // desktop hands are busy walking: only a deliberate poke (above) presses buttons
      if (!vr) return;
      const inside = Math.abs(local.x) <= this.width / 2 + 0.05 && Math.abs(local.y) <= this.height / 2 + 0.05;
      const near = inside && local.z < 0.25 && local.z > -TOUCH_BEHIND;
      const touching = inside && local.z <= TOUCH_FRONT && local.z > -TOUCH_BEHIND;
      const [cx, cy] = this.toCanvas(local);
      const e = near ? this.elementAt(cx, cy, 6) : null;
      if (e) hover = e.id;
      if (!touching) { this.handLock[i] = false; this._dragging[i] = null; return; }
      if (dragging) { hover = dragging.id; this._drag(dragging, cx, cy, false); return; }
      if (this.handLock[i]) return;
      this.handLock[i] = true;                  // one press per touch
      // only a push from in front counts (not a hand coming up from behind or sliding in sideways)
      if (e && prevZ > TOUCH_FRONT) {
        if (e.drag) { this._dragging[i] = e.id; this._drag(e, cx, cy, true); }
        else this.press(e);
      }
    });
    return hover;
  }
}

function luminance(hex) {
  const c = new THREE.Color(hex).convertLinearToSRGB();
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
}

// ---------------------------------------------------------------- icons
// Cartoon sticker icons: Phosphor shapes (engine/ui/Icons.js, MIT) filled with a bright colour,
// with a thick dark outline, a gloss along the top and a hard drop shadow. A name with no shape
// falls back to the simple line drawings below.
const LIVE = new Set();
const CLICK_URL = new URL('../ui/sounds/click.mp3', import.meta.url);
const clickBytes = typeof fetch !== 'undefined' ? fetch(CLICK_URL).then((r) => r.arrayBuffer()).catch(() => null) : Promise.resolve(null);
let clickSound = null;
function loadClick(ac) {
  if (clickSound) return clickSound;
  clickSound = { buffer: null, offset: 0 };
  clickSound.ready = clickBytes.then((b) => b && ac.decodeAudioData(b.slice(0))).then((buf) => {
    if (!buf) return;
    const d = buf.getChannelData(0);
    let i = 0; while (i < d.length && Math.abs(d[i]) < 0.01) i++;
    clickSound.offset = Math.max(0, i / buf.sampleRate - 0.003);
    clickSound.buffer = buf;
  }).catch(() => {});
  return clickSound;
}
// decode it ahead of the first click
setTimeout(() => { try { loadClick(THREE.AudioContext.getContext()); } catch { /* no audio */ } }, 0);          // panels on screen, redrawn when the font arrives
const PATHS = {};
for (const [k, v] of Object.entries(ICONS)) PATHS[k] = v.paths.map((d) => (typeof Path2D !== 'undefined' ? new Path2D(d) : null));
if (typeof window !== 'undefined') window.addEventListener('canopy-font', () => TouchPanel.redrawAll());
export const iconNames = Object.keys(ICONS);

// An icon (size = height in layout units, centred on x, y). alpha fades it (disabled buttons).
// color: only used by the fallback line icons; stickers keep their own colour unless tint is set.
export function drawIcon(ctx, name, x, y, size, color, alpha = 1, tint = null) {
  const paths = PATHS[name];
  if (!paths?.[0]) { lineIcon(ctx, name, x, y, size, color); return; }
  const s = size * 1.25, k = s / 256;
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.translate(x - s / 2, y - s / 2);
  ctx.scale(k, k);
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  const ink = '#14161c', outline = 30;
  // hard shadow
  ctx.save(); ctx.translate(6, 18);
  ctx.fillStyle = 'rgba(0,0,0,0.45)'; ctx.strokeStyle = 'rgba(0,0,0,0.45)'; ctx.lineWidth = outline;
  for (const p of paths) { ctx.stroke(p); ctx.fill(p); }
  ctx.restore();
  // outline, then the colour
  ctx.strokeStyle = ink; ctx.lineWidth = outline;
  for (const p of paths) ctx.stroke(p);
  ctx.fillStyle = tint || ICONS[name].color;
  for (const p of paths) ctx.fill(p);
  // gloss: a lighter band across the top of the shape
  ctx.save();
  const clip = new Path2D(); for (const p of paths) clip.addPath(p);
  ctx.clip(clip);
  ctx.fillStyle = 'rgba(255,255,255,0.32)';
  ctx.beginPath(); ctx.ellipse(110, 40, 150, 70, -0.2, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
  ctx.restore();
}

function lineIcon(ctx, name, x, y, size, color) {
  const s = size / 2;
  ctx.save();
  ctx.translate(x, y);
  ctx.strokeStyle = color; ctx.fillStyle = color;
  ctx.lineWidth = Math.max(1, size * 0.13); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.beginPath();
  switch (name) {
    case 'plus': ctx.moveTo(-s, 0); ctx.lineTo(s, 0); ctx.moveTo(0, -s); ctx.lineTo(0, s); ctx.stroke(); break;
    case 'back': ctx.moveTo(s * 0.4, -s * 0.8); ctx.lineTo(-s * 0.4, 0); ctx.lineTo(s * 0.4, s * 0.8); ctx.stroke(); break;
    case 'next': ctx.moveTo(-s * 0.4, -s * 0.8); ctx.lineTo(s * 0.4, 0); ctx.lineTo(-s * 0.4, s * 0.8); ctx.stroke(); break;
    case 'play': ctx.moveTo(-s * 0.55, -s * 0.8); ctx.lineTo(s * 0.75, 0); ctx.lineTo(-s * 0.55, s * 0.8); ctx.closePath(); ctx.fill(); break;
    case 'edit': ctx.moveTo(-s * 0.8, s * 0.8); ctx.lineTo(-s * 0.7, s * 0.3); ctx.lineTo(s * 0.45, -s * 0.85); ctx.lineTo(s * 0.85, -s * 0.45); ctx.lineTo(-s * 0.3, s * 0.7); ctx.closePath(); ctx.stroke(); break;
    case 'trash': ctx.moveTo(-s * 0.85, -s * 0.55); ctx.lineTo(s * 0.85, -s * 0.55); ctx.moveTo(-s * 0.3, -s * 0.55); ctx.lineTo(-s * 0.25, -s * 0.85); ctx.lineTo(s * 0.25, -s * 0.85); ctx.lineTo(s * 0.3, -s * 0.55);
      ctx.moveTo(-s * 0.6, -s * 0.4); ctx.lineTo(-s * 0.5, s * 0.85); ctx.lineTo(s * 0.5, s * 0.85); ctx.lineTo(s * 0.6, -s * 0.4); ctx.stroke(); break;
    case 'refresh': ctx.arc(0, 0, s * 0.75, -Math.PI * 0.35, Math.PI * 1.35); ctx.stroke(); ctx.beginPath();
      ctx.moveTo(s * 0.45, -s * 0.95); ctx.lineTo(s * 0.6, -s * 0.45); ctx.lineTo(s * 0.1, -s * 0.4); ctx.stroke(); break;
    case 'undo': ctx.arc(s * 0.1, s * 0.1, s * 0.65, Math.PI * 1.1, Math.PI * 0.45, false); ctx.stroke(); ctx.beginPath();
      ctx.moveTo(-s * 0.85, -s * 0.5); ctx.lineTo(-s * 0.55, s * 0.05); ctx.lineTo(-s * 0.05, -s * 0.25); ctx.stroke(); break;
    case 'copy': ctx.strokeRect(-s * 0.75, -s * 0.45, s * 1.15, s * 1.25); ctx.beginPath(); ctx.moveTo(-s * 0.35, -s * 0.75); ctx.lineTo(s * 0.75, -s * 0.75); ctx.lineTo(s * 0.75, s * 0.45); ctx.stroke(); break;
    case 'cube': ctx.moveTo(0, -s); ctx.lineTo(s * 0.87, -s * 0.5); ctx.lineTo(s * 0.87, s * 0.5); ctx.lineTo(0, s); ctx.lineTo(-s * 0.87, s * 0.5); ctx.lineTo(-s * 0.87, -s * 0.5); ctx.closePath();
      ctx.moveTo(-s * 0.87, -s * 0.5); ctx.lineTo(0, 0); ctx.lineTo(s * 0.87, -s * 0.5); ctx.moveTo(0, 0); ctx.lineTo(0, s); ctx.stroke(); break;
    case 'sphere': ctx.arc(0, 0, s * 0.9, 0, Math.PI * 2); ctx.stroke(); ctx.beginPath(); ctx.ellipse(0, 0, s * 0.9, s * 0.32, 0, 0, Math.PI * 2); ctx.stroke(); break;
    case 'pyramid': ctx.moveTo(0, -s); ctx.lineTo(s * 0.95, s * 0.75); ctx.lineTo(-s * 0.95, s * 0.75); ctx.closePath(); ctx.moveTo(0, -s); ctx.lineTo(s * 0.15, s * 0.75); ctx.stroke(); break;
    case 'flag': ctx.moveTo(-s * 0.6, s); ctx.lineTo(-s * 0.6, -s); ctx.lineTo(s * 0.8, -s * 0.5); ctx.lineTo(-s * 0.6, 0); ctx.stroke(); break;
    case 'pin': ctx.arc(0, -s * 0.25, s * 0.55, Math.PI * 0.85, Math.PI * 0.15); ctx.lineTo(0, s); ctx.closePath(); ctx.stroke(); break;
    case 'dot': ctx.arc(0, 0, s * 0.55, 0, Math.PI * 2); ctx.fill(); break;
    case 'move': for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { ctx.moveTo(0, 0); ctx.lineTo(dx * s, dy * s); ctx.moveTo(dx * s - dy * s * 0.35 - dx * s * 0.35, dy * s - dx * s * 0.35 - dy * s * 0.35); ctx.lineTo(dx * s, dy * s); ctx.lineTo(dx * s + dy * s * 0.35 - dx * s * 0.35, dy * s + dx * s * 0.35 - dy * s * 0.35); } ctx.stroke(); break;
    case 'rotate': ctx.arc(0, 0, s * 0.75, Math.PI * 0.2, Math.PI * 1.75); ctx.stroke(); ctx.beginPath(); ctx.moveTo(s * 0.9, -s * 0.15); ctx.lineTo(s * 0.62, s * 0.38); ctx.lineTo(s * 0.2, s * 0.05); ctx.stroke(); break;
    case 'scale': ctx.strokeRect(-s * 0.85, -s * 0.1, s * 0.95, s * 0.95); ctx.beginPath(); ctx.moveTo(-s * 0.1, s * 0.1); ctx.lineTo(s * 0.85, -s * 0.85); ctx.moveTo(s * 0.3, -s * 0.85); ctx.lineTo(s * 0.85, -s * 0.85); ctx.lineTo(s * 0.85, -s * 0.3); ctx.stroke(); break;
    case 'grid': for (const k of [-1, 0, 1]) { ctx.moveTo(k * s * 0.6, -s * 0.9); ctx.lineTo(k * s * 0.6, s * 0.9); ctx.moveTo(-s * 0.9, k * s * 0.6); ctx.lineTo(s * 0.9, k * s * 0.6); } ctx.stroke(); break;
    case 'upload': ctx.moveTo(0, s * 0.5); ctx.lineTo(0, -s * 0.85); ctx.moveTo(-s * 0.55, -s * 0.3); ctx.lineTo(0, -s * 0.85); ctx.lineTo(s * 0.55, -s * 0.3); ctx.moveTo(-s * 0.85, s * 0.45); ctx.lineTo(-s * 0.85, s * 0.9); ctx.lineTo(s * 0.85, s * 0.9); ctx.lineTo(s * 0.85, s * 0.45); ctx.stroke(); break;
    case 'save': ctx.moveTo(0, -s * 0.9); ctx.lineTo(0, s * 0.35); ctx.moveTo(-s * 0.5, -s * 0.15); ctx.lineTo(0, s * 0.35); ctx.lineTo(s * 0.5, -s * 0.15); ctx.moveTo(-s * 0.85, s * 0.45); ctx.lineTo(-s * 0.85, s * 0.9); ctx.lineTo(s * 0.85, s * 0.9); ctx.lineTo(s * 0.85, s * 0.45); ctx.stroke(); break;
    case 'stop': ctx.rect(-s * 0.6, -s * 0.6, s * 1.2, s * 1.2); ctx.fill(); break;
    case 'mic': ctx.moveTo(-s * 0.3, -s * 0.2); ctx.arc(0, -s * 0.2, s * 0.3, Math.PI, 0, false); ctx.lineTo(s * 0.3, s * 0.05); ctx.arc(0, s * 0.05, s * 0.3, 0, Math.PI, false); ctx.closePath(); ctx.fill();
      ctx.beginPath(); ctx.arc(0, s * 0.05, s * 0.55, 0.15, Math.PI - 0.15, false); ctx.moveTo(0, s * 0.6); ctx.lineTo(0, s * 0.95); ctx.stroke(); break;
    case 'film': ctx.strokeRect(-s * 0.9, -s * 0.6, s * 1.25, s * 1.2); ctx.beginPath(); ctx.moveTo(s * 0.35, -s * 0.15); ctx.lineTo(s * 0.95, -s * 0.5); ctx.lineTo(s * 0.95, s * 0.5); ctx.lineTo(s * 0.35, s * 0.15); ctx.closePath(); ctx.fill(); break;
    case 'close': ctx.moveTo(-s * 0.7, -s * 0.7); ctx.lineTo(s * 0.7, s * 0.7); ctx.moveTo(s * 0.7, -s * 0.7); ctx.lineTo(-s * 0.7, s * 0.7); ctx.stroke(); break;
    case 'person': ctx.arc(0, -s * 0.45, s * 0.38, 0, Math.PI * 2); ctx.fill(); ctx.beginPath(); ctx.ellipse(0, s * 0.65, s * 0.72, s * 0.45, 0, Math.PI, 0); ctx.fill(); break;
    case 'clock': ctx.arc(0, 0, s * 0.85, 0, Math.PI * 2); ctx.moveTo(0, -s * 0.5); ctx.lineTo(0, 0); ctx.lineTo(s * 0.35, s * 0.2); ctx.stroke(); break;
    default: ctx.arc(0, 0, s * 0.4, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();
}

// A rounded rectangle with hand-cut, uneven edges: the outline wanders in and out a little, the
// same way every time for the same box. wobble scales how much (0 = a clean rounded rectangle).
export function roundRect(ctx, x, y, w, h, r, wobble = 1) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  const amp = wobble * Math.min(1.5, Math.min(w, h) * 0.06);
  if (amp >= 0.12) { unevenRect(ctx, x, y, w, h, r, amp); return; }
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// the outline of a rounded rectangle, walked in small steps and nudged in and out by a smooth wave
function unevenRect(ctx, x, y, w, h, r, amp) {
  // the same box (by its centre) always gets the same wobble, so fills and outlines line up
  let seed = Math.round(x + w / 2) * 73856093 ^ Math.round(y + h / 2) * 19349663;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const p1 = rnd() * 6.28, p2 = rnd() * 6.28, p3 = rnd() * 6.28;
  // slow, lazy waves: hand-cut, not fuzzy
  const wave = (t) => 0.62 * Math.sin(t * 0.05 + p1) + 0.28 * Math.sin(t * 0.13 + p2) + 0.1 * Math.sin(t * 0.3 + p3);
  // each corner a little rounder or sharper than the others
  const rc = [0, 1, 2, 3].map(() => Math.min(r * (0.55 + rnd() * 0.85), w / 2, h / 2));
  ctx.beginPath();
  let t = 0, first = true;
  const step = 2.5;
  const put = (px, py, nx, ny) => {
    const d = amp * wave(t);
    if (first) { ctx.moveTo(px + nx * d, py + ny * d); first = false; } else ctx.lineTo(px + nx * d, py + ny * d);
  };
  const side = (ax, ay, bx, by, nx, ny) => {
    const len = Math.hypot(bx - ax, by - ay), n = Math.max(1, Math.ceil(len / step));
    for (let i = 0; i < n; i++) { const k = i / n; put(ax + (bx - ax) * k, ay + (by - ay) * k, nx, ny); t += len / n; }
  };
  const corner = (cx, cy, a0, cr) => {
    const len = cr * Math.PI / 2, n = Math.max(1, Math.ceil(len / step));
    for (let i = 0; i < n; i++) { const a = a0 + (i / n) * Math.PI / 2, nx = Math.cos(a), ny = Math.sin(a); put(cx + nx * cr, cy + ny * cr, nx, ny); t += len / n; }
  };
  const [a, b, c, d] = rc;   // top-left, top-right, bottom-right, bottom-left
  side(x + a, y, x + w - b, y, 0, -1); corner(x + w - b, y + b, -Math.PI / 2, b);
  side(x + w, y + b, x + w, y + h - c, 1, 0); corner(x + w - c, y + h - c, 0, c);
  side(x + w - c, y + h, x + d, y + h, 0, 1); corner(x + d, y + h - d, Math.PI / 2, d);
  side(x, y + h - d, x, y + a, -1, 0); corner(x + a, y + a, Math.PI, a);
  ctx.closePath();
}
