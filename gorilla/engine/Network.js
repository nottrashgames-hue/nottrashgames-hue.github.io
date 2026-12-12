// Peer-to-peer multiplayer (engine.network).
//
// Matchmaking puts players into lobbies of up to 10 and passes connection-setup messages.
// Everyone in a lobby then connects directly to everyone else with WebRTC data channels,
// so game traffic never goes through a server. Matchmaking runs on:
//   - Supabase Realtime, when the project has assets/cloud.json (works anywhere, also on Quest)
//   - this app's own server ('local'), which only connects windows on this computer
//   - your own multiplayer-server/ (a ws:// or wss:// address)
//
//   const net = this.engine.network;
//   net.connect(url)           // '' = Supabase if set up, else 'local'
//   net.joinPublic() / net.joinCode('1234') / net.leave() / net.requestList()
//   net.sendState(arrayBuffer) // fast, may drop: positions etc. (to every peer)
//   net.sendMessage(obj)       // reliable, in order: events (to every peer)
//   net.on('state', (peerId, buffer) => …)   also: 'message', 'peer-join', 'peer-leave',
//                                            'status', 'lobby', 'lobbies', 'error'
//
// Voice chat rides on the same peer connections (an audio channel is set up with each one):
//   net.startVoice()           // asks for the microphone, then everyone in the lobby hears you
//   net.setMuted(true/false)   net.voice → 'off' | 'asking' | 'on' | 'muted' | 'blocked'
//   net.on('voice', (peerId, mediaStream) => …)   a player's voice arrived (play it, e.g. 3D)
//   net.on('voice-status', (state) => …)
//
// The connection survives scene changes; Stop in the editor disconnects.

import { RealtimeLobbies } from './RealtimeLobbies.js';

const DEFAULT_ICE = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }];

export class Network {
  constructor(engine = null) {
    this.engine = engine;
    this.status = 'offline';         // offline | connecting | online
    this.id = null;
    this.lobby = null;               // { code, public, count, max }
    this.lobbies = [];               // public lobbies from the last list request
    this.peers = new Map();          // id -> { id, name, pc, fast, reliable, ready }
    this.name = 'Player';
    this.iceServers = DEFAULT_ICE;
    this.lastError = '';
    this._handlers = new Map();
    this._url = null;
    this._link = null;               // the matchmaking connection (WebSocket or RealtimeLobbies)
    this._wantLobby = null;          // what to (re)join once online
    this.mode = '';                  // 'supabase' | 'local' | 'server'
    this.voice = 'off';              // off | asking | on | muted | blocked
    this._mic = null;                // our microphone track (shared by every peer connection)
  }

  // ------------------------------------------------------------------ voice chat
  // Ask for the microphone once; every current and future peer then gets it.
  async startVoice() {
    if (this._mic || this.voice === 'asking' || this.voice === 'blocked') return this.voice;
    if (!navigator.mediaDevices?.getUserMedia) { this._setVoice('blocked'); return this.voice; }
    this._setVoice('asking');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      this._mic = stream.getAudioTracks()[0] || null;
      if (!this._mic) throw new Error('no microphone');
      this._mic.enabled = !this._muted;
      for (const p of this.peers.values()) p.audio?.sender.replaceTrack(this._mic).catch(() => {});
      this._setVoice(this._muted ? 'muted' : 'on');
    } catch (err) {
      console.warn('Voice chat: no microphone', err?.message || err);
      this._setVoice('blocked');
    }
    return this.voice;
  }

  setMuted(muted) {
    this._muted = !!muted;
    if (this._mic) { this._mic.enabled = !this._muted; this._setVoice(this._muted ? 'muted' : 'on'); }
    else if (!this._muted && this.voice !== 'blocked') this.startVoice();
  }

  _setVoice(v) { this.voice = v; this.emit('voice-status', v); }

  // Voices of other players (peer id -> MediaStream), for players already in the lobby.
  get voices() { return new Map([...this.peers.values()].filter((p) => p.voiceStream).map((p) => [p.id, p.voiceStream])); }

  on(event, fn) {
    if (!this._handlers.has(event)) this._handlers.set(event, new Set());
    this._handlers.get(event).add(fn);
    return () => this._handlers.get(event)?.delete(fn);
  }
  emit(event, ...args) {
    for (const fn of [...(this._handlers.get(event) || [])]) {
      try { fn(...args); } catch (err) { console.error(err); }
    }
  }

  get connected() { return this.status === 'online'; }
  get readyPeers() { return [...this.peers.values()].filter((p) => p.ready); }

  // ------------------------------------------------------------------ matchmaking connection
  static resolveUrl(url) {
    if (url && url !== 'local') return url.replace(/^http/, 'ws');
    return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/mp`;
  }

  async connect(url = '') {
    const key = url || 'auto';
    if (this._link && this._key === key && this.status !== 'offline') return;
    this.disconnect();
    this._key = key;
    this._setStatus('connecting');
    const token = (this._token = {});
    let cloud = null;
    if (!url && this.engine) { await this.engine.cloud.ready; if (this.engine.cloud.enabled) cloud = this.engine.cloud; }
    if (this._token !== token) return;            // connect() or disconnect() was called again meanwhile
    if (this.engine) this.name = this.engine.profile.name;

    const onClose = (link) => {
      if (this._link !== link) return;
      this._link = null;
      this._dropAllPeers();
      if (this.lobby) { this.lobby = null; this.emit('lobby', null); }
      this._fail(this.status === 'online' ? 'Lost connection to the server' : "Can't reach the multiplayer server");
    };
    if (cloud) {
      this.mode = 'supabase';
      const id = Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6);
      const link = new RealtimeLobbies({ supabaseUrl: cloud.url, supabaseKey: cloud.key, id, name: this.name },
        (m) => { if (this._link === link) this._onServer(m); }, () => onClose(link));
      this._link = link;
      return;
    }
    this.mode = url && url !== 'local' ? 'server' : 'local';
    const full = Network.resolveUrl(url);
    let ws;
    try { ws = new WebSocket(full); } catch { this._fail(`Bad server address: ${full}`); return; }
    const link = { ws, send: (o) => ws.send(JSON.stringify(o)), close: () => ws.close(), get isOpen() { return ws.readyState === 1; } };
    this._link = link;
    ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } if (this._link === link) this._onServer(m); };
    ws.onclose = () => onClose(link);
  }

  disconnect() {
    const link = this._link;
    this._link = null;
    this._token = null;
    this._wantLobby = null;
    this._dropAllPeers();
    if (link) try { link.close(); } catch { /* ignore */ }
    if (this.lobby) { this.lobby = null; this.emit('lobby', null); }
    if (this.status !== 'offline') this._setStatus('offline');
  }

  setName(name) { this.name = String(name || 'Player').slice(0, 16); this._send({ t: 'name', name: this.name }); }
  // map: join the public lobbies of that map only (every map has its own servers). Empty = the hub.
  joinPublic(map = '') { this._wantLobby = { mode: 'public', map: String(map || '') }; if (this.connected) this._send({ t: 'join', ...this._wantLobby }); }
  joinCode(code) {
    code = String(code).replace(/\D/g, '').slice(0, 6);
    if (!code) return;
    this._wantLobby = { code };
    if (this.connected) this._send({ t: 'join', code });
  }
  leave() { this._wantLobby = null; this._send({ t: 'leave' }); this._dropAllPeers(); if (this.lobby) { this.lobby = null; this.emit('lobby', null); } }
  requestList(map = '') { this._send({ t: 'list', map }); }
  // map id -> players in that map right now (Supabase lobbies only; {} otherwise). 'directory' fires when it may have changed.
  mapCounts() { return this._link?.mapCounts?.() || {}; }

  _send(obj) { if (this._link?.isOpen) this._link.send(obj); }
  _setStatus(s) { this.status = s; this.emit('status', s); }
  _fail(message) { this.lastError = message; this._setStatus('offline'); this.emit('error', message); }

  _onServer(m) {
    switch (m.t) {
      case 'welcome':
        this.id = m.id;
        this._setStatus('online');
        this._send({ t: 'name', name: this.name });
        if (this._wantLobby) this._send({ t: 'join', ...this._wantLobby });
        break;
      case 'joined':
        this._dropAllPeers();
        this.lobby = { code: m.code, public: m.public, map: m.map || '', count: m.peers.length + 1, max: m.max };
        this.emit('lobby', this.lobby);
        for (const p of m.peers) this._makePeer(p.id, p.name, this._calls(p.id));
        break;
      case 'lobby':
        if (this.lobby && this.lobby.code === m.code) { Object.assign(this.lobby, { count: m.count, max: m.max }); this.emit('lobby', this.lobby); }
        break;
      case 'peer-joined':
        this._makePeer(m.id, m.name, this._calls(m.id));
        break;
      case 'peer-left': this._dropPeer(m.id); break;
      case 'directory': this.emit('directory'); break;
      case 'lobbies': this.lobbies = m.list || []; this.emit('lobbies', this.lobbies); break;
      case 'signal': this._onSignal(m.from, m.data); break;
      case 'error': this.lastError = m.message; this.emit('error', m.message); break;
    }
  }

  // ------------------------------------------------------------------ peers (WebRTC)
  // Of two players, the one with the smaller id starts the connection.
  _calls(otherId) { return String(this.id) < String(otherId); }

  // Wait until the connection has found its network routes, so the whole setup goes in one message.
  _gathered(pc) {
    if (pc.iceGatheringState === 'complete') return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => { if (pc.iceGatheringState === 'complete') { pc.removeEventListener('icegatheringstatechange', done); resolve(); } };
      pc.addEventListener('icegatheringstatechange', done);
      setTimeout(resolve, 2500);
    });
  }

  _makePeer(id, name, initiator) {
    let p = this.peers.get(id);
    if (p) return p;
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    p = { id, name: name || 'Player', pc, fast: null, reliable: null, ready: false, pending: [] };
    this.peers.set(id, p);
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') this._dropPeer(id);
    };
    // voice: their audio arrives here (it may be silent until they allow their microphone)
    pc.ontrack = (e) => {
      if (e.track.kind !== 'audio') return;
      p.voiceStream = e.streams[0] || new MediaStream([e.track]);
      this.emit('voice', id, p.voiceStream);
    };
    const setup = (ch) => {
      ch.binaryType = 'arraybuffer';
      if (ch.label === 'fast') p.fast = ch; else p.reliable = ch;
      ch.onopen = () => this._checkReady(p);
      ch.onmessage = (e) => {
        if (ch.label === 'fast') this.emit('state', id, e.data);
        else { let m; try { m = JSON.parse(e.data); } catch { return; } this.emit('message', id, m); }
      };
      ch.onclose = () => this._dropPeer(id);
    };
    if (initiator) {
      setup(pc.createDataChannel('fast', { ordered: false, maxRetransmits: 0 }));
      setup(pc.createDataChannel('reliable', { ordered: true }));
      // an audio channel from the start, so turning the mic on later needs no reconnect
      p.audio = pc.addTransceiver('audio', { direction: 'sendrecv' });
      if (this._mic) p.audio.sender.replaceTrack(this._mic).catch(() => {});
      pc.createOffer()
        .then((o) => pc.setLocalDescription(o))
        .then(() => this._gathered(pc))
        .then(() => {
          // Send the offer, and again every 3 s until answered (a message can get lost on the way).
          const offer = () => {
            if (this.peers.get(id) !== p || pc.signalingState !== 'have-local-offer') return;
            this._send({ t: 'signal', to: id, data: { sdp: pc.localDescription.toJSON() } });
            if (++p.offers < 6) p.resend = setTimeout(offer, 3000);
          };
          p.offers = 0;
          offer();
        })
        .catch((err) => console.warn('Multiplayer: offer failed', err));
    } else {
      pc.ondatachannel = (e) => setup(e.channel);
    }
    return p;
  }

  async _onSignal(from, data) {
    if (!data) return;
    const p = this.peers.get(from) || this._makePeer(from, 'Player', false);
    const pc = p.pc;
    try {
      if (data.sdp) {
        // the same offer again: our answer got lost, send it again
        if (data.sdp.type === 'offer' && pc.remoteDescription?.sdp === data.sdp.sdp) {
          if (pc.localDescription?.type === 'answer') this._send({ t: 'signal', to: from, data: { sdp: pc.localDescription.toJSON() } });
          return;
        }
        if (data.sdp.type === 'answer' && pc.signalingState !== 'have-local-offer') return;
        await pc.setRemoteDescription(data.sdp);
        if (data.sdp.type === 'offer') {
          // send our voice back on the audio channel they offered
          p.audio = pc.getTransceivers().find((t) => t.receiver.track?.kind === 'audio') || null;
          if (p.audio) {
            p.audio.direction = 'sendrecv';
            if (this._mic) await p.audio.sender.replaceTrack(this._mic).catch(() => {});
          }
          await pc.setLocalDescription(await pc.createAnswer());
          await this._gathered(pc);
          this._send({ t: 'signal', to: from, data: { sdp: pc.localDescription.toJSON() } });
        }
        for (const c of p.pending.splice(0)) await pc.addIceCandidate(c).catch(() => {});
      } else if (data.cand) {
        if (pc.remoteDescription) await pc.addIceCandidate(data.cand).catch(() => {});
        else p.pending.push(data.cand);
      }
    } catch (err) {
      console.warn('Multiplayer: connection setup failed', err);
    }
  }

  _checkReady(p) {
    if (p.ready || p.fast?.readyState !== 'open' || p.reliable?.readyState !== 'open') return;
    p.ready = true;
    this.emit('peer-join', p.id, p);
  }

  _dropPeer(id) {
    const p = this.peers.get(id);
    if (!p) return;
    this.peers.delete(id);
    clearTimeout(p.resend);
    for (const ch of [p.fast, p.reliable]) if (ch) { ch.onmessage = null; ch.onclose = null; }
    try { p.pc.close(); } catch { /* ignore */ }
    if (p.ready) this.emit('peer-leave', id);
  }

  _dropAllPeers() { for (const id of [...this.peers.keys()]) this._dropPeer(id); }

  // ------------------------------------------------------------------ sending
  sendState(buffer) {
    for (const p of this.peers.values()) {
      if (p.ready && p.fast.readyState === 'open' && p.fast.bufferedAmount < 16384) p.fast.send(buffer);
    }
  }
  sendMessage(obj, to = null) {
    const text = JSON.stringify(obj);
    for (const p of this.peers.values()) {
      if ((to === null || p.id === to) && p.ready && p.reliable.readyState === 'open') p.reliable.send(text);
    }
  }
}
