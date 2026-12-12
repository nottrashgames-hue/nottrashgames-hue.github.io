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
// The look is pixel art: a low-resolution canvas shown with hard pixel edges, a bitmap font
// (PixelFont), flat colours with a one-pixel bevel, and notched corners instead of round ones.
// Draw with the helpers below (box, text, drawButton) so everything stays on the pixel grid.
import * as THREE from 'three';
import { Component } from '../Component.js';
import { PixelFont } from '../ui/PixelFont.js';

const CW = 320;                  // canvas width in pixels (height follows the panel's shape)

// The colours the panels use (a small retro palette).
export const PALETTE = {
  bg: '#1a1c2c', slate: '#333c57', grey: '#566c86', light: '#94b0c2', white: '#f4f4f4', ink: '#0d0e17',
  green: '#38b764', blue: '#3b5dc9', sky: '#41a6f6', red: '#b13e53', orange: '#ef7d57', yellow: '#ffcd75',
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
    this.hover = null;           // id of the button under a hand / your aim
    this.flash = null;           // { id, until } short highlight after a press
    this.elements = [];
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d');
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 4;
    this.texture.magFilter = THREE.NearestFilter;     // hard pixel edges up close
    // alphaTest: the notched corners are see-through
    this.material = new THREE.MeshBasicMaterial({ map: this.texture, toneMapped: false, fog: false, alphaTest: 0.5 });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.material);
    this.object.add(this.mesh);
    this.reticle = new THREE.Mesh(new THREE.RingGeometry(0.009, 0.016, 4, 1, Math.PI / 4), new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false, depthTest: false, transparent: true }));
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
      this.texture.dispose();   // size changed: re-upload
    }
    this.layout();
    this.draw();
  }

  onDetach() {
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
  static font(weight, px) { return `${weight} ${Math.round(px)}px system-ui, "Segoe UI", sans-serif`; }

  // A filled rectangle whose corners are cut off in steps of one pixel (n steps).
  notched(x, y, w, h, n, color) {
    const { ctx } = this;
    ctx.fillStyle = color;
    n = Math.max(0, Math.min(n, Math.floor(w / 2), Math.floor(h / 2)));
    for (let i = 0; i < n; i++) {
      ctx.fillRect(x + n - i, y + i, w - 2 * (n - i), 1);
      ctx.fillRect(x + n - i, y + h - 1 - i, w - 2 * (n - i), 1);
    }
    ctx.fillRect(x, y + n, w, h - 2 * n);
  }

  // A pixel box: dark outline, flat fill, light top-left edge and a darker bottom (raised).
  // pressed: sunk in (dark top edge instead). inset: a well (e.g. a text box).
  box(x, y, w, h, { fill, edge = PALETTE.ink, notch = 2, pressed = false, inset = false } = {}) {
    [x, y, w, h] = [x, y, w, h].map(Math.round);
    const { ctx } = this;
    this.notched(x, y, w, h, notch, edge);
    const n = Math.max(0, notch - 1);
    this.notched(x + 1, y + 1, w - 2, h - 2, n, fill);
    const light = tone(fill, 0.28), dark = tone(fill, -0.35);
    const m = Math.max(1, n);
    if (inset || pressed) {
      ctx.fillStyle = dark;
      ctx.fillRect(x + 1 + m, y + 1, w - 2 - 2 * m, 2);
      ctx.fillRect(x + 1, y + 1 + m, 1, h - 2 - 2 * m);
    } else {
      ctx.fillStyle = light;
      ctx.fillRect(x + 1 + m, y + 1, w - 2 - 2 * m, 1);
      ctx.fillRect(x + 1, y + 1 + m, 1, h - 2 - 2 * m);
      ctx.fillStyle = dark;
      ctx.fillRect(x + 1 + m, y + h - 3, w - 2 - 2 * m, 2);
      ctx.fillRect(x + w - 2, y + 1 + m, 1, h - 2 - 2 * m);
    }
  }

  // Pixel text. size: wanted capital height in canvas pixels (rounded down to a whole scale),
  // or scale directly. maxWidth shrinks it (and at scale 1 cuts it with '..') to fit.
  text(str, x, y, { size, scale, color = PALETTE.white, align = 'left', shadow = PALETTE.ink, maxWidth } = {}) {
    let s = scale || Math.max(1, Math.floor((size || 7) / PixelFont.CAP));
    if (maxWidth) {
      s = Math.min(s, PixelFont.fit(str, maxWidth));
      if (PixelFont.measure(str, s) > maxWidth) str = PixelFont.clip(str, maxWidth, s);
    }
    return PixelFont.draw(this.ctx, str, x, y, { scale: s, color, align, shadow });
  }

  draw() {
    const { ctx } = this, W = this.canvas.width, H = this.canvas.height;
    ctx.clearRect(0, 0, W, H);
    const B = this.background, A = this.accent;
    // frame: ink outline, accent line, then the panel
    this.notched(0, 0, W, H, 4, PALETTE.ink);
    this.notched(1, 1, W - 2, H - 2, 3, A);
    this.notched(3, 3, W - 6, H - 6, 2, tone(A, -0.45));
    this.notched(4, 4, W - 8, H - 8, 1, B);
    // a faint 2-pixel checker along the top and bottom, like an old console menu
    ctx.fillStyle = tone(B, 0.06);
    for (let x = 6; x < W - 6; x += 4) { ctx.fillRect(x, 6, 2, 2); ctx.fillRect(x + 2, H - 8, 2, 2); }
    ctx.textBaseline = 'middle';
    this.drawContent(ctx, W, H);
    this.texture.needsUpdate = true;
  }

  // A pixel button with a label. scale/size set the text size (default: as big as fits).
  drawButton(e, { color, label = e.label, size, scale, disabled = false, selected = false } = {}) {
    const [x, y, w, h] = e.rect.map(Math.round);
    const C = color || e.color || PALETTE.grey;
    const now = performance.now();
    const hot = !disabled && this.hover === e.id;
    const flash = this.flash?.id === e.id && this.flash.until > now;
    const pressed = flash || (selected && !disabled);
    const fill = disabled ? mix(C, PALETTE.bg, 0.55) : flash ? tone(C, 0.35) : hot ? tone(C, 0.15) : C;
    this.box(x, y, w, h, { fill, edge: hot || flash ? PALETTE.white : PALETTE.ink, pressed });
    if (!label) return;
    let s = scale || (size ? Math.max(1, Math.floor(size / PixelFont.CAP)) : PixelFont.fit(label, w - 8, (h - 6) * 0.8));
    s = Math.min(s, PixelFont.fit(label, w - 6, h - 6));
    const ty = y + Math.floor(h / 2) + (pressed ? 1 : -1);
    PixelFont.draw(this.ctx, label, x + w / 2, ty, { scale: s, align: 'center', color: disabled ? tone(C, -0.1) : PALETTE.white, shadow: disabled ? null : tone(fill, -0.6) });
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
    if (!this.clickSounds) return;
    try {
      const ac = (TouchPanel.audio ||= new AudioContext());
      if (ac.state === 'suspended') ac.resume();
      const o = ac.createOscillator(), g = ac.createGain();
      o.type = 'triangle'; o.frequency.setValueAtTime(880, ac.currentTime); o.frequency.exponentialRampToValueAtTime(440, ac.currentTime + 0.08);
      g.gain.setValueAtTime(0.12, ac.currentTime); g.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + 0.1);
      o.connect(g).connect(ac.destination); o.start(); o.stop(ac.currentTime + 0.11);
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
      const reach = hit && hit.point.distanceTo(player.headPosition()) <= player.maxArmLength;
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

export function roundRect(ctx, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
