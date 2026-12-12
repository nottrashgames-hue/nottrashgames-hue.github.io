// Menu Screen: an in-world menu panel (put it on a screen in your spawn).
//
// Two big buttons: PLAY (green, left) and CREATE (blue, right). Each one can open a scene
// (Play Scene / Create Scene in the Inspector). Scripts can also react to them:
//   window.addEventListener('menu-button', (e) => e.detail.button)   // 'play' or 'create'
//
// Pressing works like every touch panel: push with your hand in VR; on desktop look at a
// button and click (left click = left hand, right click = right hand).
import { TouchPanel, PALETTE } from './TouchPanel.js';
import { PixelFont } from '../ui/PixelFont.js';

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
    createLabel: { type: 'string', default: 'CREATE', header: 'Right Button' },
    createColor: { type: 'color', default: PALETTE.blue },
    createScene: { type: 'asset', ext: SCENE_EXT, default: '', tooltip: 'Scene to open when this button is pressed (empty = only send the menu-button event)' },
    ...TouchPanel.panelProps,
  };

  layout() {
    const W = this.canvas.width, H = this.canvas.height;
    const pad = Math.round(W * 0.06), gap = Math.round(W * 0.05), bw = Math.round((W - pad * 2 - gap) / 2), bh = H - pad * 2;
    this.elements = [
      { id: 'play', label: this.playLabel, color: this.playColor, rect: [pad, pad, bw, bh] },
      { id: 'create', label: this.createLabel, color: this.createColor, rect: [pad + bw + gap, pad, bw, bh] },
    ];
  }

  drawContent() {
    // both labels the same size: the biggest that fits the longer one
    const scale = Math.min(...this.elements.map((e) => PixelFont.fit(e.label, e.rect[2] - 20, e.rect[3] * 0.3)));
    for (const e of this.elements) this.drawButton(e, { selected: this.loading === e.id, scale });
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
