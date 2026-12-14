// Loading screen: covers the view (on a screen and in VR) while a scene loads, and fades away
// once everything is ready. Engine.loadScene shows it; Engine.render draws it over the scene, so
// the scene keeps drawing underneath (that uploads its textures and shaders before you see it).
import * as THREE from 'three';
import { PixelFont } from './ui/PixelFont.js';

const CW = 1024, CH = 320;            // the card's canvas
const FADE_MS = 400;

export class LoadingScreen {
  constructor(engine) {
    this.engine = engine;
    this.visible = false;
    this.title = '';
    this.status = '';
    this.progress = 0;
    this.shown = 0;                     // smoothed progress bar
  }

  build() {
    const scene = new THREE.Scene();
    // the backdrop: a sphere around your head, dark blue-grey at the top, near black at the bottom
    const geo = new THREE.SphereGeometry(1, 32, 16);
    const top = new THREE.Color('#1c2331'), bottom = new THREE.Color('#090b0f'), col = [];
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) { const t = (pos.getY(i) + 1) / 2; const c = bottom.clone().lerp(top, t * t); col.push(c.r, c.g, c.b); }
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    this.backdrop = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, depthTest: false, depthWrite: false, transparent: true, fog: false, toneMapped: false }));
    this.backdrop.renderOrder = 0;
    this.backdrop.frustumCulled = false;
    // the card: title, progress bar, what it is waiting for
    this.canvas = document.createElement('canvas'); this.canvas.width = CW; this.canvas.height = CH;
    this.ctx = this.canvas.getContext('2d');
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.minFilter = THREE.LinearMipmapLinearFilter;
    this.texture.anisotropy = 4;
    this.card = new THREE.Mesh(new THREE.PlaneGeometry(1, CH / CW), new THREE.MeshBasicMaterial({ map: this.texture, transparent: true, depthTest: false, depthWrite: false, fog: false, toneMapped: false }));
    this.card.renderOrder = 1;
    this.card.frustumCulled = false;
    scene.add(this.backdrop, this.card);
    this.scene = scene;
  }

  show(title = '') {
    if (!this.scene) this.build();
    this.title = title; this.status = ''; this.progress = 0; this.shown = 0;
    this.visible = true; this.fading = 0; this.opacity = 1; this.placed = false; this._drawn = 0;
  }

  hide() { if (this.visible && !this.fading) this.fading = performance.now(); }

  // draw over the scene the camera just rendered
  render(camera) {
    if (!this.visible) return;
    const now = performance.now();
    if (this.fading) {
      this.opacity = 1 - (now - this.fading) / FADE_MS;
      if (this.opacity <= 0) { this.visible = false; this.fading = 0; return; }
    }
    const r = this.engine.renderer;
    const view = r.xr.isPresenting ? r.xr.getCamera() : camera;
    const head = new THREE.Vector3(), quat = new THREE.Quaternion(), scale = new THREE.Vector3();
    view.matrixWorld.decompose(head, quat, scale);
    const s = camera.getWorldScale(new THREE.Vector3()).x || 1;
    this.backdrop.position.copy(head);
    this.backdrop.scale.setScalar(8 * s);
    // the card floats in front of you; it follows when you turn well away from it
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(quat); fwd.y = 0;
    if (fwd.lengthSq() < 1e-4) fwd.set(0, 0, -1);
    fwd.normalize();
    const want = head.clone().addScaledVector(fwd, 1.6 * s);
    if (!this.placed) { this.card.position.copy(want); this.placed = true; }
    else {
      const cur = this.card.position.clone().sub(head); cur.y = 0;
      if (cur.angleTo(fwd) > 0.6 || Math.abs(cur.length() - 1.6 * s) > 0.3 * s) this.recentre = true;
      if (this.recentre) { this.card.position.lerp(want, 0.08); if (this.card.position.distanceTo(want) < 0.01 * s) this.recentre = false; }
      this.card.position.y = head.y;
    }
    this.card.scale.setScalar((r.xr.isPresenting ? 1.1 : 1.9) * s);   // bigger on a flat screen
    this.card.lookAt(head);
    this.backdrop.material.opacity = this.card.material.opacity = Math.max(0, this.opacity);
    this.shown += (this.progress - this.shown) * 0.12;
    if (now - this._drawn > 60) { this._drawn = now; this.draw(now); }

    const auto = r.autoClear;
    r.autoClear = false;
    r.clearDepth();
    r.render(this.scene, camera);
    r.autoClear = auto;
  }

  draw(now) {
    const ctx = this.ctx, font = PixelFont.FAMILY;
    ctx.clearRect(0, 0, CW, CH);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = '#eef0f3'; ctx.font = `normal 70px ${font}`;
    ctx.fillText(fit(ctx, this.title || 'Loading', CW - 80), CW / 2, 96);
    // progress bar: the filled part, and a soft light running along it
    const bx = 262, by = 168, bw = 500, bh = 10;
    ctx.fillStyle = 'rgba(255,255,255,0.12)'; pill(ctx, bx, by, bw, bh); ctx.fill();
    const fw = Math.max(bh, bw * Math.min(1, this.shown));
    ctx.fillStyle = '#f0c04a'; pill(ctx, bx, by, fw, bh); ctx.fill();
    const t = (now / 1400) % 1, gx = bx + t * (bw + 120) - 60;
    const g = ctx.createLinearGradient(gx - 60, 0, gx + 60, 0);
    g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(0.5, 'rgba(255,255,255,0.35)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.save(); pill(ctx, bx, by, bw, bh); ctx.clip(); ctx.fillStyle = g; ctx.fillRect(bx, by, bw, bh); ctx.restore();
    ctx.fillStyle = '#8e96a3'; ctx.font = `normal 36px ${font}`;
    ctx.fillText(this.status, CW / 2, 236);
    this.texture.needsUpdate = true;
  }
}

function pill(ctx, x, y, w, h) {
  const r = h / 2;
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.arc(x + w - r, y + r, r, -Math.PI / 2, Math.PI / 2);
  ctx.lineTo(x + r, y + h); ctx.arc(x + r, y + r, r, Math.PI / 2, Math.PI * 1.5); ctx.closePath();
}
function fit(ctx, text, max) {
  if (ctx.measureText(text).width <= max) return text;
  while (text.length > 1 && ctx.measureText(text + '…').width > max) text = text.slice(0, -1);
  return text + '…';
}
