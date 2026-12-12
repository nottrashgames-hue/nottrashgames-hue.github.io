// Customize Screen: change your colour and name from inside the game.
//
//   COLOR tab: R, G and B sliders (slide them with your hand, or click and drag on desktop)
//              and some ready-made colours
//   NAME tab:  an in-game keyboard; press SAVE to keep the name
//
// Changes go to engine.profile: saved on this device straight away, online (Supabase) a
// moment later, and sent to the other players in your lobby. The avatar's tinted material
// (GorillaAvatar > Tint Material, "Body" by default) shows the colour.
import { TouchPanel, roundRect } from './TouchPanel.js';

const GREEN = '#2fc24f', BLUE = '#2f86ff', GREY = '#33465a', RED = '#c2412f';
const PRESETS = ['#ffffff', '#1d1d1f', '#e53935', '#ff8f1f', '#ffd600', '#3ccf4e', '#2f86ff', '#8e44ff', '#ff5fb8', '#7a4a2a'];
const ROWS = ['1234567890', 'QWERTYUIOP', 'ASDFGHJKL', 'ZXCVBNM'];

const toHex = (rgb) => '#' + rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
const fromHex = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

export class CustomizeScreen extends TouchPanel {
  static category = 'UI';
  static allowMultiple = false;
  static props = {
    width: { type: 'number', default: 1.1, min: 0.3, max: 10, step: 0.01, tooltip: 'Panel width in metres' },
    height: { type: 'number', default: 0.8, min: 0.2, max: 10, step: 0.01, tooltip: 'Panel height in metres' },
    ...TouchPanel.panelProps,
  };

  onAttach() {
    this.tab = 'color';
    this.shift = true;
    this.draft = null;
    this.rgb = [255, 255, 255];
    super.onAttach();
  }

  get profile() { return this.engine?.profile || null; }

  start() {
    const p = this.profile;
    this.rgb = fromHex(p.color);
    this.draft = p.name;
    this._off = p.on('change', () => {
      if (!this._dragging?.some(Boolean)) this.rgb = fromHex(p.color);
      this.draw();
    });
    this._status = '';
    super.start();
  }

  onDetach() { this._off?.(); super.onDetach(); }

  update(dt) {
    super.update(dt);
    const s = this.statusText();
    const blink = this.tab === 'name' ? Math.floor(performance.now() / 500) % 2 : 0;   // the typing caret
    if (s !== this._status || blink !== this._blink) { this._status = s; this._blink = blink; this.draw(); }
  }

  statusText() {
    const p = this.profile;
    if (!p) return '';
    if (p.status === 'saving') return 'Saving…';
    if (p.status === 'saved') return 'Saved ✓';
    if (p.status === 'error') return 'Saved on this device only';
    return this.engine.cloud.enabled ? '' : 'Saved on this device';
  }

  // ------------------------------------------------------------------ layout
  layout() {
    const W = this.canvas.width, H = this.canvas.height;
    const pad = W * 0.03, tabH = H * 0.13;
    const els = [];
    const tabW = W * 0.22;
    els.push({ id: 'tab:color', label: 'COLOR', color: BLUE, rect: [pad, pad, tabW, tabH] });
    els.push({ id: 'tab:name', label: 'NAME', color: BLUE, rect: [pad + tabW + pad * 0.5, pad, tabW, tabH] });
    const top = pad * 2 + tabH, bottom = H - pad;
    if (this.tab === 'color') {
      const swW = W * 0.3;
      els.push({ id: 'swatch', button: false, rect: [pad, top, swW, bottom - top - H * 0.17 - pad * 0.6] });
      const sx = pad * 2 + swW, sw = W - sx - pad;
      const sh = (bottom - top - H * 0.17 - pad * 1.6) / 3;
      ['r', 'g', 'b'].forEach((c, i) => els.push({ id: 'slider:' + c, channel: i, drag: true, rect: [sx, top + i * (sh + pad * 0.5), sw, sh] }));
      const n = PRESETS.length, gap = pad * 0.4, pw = (W - pad * 2 - gap * (n - 1)) / n, ph = H * 0.17;
      PRESETS.forEach((c, i) => els.push({ id: 'preset:' + c, color: c, rect: [pad + i * (pw + gap), bottom - ph, pw, ph] }));
    } else {
      const boxH = H * 0.13;
      els.push({ id: 'namebox', button: false, rect: [pad, top, W - pad * 2, boxH] });
      const kTop = top + boxH + pad * 0.6, gap = pad * 0.3;
      const rows = ROWS.length + 1;
      const kh = (bottom - kTop - gap * (rows - 1)) / rows;
      const kw = (W - pad * 2 - gap * 9) / 10;
      ROWS.forEach((row, r) => {
        const off = (10 - row.length) * (kw + gap) / 2 - (r === 3 ? (kw + gap) * 0.75 : 0);
        [...row].forEach((ch, c) => {
          const label = /[A-Z]/.test(ch) && !this.shift ? ch.toLowerCase() : ch;
          els.push({ id: 'key:' + label, key: label, label, color: GREY, rect: [pad + off + c * (kw + gap), kTop + r * (kh + gap), kw, kh] });
        });
        if (r === 3) {
          const x = pad + off + row.length * (kw + gap);
          els.push({ id: 'del', label: '⌫', color: RED, rect: [x, kTop + r * (kh + gap), kw * 1.5 + gap, kh] });
        }
      });
      const y = kTop + 4 * (kh + gap);
      els.push({ id: 'shift', label: this.shift ? 'ABC' : 'abc', color: GREY, rect: [pad, y, kw * 2 + gap, kh], selected: this.shift });
      els.push({ id: 'key: ', key: ' ', label: 'SPACE', color: GREY, rect: [pad + (kw + gap) * 2, y, kw * 5 + gap * 4, kh] });
      const valid = this.draft && this.draft.trim().length > 0;
      els.push({ id: 'save', label: 'SAVE', color: GREEN, rect: [pad + (kw + gap) * 7, y, kw * 3 + gap * 2, kh], disabled: !valid || this.draft.trim() === this.profile?.name });
    }
    this.elements = els;
  }

  // ------------------------------------------------------------------ drawing
  drawContent(ctx, W, H) {
    const { font } = TouchPanel;
    // status, top right
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    ctx.font = font(700, H * 0.05);
    ctx.fillText(this._status || this.statusText(), W - W * 0.03, W * 0.03 + H * 0.065);

    for (const e of this.elements) {
      const [x, y, w, h] = e.rect;
      if (e.id.startsWith('tab:')) {
        this.drawButton(e, { selected: this.tab === e.id.slice(4), color: this.tab === e.id.slice(4) ? BLUE : GREY, size: h * 0.45 });
      } else if (e.id === 'swatch') {
        ctx.fillStyle = toHex(this.rgb);
        roundRect(ctx, x, y, w, h, w * 0.08); ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.6)'; ctx.lineWidth = 4; ctx.stroke();
        const lum = (this.rgb[0] * 0.3 + this.rgb[1] * 0.59 + this.rgb[2] * 0.11) / 255;
        ctx.fillStyle = lum > 0.6 ? '#000000' : '#ffffff';
        ctx.textAlign = 'center'; ctx.font = font(800, w * 0.14);
        ctx.fillText(toHex(this.rgb).toUpperCase(), x + w / 2, y + h - w * 0.13);
      } else if (e.drag) {
        this.drawSlider(e);
      } else if (e.id.startsWith('preset:')) {
        const hot = this.hover === e.id || toHex(this.rgb) === e.color;
        ctx.fillStyle = e.color;
        roundRect(ctx, x, y, w, h, w * 0.2); ctx.fill();
        ctx.strokeStyle = hot ? '#ffffff' : 'rgba(255,255,255,0.35)'; ctx.lineWidth = hot ? 7 : 3; ctx.stroke();
      } else if (e.id === 'namebox') {
        ctx.fillStyle = 'rgba(0,0,0,0.45)';
        roundRect(ctx, x, y, w, h, h * 0.25); ctx.fill();
        ctx.strokeStyle = 'rgba(63,184,255,0.6)'; ctx.lineWidth = 3; ctx.stroke();
        ctx.textAlign = 'center'; ctx.fillStyle = '#ffffff'; ctx.font = font(800, h * 0.55);
        const caret = Math.floor(performance.now() / 500) % 2 ? '|' : ' ';
        ctx.fillText((this.draft || '') + caret, x + w / 2, y + h / 2 + h * 0.03);
      } else {
        this.drawButton(e, { disabled: e.disabled, selected: e.selected, size: e.id === 'save' || e.id === 'key: ' || e.id === 'shift' ? h * 0.4 : undefined });
      }
    }
  }

  drawSlider(e) {
    const { ctx } = this;
    const { font } = TouchPanel;
    const [x, y, w, h] = e.rect;
    const ch = e.channel, labelW = h * 0.9, valueW = h * 1.6;
    const tx = x + labelW, tw = w - labelW - valueW, th = h * 0.42, ty = y + (h - th) / 2;
    const names = ['R', 'G', 'B'], tints = ['#ff5a5a', '#4cff6a', '#5aa0ff'];
    ctx.textAlign = 'center'; ctx.fillStyle = tints[ch]; ctx.font = font(900, h * 0.55);
    ctx.fillText(names[ch], x + labelW / 2, y + h / 2);
    // track: this channel from 0 to 255 with the others as they are
    const lo = [...this.rgb], hi = [...this.rgb]; lo[ch] = 0; hi[ch] = 255;
    const g = ctx.createLinearGradient(tx, 0, tx + tw, 0);
    g.addColorStop(0, toHex(lo)); g.addColorStop(1, toHex(hi));
    ctx.fillStyle = g;
    roundRect(ctx, tx, ty, tw, th, th / 2); ctx.fill();
    const hot = this.hover === e.id || this._dragging?.includes(e.id);
    ctx.strokeStyle = hot ? '#ffffff' : 'rgba(255,255,255,0.45)'; ctx.lineWidth = hot ? 5 : 3; ctx.stroke();
    // knob
    const kx = tx + (this.rgb[ch] / 255) * tw;
    ctx.beginPath(); ctx.arc(kx, y + h / 2, h * 0.36, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff'; ctx.fill();
    ctx.lineWidth = 4; ctx.strokeStyle = '#0b1520'; ctx.stroke();
    ctx.textAlign = 'right'; ctx.fillStyle = '#ffffff'; ctx.font = font(800, h * 0.45);
    ctx.fillText(String(Math.round(this.rgb[ch])), x + w, y + h / 2);
    e.track = [tx, tw];
  }

  // ------------------------------------------------------------------ input
  onDrag(e, x) {
    if (!e.track) return;
    const [tx, tw] = e.track;
    const v = Math.max(0, Math.min(255, ((x - tx) / tw) * 255));
    this.rgb[e.channel] = Math.round(v);
    this.profile.set({ color: toHex(this.rgb) });
  }

  onPress(e) {
    const p = this.profile;
    if (e.id.startsWith('tab:')) {
      this.tab = e.id.slice(4);
      if (this.tab === 'name') this.draft = p.name;
    } else if (e.id.startsWith('preset:')) {
      this.rgb = fromHex(e.color);
      p.set({ color: e.color });
    } else if (e.key !== undefined) {
      if ((this.draft || '').length < 16 && !(e.key === ' ' && (!this.draft || this.draft.endsWith(' ')))) this.draft = (this.draft || '') + e.key;
    } else if (e.id === 'del') {
      this.draft = (this.draft || '').slice(0, -1);
    } else if (e.id === 'shift') {
      this.shift = !this.shift;
    } else if (e.id === 'save') {
      p.set({ name: this.draft });
      this.draft = p.name;
    }
    this.layout();
  }
}
