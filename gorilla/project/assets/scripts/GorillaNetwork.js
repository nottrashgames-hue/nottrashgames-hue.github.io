// Shows the other players in your multiplayer lobby, and sends them where you are.
//
// Put this on any object in a scene that has a GorillaPlayer (the lobby scene has it on
// "Network"). Joining lobbies is done by the Lobby Screen (or this.engine.network in a script).
// Other players use the same model and arm settings as your own Avatar, in their own colour,
// with their name above their head. Names and colours come from engine.profile (the
// Customize Screen) and are sent again whenever they change, and so is what you wear (Cosmetics.js).
//
// Voice chat: your microphone is switched on when this starts (the Lobby Screen has a mute
// button), and each player's voice plays from their avatar's head, quieter with distance.
//
// Moderation (engine.mod, from Speedrun): players the database says are banned are hidden, and
// muted ones (server mute, or muted by you in the menu's Players tab) aren't heard. An admin's
// game sends 'mod-ping' after a command so everyone checks the database at once.
//
// Each position update is 52 bytes: head position, look direction, both hand positions, avatar
// size and arm length (VR players' avatars are sized to fit them).
import * as THREE from 'three';
import { Component } from '/gorilla/engine/Component.js';
import { PixelFont } from '/gorilla/engine/ui/PixelFont.js';

const FLOATS = 13;
const MIN_FLOATS = 11;   // older builds sent no size
const NAME_RE = /[^A-Za-z0-9 _.\-]/g;
const cleanName = (n) => String(n ?? '').replace(NAME_RE, '').replace(/\s+/g, ' ').trim().slice(0, 16) || 'Player';
const profileKey = (v) => [v?.name || '', v?.color || '', v?.role || '', ...(Array.isArray(v?.items) ? v.items : [])].join('|');
const cleanColor = (c) => (/^#[0-9a-f]{6}$/i.test(String(c)) ? String(c).toLowerCase() : '#ffffff');

export default class GorillaNetwork extends Component {
  static category = 'Gorilla';
  static allowMultiple = false;
  static props = {
    sendRate: { type: 'number', default: 15, min: 1, max: 60, step: 1, tooltip: 'Updates sent per second (lower = less data)' },
    smoothing: { type: 'number', default: 0.1, min: 0, max: 0.5, step: 0.01, tooltip: 'Seconds other players are shown behind real time, so their movement looks smooth' },
    showNames: { type: 'bool', default: true, tooltip: 'Show other players\' names above their heads' },
    nameHeight: { type: 'number', default: 0.45, min: 0, max: 3, step: 0.01, tooltip: 'How far above the head the name floats (m)' },
    voiceChat: { type: 'bool', default: true, header: 'Voice Chat', tooltip: 'Turn on the microphone and hear other players' },
    voiceVolume: { type: 'number', default: 1, min: 0, max: 4, step: 0.05 },
    voiceRange: { type: 'number', default: 2, min: 0.2, max: 20, step: 0.1, tooltip: 'Distance (m) at which voices start getting quieter' },
  };

  start() {
    const all = [...this.scene.entities()].flatMap((e) => e.components);
    this.player = all.find((c) => c.typeName === 'GorillaPlayer') || null;
    this.localAvatar = all.find((c) => c.typeName === 'GorillaAvatar' && !c.remoteSource) || null;
    if (!this.player) console.warn('GorillaNetwork: no GorillaPlayer in this scene, so nothing is sent.');
    this.net = this.engine.network;
    this.remotes = new Map();
    this.sendTimer = 0;
    this.buffer = new Float32Array(FLOATS);
    this.profiles = new Map();      // peer id -> { name, color } (may arrive before their avatar)
    const profile = this.engine.profile;
    this._profileTimer = 0;
    this._profileDirty = false;
    this.offs = [
      this.net.on('peer-join', (id) => { this.spawn(id); this.sendProfile(id); }),
      this.net.on('message', (id, m) => this.onMessage(id, m)),
      profile.on('change', () => { this._profileDirty = true; }),
      this.net.on('peer-leave', (id) => this.despawn(id)),
      this.net.on('state', (id, data) => this.receive(id, data)),
      this.net.on('lobby', (l) => { if (!l) for (const id of [...this.remotes.keys()]) this.despawn(id); }),
      this.net.on('voice', (id, stream) => { const r = this.remotes.get(id); if (r) this.attachVoice(r, stream); }),
    ];
    for (const p of this.net.readyPeers) { this.spawn(p.id); this.sendProfile(p.id); }
    if (this.voiceChat) this.startVoice();
  }

  onDetach() {
    for (const off of this.offs || []) off();
    for (const id of [...(this.remotes?.keys() || [])]) this.despawn(id);
    this._unlock?.();
    this.listener?.removeFromParent();
  }

  // ------------------------------------------------------------------ voice chat
  startVoice() {
    this.net.startVoice();
    // Sound needs a tap/click/trigger before the browser lets it play; try on every input.
    const resume = () => { const ctx = this.listener?.context; if (ctx && ctx.state !== 'running') ctx.resume().catch(() => {}); };
    const evs = ['pointerdown', 'keydown', 'touchstart'];
    for (const e of evs) window.addEventListener(e, resume, true);
    const session = this.engine.renderer.xr.getSession?.();
    session?.addEventListener('selectstart', resume);
    this._unlock = () => { for (const e of evs) window.removeEventListener(e, resume, true); session?.removeEventListener('selectstart', resume); };
  }

  // The ears: one listener on whichever camera is drawing (the VR headset uses the same camera).
  ears() {
    const cam = this.engine.getMainCamera();
    if (!cam) return null;
    if (!this.listener) this.listener = new THREE.AudioListener();
    if (this.listener.parent !== cam) cam.add(this.listener);
    return this.listener;
  }

  attachVoice(r, stream) {
    const listener = this.ears();
    if (!listener || r.voiceStream === stream) return;
    this.detachVoice(r);
    r.voiceStream = stream;
    // Chrome only feeds a WebRTC stream into Web Audio while a (muted) media element plays it.
    const el = new Audio();
    el.muted = true; el.srcObject = stream; el.play().catch(() => {});
    const sound = new THREE.PositionalAudio(listener);
    sound.setMediaStreamSource(stream);
    sound.setDistanceModel('inverse');
    sound.setRefDistance(this.voiceRange);
    sound.setRolloffFactor(1);
    sound.setVolume(this.voiceVolume);
    this.scene.three.add(sound);
    r.voice = { el, sound };
  }

  detachVoice(r) {
    if (!r.voice) return;
    try { r.voice.sound.disconnect(); } catch { /* not connected */ }
    r.voice.sound.removeFromParent();
    r.voice.el.srcObject = null;
    r.voice = null;
    r.voiceStream = null;
  }

  // ------------------------------------------------------------------ names and colours
  sendProfile(to = null) {
    const p = this.engine.profile;
    this.net.sendMessage({ t: 'profile', name: p.name, color: p.color, outfit: this.engine.wardrobe?.outfit }, to);
  }

  onMessage(id, m) {
    if (m?.t === 'mod-ping') { this.engine.mod?.ping(); return; }
    if (m?.t !== 'profile') return;
    const prof = { name: cleanName(m.name), color: cleanColor(m.color), outfit: m.outfit };
    this.profiles.set(id, prof);
    const r = this.remotes.get(id);
    if (r) this.applyProfile(r, prof);
  }

  // the name and colour the game's database knows for them win over what their game says
  applyProfile(r, prof) {
    const v = this.engine.mod?.peers.get(String(r.id));
    const name = v?.name || prof.name, color = v?.color || prof.color;
    r.profileKey = profileKey(v);
    r.avatar.setTint(color);
    // the crown and the badge need the role the database knows, and the rest what it says they own
    r.avatar.outfit = prof.outfit; r.avatar.role = v?.role || null; r.avatar.items = Array.isArray(v?.items) ? v.items : null;
    r.entity.name = `${name} (${r.id})`;
    if (r.tag) this.drawTag(r.tag, name);
  }

  makeTag() {
    const canvas = document.createElement('canvas');
    canvas.width = 816; canvas.height = 104;           // about 1 m x 13 cm, drawn sharp
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, toneMapped: false, fog: false }));
    sprite.scale.set(canvas.width * 0.00125, canvas.height * 0.00125, 1);
    sprite.renderOrder = 5;
    sprite.userData.canvas = canvas;
    return sprite;
  }

  // a dark rounded pill with the name in it
  drawTag(sprite, name) {
    const canvas = sprite.userData.canvas, ctx = canvas.getContext('2d');
    const W = canvas.width, H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    const scale = 5.4, padX = 30;
    const text = PixelFont.clip(name || 'Player', W - padX * 2 - 8, scale, 600);
    const w = Math.min(W - 4, PixelFont.measure(text, scale, 600) + padX * 2), h = H - 28;
    const x = (W - w) / 2, y = (H - h) / 2, r = h / 2;
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
    ctx.fillStyle = 'rgba(12,14,18,0.72)'; ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(255,255,255,0.1)'; ctx.stroke();
    PixelFont.draw(ctx, text, W / 2, H / 2, { scale, align: 'center', color: '#eef0f3', weight: 600 });
    sprite.material.map.needsUpdate = true;
  }

  get playerCount() { return this.remotes ? this.remotes.size + 1 : 1; }

  // ------------------------------------------------------------------ other players
  spawn(id) {
    if (this.remotes.has(id)) return;
    const name = this.net.peers.get(id)?.name || 'Player';
    const entity = this.scene.createEntity(`${name} (${id})`);
    entity.object.visible = false;   // until their first update arrives
    const local = this.localAvatar;
    const mr = local?.getComponent('ModelRenderer');
    entity.addComponent('ModelRenderer', { model: mr?.model || '', materials: mr?.materials || {}, castShadow: true, receiveShadow: true });
    const props = {};
    if (local) for (const k of Object.keys(local.constructor.props)) if (k !== 'player') props[k] = local[k];
    const avatar = entity.addComponent('GorillaAvatar', props);
    const src = {
      head: new THREE.Vector3(), yaw: 0, pitch: 0, scale: 0, armFit: 0, lastHand: [new THREE.Vector3(), new THREE.Vector3()],
      firstPerson: false, uiFirstPerson: false, vr: false,
      headPosition() { return this.head.clone(); },
    };
    avatar.remoteSource = src;
    const tag = this.showNames ? this.makeTag() : null;
    if (tag) { tag.visible = false; this.scene.three.add(tag); }
    const r = { id, entity, avatar, src, tag, snaps: [] };
    this.remotes.set(id, r);
    const voice = this.net.peers.get(id)?.voiceStream;
    if (voice) this.attachVoice(r, voice);
    this.applyProfile(r, this.profiles.get(id) || { name: cleanName(name), color: '#ffffff' });
  }

  despawn(id) {
    const r = this.remotes.get(id);
    if (!r) return;
    this.remotes.delete(id);
    this.profiles.delete(id);
    this.detachVoice(r);
    if (r.tag) { r.tag.removeFromParent(); r.tag.material.map.dispose(); r.tag.material.dispose(); }
    if (r.entity.scene) this.scene.destroy(r.entity);
  }

  receive(id, data) {
    if (!(data instanceof ArrayBuffer) || data.byteLength < MIN_FLOATS * 4) return;
    // ignore stragglers from someone who already left (they would come back as a ghost)
    if (!this.net.peers.get(id)?.ready) return;
    if (!this.remotes.has(id)) this.spawn(id);
    const f = new Float32Array(FLOATS);
    f.set(new Float32Array(data, 0, Math.min(FLOATS, data.byteLength >> 2)));
    if (f.some((v) => !Number.isFinite(v))) return;
    const r = this.remotes.get(id);
    r.snaps.push({ t: performance.now(), f });
    if (r.snaps.length > 20) r.snaps.shift();
    this.engine.mod?.watch(String(id), f[0], f[1], f[2]);
  }

  // ------------------------------------------------------------------ every frame
  update(dt) {
    // our name/colour changed: tell everyone (at most 5 times a second, e.g. while sliding a colour)
    if (this.engine.wardrobe && !this._wardrobe) { this._wardrobe = true; this.offs.push(this.engine.wardrobe.on('change', () => { this._profileDirty = true; })); this._profileDirty = true; }
    this._profileTimer -= dt;
    if (this._profileDirty && this._profileTimer <= 0) { this._profileDirty = false; this._profileTimer = 0.2; this.sendProfile(); }
    // send ours
    const p = this.player;
    if (p && p.lastHand && this.net.readyPeers.length) {
      this.sendTimer += dt;
      if (this.sendTimer >= 1 / this.sendRate) {
        this.sendTimer %= 1 / this.sendRate;
        const b = this.buffer, h = p.headPosition();
        b[0] = h.x; b[1] = h.y; b[2] = h.z; b[3] = p.yaw; b[4] = p.pitch;
        b[5] = p.lastHand[0].x; b[6] = p.lastHand[0].y; b[7] = p.lastHand[0].z;
        b[8] = p.lastHand[1].x; b[9] = p.lastHand[1].y; b[10] = p.lastHand[1].z;
        b[11] = this.localAvatar?.currentScale || 0;
        b[12] = this.localAvatar?.armFit || 0;
        this.net.sendState(b.buffer.slice(0));
      }
    }
    // show theirs, a little in the past, blending between the two updates around that moment
    const renderTime = performance.now() - this.smoothing * 1000;
    for (const r of this.remotes.values()) {
      const s = r.snaps;
      if (!s.length) continue;
      while (s.length > 2 && s[1].t <= renderTime) s.shift();
      let a = s[0], b = s[1] || s[0];
      const k = b.t > a.t ? THREE.MathUtils.clamp((renderTime - a.t) / (b.t - a.t), 0, 1) : 1;
      const lerp = (i) => a.f[i] + (b.f[i] - a.f[i]) * k;
      const angle = (i) => a.f[i] + Math.atan2(Math.sin(b.f[i] - a.f[i]), Math.cos(b.f[i] - a.f[i])) * k;
      r.src.head.set(lerp(0), lerp(1), lerp(2));
      r.src.yaw = angle(3);
      r.src.pitch = lerp(4);
      r.src.lastHand[0].set(lerp(5), lerp(6), lerp(7));
      r.src.lastHand[1].set(lerp(8), lerp(9), lerp(10));
      const size = b.f[11];
      r.src.scale = size > 0.05 && size < 5 ? size : 0;
      const fit = b.f[12];
      r.src.armFit = fit > 0.2 && fit < 3 ? fit : 0;
      const mod = this.engine.mod, peer = String(r.id);
      const v = mod?.peers.get(peer);
      if (v && r.profileKey !== profileKey(v)) this.applyProfile(r, this.profiles.get(r.id) || v);
      const hidden = !!mod?.hidden(peer), quiet = hidden || !!mod?.silenced(peer);
      r.entity.object.visible = !hidden;
      if (r.tag) { r.tag.visible = !hidden; r.tag.position.copy(r.src.head).y += this.nameHeight; }
      if (r.voice) {
        r.voice.sound.position.copy(r.src.head);
        const vol = quiet ? 0 : this.voiceVolume;
        if (r.voice.vol !== vol) { r.voice.vol = vol; r.voice.sound.setVolume(vol); }
      }
    }
  }
}
