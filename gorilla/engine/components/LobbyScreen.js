// Lobby Screen: join multiplayer lobbies from inside the game.
//
//   left:  type a number code on the keypad and press JOIN (a new code makes a private lobby
//          your friends can join with the same code)
//   right: public lobbies you can tap to join, and QUICK JOIN
//
// With "Auto Join Public" on, you are put into a public lobby as soon as the scene starts.
// Server URL: empty = Supabase Realtime when the project has assets/cloud.json (players
// anywhere, also on Quest), otherwise this app's own server. 'local' = always this app's own
// server (only windows on this computer). Or the wss:// address of your multiplayer-server/.
import { TouchPanel, PALETTE, tone } from './TouchPanel.js';

const { green: GREEN, blue: BLUE, slate: GREY, red: RED } = PALETTE;

export class LobbyScreen extends TouchPanel {
  static category = 'UI';
  static allowMultiple = false;
  static props = {
    width: { type: 'number', default: 1.5, min: 0.3, max: 10, step: 0.01, tooltip: 'Panel width in metres' },
    height: { type: 'number', default: 0.95, min: 0.2, max: 10, step: 0.01, tooltip: 'Panel height in metres' },
    serverUrl: { type: 'string', default: '', label: 'Server URL', tooltip: "Empty = Supabase (assets/cloud.json) if set up, else this computer only. 'local' = this computer only. Or your own wss:// matchmaking server" },
    autoJoinPublic: { type: 'bool', default: true, label: 'Auto Join Public', tooltip: 'Join a public lobby as soon as the scene starts' },
    ...TouchPanel.panelProps,
  };

  onAttach() {
    this.code = '';
    super.onAttach();
  }

  get net() { return this.engine?._network || null; }

  start() {
    super.start();
    const net = this.engine.network;
    this._off = ['status', 'lobby', 'lobbies', 'error', 'peer-join', 'peer-leave', 'voice-status'].map((ev) => net.on(ev, () => { this.layout(); this.draw(); }));
    // Redraw straight away when the device loses or regains its internet connection.
    const redraw = () => { this.layout(); this.draw(); };
    window.addEventListener('online', redraw);
    window.addEventListener('offline', redraw);
    this._off.push(() => { window.removeEventListener('online', redraw); window.removeEventListener('offline', redraw); });
    net.connect(this.serverUrl);
    if (this.autoJoinPublic && !net.lobby && !net._wantLobby) net.joinPublic();
    this._listTimer = 0;
    net.requestList();
  }

  onDetach() {
    for (const off of this._off || []) off();
    super.onDetach();
  }

  update(dt) {
    super.update(dt);
    const blink = !this.code && Math.floor(performance.now() / 500) % 2;   // the code box's caret
    if (blink !== this._blink) { this._blink = blink; this.draw(); }
    const net = this.net;
    if (!net) return;
    // keep the public lobby list fresh, and retry if the server can't be reached
    this._listTimer += dt;
    if (this._listTimer > 3) {
      this._listTimer = 0;
      if (net.connected) net.requestList();
      else if (net.status === 'offline') net.connect(this.serverUrl);
    }
  }

  // ------------------------------------------------------------------ layout
  layout() {
    const W = this.canvas.width, H = this.canvas.height;
    const pad = W * 0.03, top = H * 0.15;
    const els = [];
    // left: code display + keypad (3 x 4)
    const leftW = W * 0.5 - pad * 1.5;
    const dispH = H * 0.13;
    els.push({ id: 'display', button: false, rect: [pad, top, leftW, dispH] });
    const kTop = top + dispH + pad * 0.6, gap = pad * 0.45;
    const kw = (leftW - gap * 2) / 3, kh = (H - pad - kTop - gap * 3) / 4;
    const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'DEL', '0', 'JOIN'];
    keys.forEach((k, i) => {
      const c = i % 3, r = Math.floor(i / 3);
      const color = k === 'JOIN' ? GREEN : k === 'DEL' ? RED : GREY;
      els.push({ id: 'key:' + k, label: k === 'DEL' ? '←' : k, color, rect: [pad + c * (kw + gap), kTop + r * (kh + gap), kw, kh],
        disabled: (k === 'JOIN' && !this.code) || (k === 'DEL' && !this.code) });
    });
    // right: public lobbies + quick join
    const rx = W * 0.5 + pad * 0.5, rw = W - rx - pad;
    els.push({ id: 'listTitle', button: false, rect: [rx, top, rw, dispH] });
    const qh = H * 0.17;
    const listTop = top + dispH + pad * 0.6, listBottom = H - pad - qh - pad * 0.6;
    const rows = 4, rowGap = pad * 0.45, rh = (listBottom - listTop - rowGap * (rows - 1)) / rows;
    const list = this.net?.lobbies || [];
    for (let i = 0; i < rows; i++) {
      const l = list[i];
      const here = l && this.net?.lobby?.code === l.code;
      els.push({ id: l ? 'lobby:' + l.code : 'empty:' + i, lobby: l, here, label: l ? `${l.code}  ${l.count}/${l.max}` : '',
        color: BLUE, rect: [rx, listTop + i * (rh + rowGap), rw, rh], button: !!l, disabled: !l || here });
    }
    // quick join + microphone (voice chat) toggle
    const micW = rw * 0.36, qw = rw - micW - rowGap;
    els.push({ id: 'quick', label: 'QUICK JOIN', color: GREEN, rect: [rx, H - pad - qh, qw, qh] });
    const v = this.net?.voice || 'off';
    const mic = { on: ['MIC ON', BLUE], muted: ['MUTED', RED], asking: ['MIC...', GREY], blocked: ['NO MIC', GREY], off: ['MIC OFF', GREY] }[v] || ['MIC', GREY];
    els.push({ id: 'mic', label: mic[0], color: mic[1], rect: [rx + qw + rowGap, H - pad - qh, micW, qh], disabled: v === 'asking' });
    this.elements = els;
  }

  // ------------------------------------------------------------------ drawing
  drawContent(ctx, W, H) {
    const net = this.net;
    // status line
    let status;
    if (navigator.onLine === false && !net?.connected) status = 'No Wi-Fi: connect to the internet to play';
    else if (!net || net.status === 'offline') status = net?.lastError || 'Not connected';
    else if (net.status === 'connecting') status = 'Connecting...';
    else if (!net.lobby) status = net._wantLobby ? 'Joining...' : 'Online: pick a lobby';
    else status = `${net.lobby.public ? 'PUBLIC' : 'PRIVATE'} LOBBY ${net.lobby.code}  ${net.lobby.count}/${net.lobby.max} PLAYERS`;
    const top = this.elements[0]?.rect[1] ?? H * 0.15;
    this.text(status, W / 2, Math.round(top / 2) + 2, { align: 'center', color: net?.lobby ? PALETTE.white : this.accent, maxWidth: W - 20, size: top * 0.45 });

    for (const e of this.elements) {
      const [x, y, w, h] = e.rect.map(Math.round);
      if (e.id === 'display') {
        this.box(x, y, w, h, { fill: tone(this.background, -0.45), inset: true });
        const blink = !this.code && Math.floor(performance.now() / 500) % 2;
        this.text(this.code || 'ENTER CODE', x + w / 2, y + h / 2 + 1, { align: 'center', color: this.code ? PALETTE.white : PALETTE.grey, maxWidth: w - 10, size: h * 0.55, shadow: null });
        if (blink) { ctx.fillStyle = this.accent; ctx.fillRect(x + w - 10, y + 5, 3, h - 10); }
      } else if (e.id === 'listTitle') {
        this.text('PUBLIC LOBBIES', x + w / 2, y + h / 2, { align: 'center', color: PALETTE.light, maxWidth: w, size: h * 0.5 });
      } else if (e.id.startsWith('empty:')) {
        // dotted outline: an empty slot
        ctx.fillStyle = tone(this.background, 0.18);
        for (let px = x + 2; px < x + w - 2; px += 3) { ctx.fillRect(px, y, 1, 1); ctx.fillRect(px, y + h - 1, 1, 1); }
        for (let py = y + 2; py < y + h - 2; py += 3) { ctx.fillRect(x, py, 1, 1); ctx.fillRect(x + w - 1, py, 1, 1); }
        if (e.id === 'empty:0' && net?.connected) this.text('No other lobbies yet', x + w / 2, y + h / 2, { align: 'center', color: PALETTE.grey, maxWidth: w - 8, shadow: null });
      } else if (e.lobby) {
        this.drawButton(e, { label: e.here ? `${e.label} YOU` : e.label, disabled: false, selected: e.here });
      } else {
        this.drawButton(e, { disabled: e.disabled });
      }
    }
  }

  // ------------------------------------------------------------------ buttons
  onPress(e) {
    const net = this.engine.network;
    if (e.id.startsWith('key:')) {
      const k = e.id.slice(4);
      if (k === 'DEL') this.code = this.code.slice(0, -1);
      else if (k === 'JOIN') { if (this.code) net.joinCode(this.code); }
      else if (this.code.length < 6) this.code += k;
    } else if (e.id === 'quick') {
      net.joinPublic();
    } else if (e.id === 'mic') {
      if (net.voice === 'on') net.setMuted(true);
      else if (net.voice === 'muted' || net.voice === 'off') net.setMuted(false);
      else if (net.voice === 'blocked') { net.voice = 'off'; net.startVoice(); }
    } else if (e.lobby) {
      net.joinCode(e.lobby.code);
    }
    if (net.status === 'offline') net.connect(this.serverUrl);
    this.layout();
  }
}
