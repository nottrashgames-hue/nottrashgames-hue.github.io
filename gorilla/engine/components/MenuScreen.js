// Menu Screen: an in-world menu panel (put it on a screen in your spawn).
//
// Two big buttons: PLAY (green, left) and CREATE (blue, right). Each one can open a scene
// (Play Scene / Create Scene in the Inspector). Scripts can also react to them:
//   window.addEventListener('menu-button', (e) => e.detail.button)   // 'play' or 'create'
// With a Link Address there is also a small row under them that opens a web page (your Discord, say).
//
// Pressing works like every touch panel: push with your hand in VR; on desktop look at a
// button and click (left click = left hand, right click = right hand).
import { TouchPanel, PALETTE, tone, drawIcon } from './TouchPanel.js';
import { PixelFont } from '../ui/PixelFont.js';

const SCENE_EXT = ['.scene.json'];
const DISCORD = new Path2D('M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189Z');   // in a 24 x 24 box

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
    linkUrl: { type: 'string', default: '', header: 'Link Row', tooltip: 'A web page (https://...) opened by a small row under the two buttons. Empty = no row' },
    linkLabel: { type: 'string', default: 'Join our Discord' },
    linkColor: { type: 'color', default: '#5865f2' },
    ...TouchPanel.panelProps,
  };

  layout() {
    const W = this.canvas.width, H = this.canvas.height;
    const pad = W * 0.05, gap = W * 0.035, bw = (W - pad * 2 - gap) / 2, row = this.linkUrl ? 30 : 0, bh = H - pad * 2 - (row && row + gap);
    this.elements = [
      { id: 'play', label: this.playLabel, hint: this.playHint, icon: 'game', color: this.playColor, rect: [pad, pad, bw, bh] },
      { id: 'create', label: this.createLabel, hint: this.createHint, icon: 'hammer', color: this.createColor, rect: [pad + bw + gap, pad, bw, bh] },
    ];
    if (row) this.elements.push({ id: 'link', label: this.linkLabel, color: this.linkColor, rect: [pad, H - pad - row, W - pad * 2, row] });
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
      if (e.id === 'link') { this.drawLink(e); continue; }
      const pad = w * 0.1, r = Math.min(w, h) * 0.13;
      ctx.beginPath(); ctx.arc(x + pad + r, y + pad + r, r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,0.16)'; ctx.fill();
      drawIcon(ctx, e.icon, x + pad + r + 0, y + pad + r, r * 0.9, PALETTE.white);
      const size = Math.min(h * 0.12, w * 0.11);
      this.text(e.label, x + pad, y + h - pad - (e.hint ? size * 2.1 : size * 0.6), { size, weight: 700, maxWidth: w - pad * 2 });
      if (e.hint) this.text(e.hint, x + pad, y + h - pad - size * 0.45, { size: size * 0.48, weight: 500, color: 'rgba(255,255,255,0.75)', maxWidth: w - pad * 2 });
    }
  }

  // the link row: the logo (for a Discord link) and the label, side by side in the middle
  drawLink(e) {
    if (this.note?.exact) {
      const { ctx } = this, [x, y, w, h] = e.rect; ctx.save();
      ctx.font = `700 ${h * 0.6}px Arial, sans-serif`; ctx.fillStyle = PALETTE.white; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(this.note.text, x + w / 2, y + h / 2 + 1, w - 20); ctx.restore();
      return;
    }
    const { ctx } = this, [x, y, w, h] = e.rect, label = this.note?.text || e.label || '', logo = /\/\/(www\.)?discord\.(gg|com)\//.test(this.linkUrl) ? h * 0.62 : 0, gap = logo && 7;
    const s = PixelFont.fit(label || 'M', w - 24 - logo - gap, h * 0.4, 1.6), left = x + (w - logo - gap - PixelFont.measure(label, s)) / 2;
    if (logo) { ctx.save(); ctx.translate(left, y + (h - logo) / 2); ctx.scale(logo / 24, logo / 24); ctx.fillStyle = PALETTE.white; ctx.fill(DISCORD); ctx.restore(); }
    PixelFont.draw(ctx, label, left + logo + gap, y + h / 2, { scale: s, color: PALETTE.white });
  }

  // Opens the page in the browser and never touches the game: no leaving VR, no changing this page.
  // Browsers only open a page right after a real click. Pushing a button with your hand in VR isn't
  // one to the browser, but pulling a trigger is, so then the row asks for that first.
  pressLink() {
    if (!/^https:\/\//.test(this.linkUrl)) { console.warn('Menu: the Link Address must start with https://'); return; }
    this.waitForPress?.();
    if (navigator.userActivation?.isActive) { this.openLink(); return; }
    const session = this.engine.renderer?.xr?.getSession?.(), seconds = 10;
    const on = session ? [[session, 'select']] : [[window, 'pointerup'], [window, 'keyup']];
    const go = () => { stop(); this.openLink(); };
    const stop = () => { clearTimeout(timer); this.waitForPress = null; for (const [t, type] of on) t.removeEventListener(type, go); };
    const timer = setTimeout(stop, seconds * 1000);
    for (const [t, type] of on) t.addEventListener(type, go);
    this.waitForPress = stop;
    this.say(session ? 'Pull the trigger to open' : 'Click to open', seconds);
  }

  openLink() {
    const allowed = navigator.userActivation?.isActive, tab = window.open(this.linkUrl, '_blank');
    if (tab) { try { tab.opener = null; } catch { /* another app has it */ } }
    if (tab || allowed) this.say('Opened in your browser', 4);
    else this.say(this.linkUrl.replace(/^https:\/\/(www\.)?|\/$/g, ''), 20, true);   // refused after all: show the address, so it can still be typed in
  }

  // Shows something else on the link row for a while. Exact: in a plain font, as the game's own has only
  // capitals and an invite's big and small letters matter.
  say(text, seconds, exact = false) { this.note = { text, exact, until: performance.now() + seconds * 1000 }; this.draw(); }

  update() {
    super.update();
    if (this.note && performance.now() > this.note.until) { this.note = null; this.draw(); }
  }

  onDetach() { this.waitForPress?.(); super.onDetach?.(); }

  start() { super.start(); this.loading = false; }

  onPress(e) {
    if (this.loading) return;
    if (e.id === 'link') { this.pressLink(); return; }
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
