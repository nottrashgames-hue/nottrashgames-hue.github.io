// Menu Screen: an in-world menu panel (put it on a screen in your spawn).
//
// Two big buttons: PLAY (green, left) and CREATE (blue, right). Each one can open a scene
// (Play Scene / Create Scene in the Inspector). Scripts can also react to them:
//   window.addEventListener('menu-button', (e) => e.detail.button)   // 'play' or 'create'
//
// Pressing works like every touch panel: push with your hand in VR; on desktop look at a
// button and click (left click = left hand, right click = right hand).
import { TouchPanel, PALETTE, tone, drawIcon } from './TouchPanel.js';

const SCENE_EXT = ['.scene.json'];

export class MenuScreen extends TouchPanel {
  static category = 'UI';
  static allowMultiple = false;
  static props = {
    width: { type: 'number', default: 1.2, min: 0.2, max: 10, step: 0.01, tooltip: 'Panel width in metres' },
    height: { type: 'number', default: 0.8, min: 0.2, max: 10, step: 0.01, tooltip: 'Panel height in metres' },
    playLabel: { type: 'string', default: 'PLAY', header: 'Left Button' },
    playColor: { type: 'color', default: PALETTE.green },
    playScene: { type: 'asset', ext: SCENE_EXT, default: '', tooltip: 'Scene to open when this button is pressed (empty = only send the menu-button event)' },
    playHint: { type: 'string', default: '', tooltip: 'A short line under the label' },
    createLabel: { type: 'string', default: 'CREATE', header: 'Right Button' },
    createColor: { type: 'color', default: PALETTE.blue },
    createScene: { type: 'asset', ext: SCENE_EXT, default: '', tooltip: 'Scene to open when this button is pressed (empty = only send the menu-button event)' },
    createHint: { type: 'string', default: '', tooltip: 'A short line under the label' },
    ...TouchPanel.panelProps,
  };

  layout() {
    const W = this.canvas.width, H = this.canvas.height;
    const pad = W * 0.05, gap = W * 0.035, bw = (W - pad * 2 - gap) / 2, bh = H - pad * 2;
    this.elements = [
      { id: 'play', label: this.playLabel, hint: this.playHint, icon: 'play', color: this.playColor, rect: [pad, pad, bw, bh] },
      { id: 'create', label: this.createLabel, hint: this.createHint, icon: 'plus', color: this.createColor, rect: [pad + bw + gap, pad, bw, bh] },
    ];
  }

  // Two big tiles: an icon in a circle, the label and a short hint, left-aligned.
  drawContent() {
    const { ctx } = this;
    for (const e of this.elements) {
      const [x, y, w, h] = e.rect;
      const hot = this.hover === e.id, flash = this.flash?.id === e.id && this.flash.until > performance.now();
      const C = e.color;
      const fill = flash ? tone(C, 0.2) : hot ? tone(C, 0.08) : C;
      this.box(x, y, w, h, { fill, radius: 10, edge: hot || this.loading === e.id ? PALETTE.white : PALETTE.ink });
      const pad = w * 0.1, r = Math.min(w, h) * 0.13;
      ctx.beginPath(); ctx.arc(x + pad + r, y + pad + r, r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,0.16)'; ctx.fill();
      drawIcon(ctx, e.icon, x + pad + r + (e.icon === 'play' ? r * 0.08 : 0), y + pad + r, r * 0.9, PALETTE.white);
      const size = Math.min(h * 0.12, w * 0.11);
      this.text(e.label, x + pad, y + h - pad - (e.hint ? size * 2.1 : size * 0.6), { size, weight: 700, maxWidth: w - pad * 2 });
      if (e.hint) this.text(e.hint, x + pad, y + h - pad - size * 0.45, { size: size * 0.48, weight: 500, color: 'rgba(255,255,255,0.75)', maxWidth: w - pad * 2 });
    }
  }

  start() { super.start(); this.loading = false; }

  onPress(e) {
    if (this.loading) return;
    this.scene.menuChoice = e.id;
    window.dispatchEvent(new CustomEvent('menu-button', { detail: { button: e.id, label: e.label } }));
    const path = e.id === 'play' ? this.playScene : this.createScene;
    if (path) {
      this.loading = e.id;   // the button stays lit while the scene loads
      setTimeout(() => this.engine.loadScene(path).catch((err) => { this.loading = false; this.draw(); console.error(err.message); }), 200);
    } else {
      console.log(`Menu: ${e.label} pressed. Pick a ${e.id === 'play' ? 'Play' : 'Create'} Scene on the Menu Screen to open a scene.`);
    }
  }
}
