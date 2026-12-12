// Lobbies and matchmaking over Supabase Realtime (no server of your own needed).
//
// Speaks the same little protocol as multiplayer-server/matchmaking.js, so Network.js can use
// either one. How it works:
//   - "canopy-lobbies" channel: every player's presence says which lobby they are in
//     (that is how lobby lists, player counts and QUICK JOIN are worked out)
//     Each lobby can belong to a map: public lobbies are per map (a map's own little servers),
//     and the directory also gives the number of players in each map.
//   - "canopy-lobby-<code>" channel: presence = who is in this lobby; broadcasts carry the
//     WebRTC connection setup between two players. Game traffic itself is peer-to-peer.
// Uses the Realtime protocol (vsn 1.0.0) directly over a WebSocket.

const MAX_PLAYERS = 10;
const HEARTBEAT_MS = 25000;
const DIRECTORY = 'realtime:canopy-lobbies';
const lobbyTopic = (code) => `realtime:canopy-lobby-${code}`;
const cleanMap = (m) => String(m || '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 40);

export class RealtimeLobbies {
  // onMessage(m) receives the matchmaking protocol messages (welcome, joined, lobby, ...);
  // onClose() is called once if the connection ends.
  constructor({ supabaseUrl, supabaseKey, id, name }, onMessage, onClose) {
    this.onMessage = onMessage;
    this.onClose = onClose;
    this.id = id;
    this.name = name || 'Player';
    this.ref = 0;
    this.closed = false;
    this.directory = new Map();      // presence key -> latest meta { lobby, pub, map }
    this.dirMetas = new Map();       // presence key -> metas[]
    this.dirJoined = false;
    this.lobby = null;               // { code, pub, map, topic, joinRef, members: Map<id,{name}>, announced }
    this.pending = new Map();        // ref -> callback(reply payload)
    const ws = (this.ws = new WebSocket(`${supabaseUrl.replace(/^http/, 'ws')}/realtime/v1/websocket?apikey=${encodeURIComponent(supabaseKey)}&vsn=1.0.0`));
    ws.onopen = () => {
      this.heartbeat = setInterval(() => this._push('phoenix', 'heartbeat', {}), HEARTBEAT_MS);
      this.dirJoinRef = this._join(DIRECTORY, (ok, reason) => {
        if (!ok) { this.onMessage({ t: 'error', message: `Multiplayer unavailable: ${reason}` }); this.close(); return; }
        this.dirJoined = true;
        this._trackDirectory();
        // wait for the list of who is where before matchmaking (it arrives right after joining)
        this._welcomeTimer = setTimeout(() => this._welcome(), 2000);
      });
    };
    ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } this._onFrame(m); };
    ws.onclose = () => this._closed();
    ws.onerror = () => {};
  }

  _welcome() {
    if (this.welcomed || this.closed) return;
    this.welcomed = true;
    clearTimeout(this._welcomeTimer);
    this.onMessage({ t: 'welcome', id: this.id, max: MAX_PLAYERS });
  }

  get isOpen() { return !this.closed && this.ws.readyState === 1; }

  close() {
    if (this.closed) return;
    try { this.ws.close(); } catch { /* ignore */ }
    this._closed();
  }

  _closed() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.heartbeat);
    clearTimeout(this._welcomeTimer);
    this.onClose?.();
  }

  // ------------------------------------------------------------------ protocol plumbing
  _push(topic, event, payload, joinRef = null, onReply = null) {
    if (this.ws.readyState !== 1) return null;
    const ref = String(++this.ref);
    if (onReply) this.pending.set(ref, onReply);
    this.ws.send(JSON.stringify({ topic, event, payload, ref, join_ref: joinRef }));
    return ref;
  }

  _join(topic, done) {
    const ref = String(this.ref + 1);
    this._push(topic, 'phx_join', {
      config: { broadcast: { self: false, ack: false }, presence: { key: this.id, enabled: true }, private: false },
    }, ref, (reply) => done(reply?.status === 'ok', reply?.response?.reason || reply?.response || 'join failed'));
    return ref;
  }

  _onFrame(m) {
    if (m.event === 'phx_reply') {
      const cb = this.pending.get(m.ref);
      if (cb) { this.pending.delete(m.ref); cb(m.payload); }
      return;
    }
    if (m.topic === DIRECTORY) {
      if (m.event === 'presence_state') this._dirState(m.payload);
      else if (m.event === 'presence_diff') this._dirDiff(m.payload);
      else if (m.event === 'phx_error' || m.event === 'phx_close') this.close();
      return;
    }
    const L = this.lobby;
    if (!L || m.topic !== L.topic) return;    // an old lobby
    if (m.event === 'presence_state') this._lobbyPresence(m.payload, null);
    else if (m.event === 'presence_diff') this._lobbyPresence(m.payload?.joins, m.payload?.leaves);
    else if (m.event === 'broadcast') {
      const b = m.payload;
      if (b?.event === 'signal') {
        const s = b.payload;
        if (s && s.to === this.id) {
          // A player's first message can arrive before the lobby says they joined: hold it
          // until they appear (up to 10 s) instead of dropping it, or the two never connect.
          const from = String(s.from);
          if (L.announced && L.members.has(from)) this.onMessage({ t: 'signal', from, data: s.data });
          else (L.early ||= []).push({ from, data: s.data, at: performance.now() });
        }
      }
    } else if (m.event === 'phx_error' || m.event === 'phx_close') {
      this._leaveLobby();
      this.onMessage({ t: 'error', message: 'The lobby closed' });
    }
  }

  // ------------------------------------------------------------------ the lobby directory
  _dirState(state) {
    this.dirMetas.clear();
    for (const [key, v] of Object.entries(state || {})) this.dirMetas.set(key, [...(v.metas || [])]);
    this._dirRebuild();
    if (this.dirJoined) this._welcome();
  }

  _dirDiff({ joins = {}, leaves = {} } = {}) {
    for (const [key, v] of Object.entries(leaves)) {
      const gone = new Set((v.metas || []).map((x) => x.phx_ref));
      const left = (this.dirMetas.get(key) || []).filter((x) => !gone.has(x.phx_ref));
      if (left.length) this.dirMetas.set(key, left); else this.dirMetas.delete(key);
    }
    for (const [key, v] of Object.entries(joins)) this.dirMetas.set(key, [...(this.dirMetas.get(key) || []), ...(v.metas || [])]);
    this._dirRebuild();
  }

  _dirRebuild() {
    this.directory.clear();
    for (const [key, metas] of this.dirMetas) if (metas.length) this.directory.set(key, metas[metas.length - 1]);
    this._merge();
    this.onMessage({ t: 'directory' });
  }

  // Two players who quick-joined at the same moment can each start a public lobby. Whoever is
  // alone in a public lobby moves to a busier one, or to the lower-numbered one if both are alone.
  _merge() {
    const L = this.lobby;
    if (!L?.pub || !L.announced || L.members.size > 0 || performance.now() - (this._lastMerge || 0) < 4000) return;
    for (const [code, c] of this._lobbyCounts()) {
      if (code === L.code || !c.pub || c.count >= MAX_PLAYERS || c.map !== L.map) continue;
      if (c.count > 1 || Number(code) < Number(L.code)) {
        this._lastMerge = performance.now();
        this._joinLobby(code, true);
        return;
      }
    }
  }

  // lobby code -> { count, pub, map } (counting ourselves as wherever we are right now)
  _lobbyCounts() {
    const counts = new Map();
    for (const [key, meta] of this.directory) {
      const me = key === this.id;
      const code = me ? this.lobby?.code : meta.lobby;
      if (!code) continue;
      const c = counts.get(code) || { count: 0, pub: false, map: '' };
      c.count++;
      c.pub ||= me ? !!this.lobby?.pub : !!meta.pub;
      c.map ||= String((me ? this.lobby?.map : meta.map) || '');
      counts.set(code, c);
    }
    if (this.lobby && !counts.has(this.lobby.code)) counts.set(this.lobby.code, { count: 1, pub: this.lobby.pub, map: this.lobby.map });
    return counts;
  }

  // map id -> players in that map's lobbies right now
  mapCounts() {
    const out = {};
    for (const [, c] of this._lobbyCounts()) if (c.map) out[c.map] = (out[c.map] || 0) + c.count;
    return out;
  }

  _trackDirectory() {
    if (!this.dirJoined) return;
    this._push(DIRECTORY, 'presence', { type: 'presence', event: 'track', payload: { lobby: this.lobby?.code || null, pub: !!this.lobby?.pub, map: this.lobby?.map || '' } }, this.dirJoinRef);
  }

  // ------------------------------------------------------------------ matchmaking requests
  send(m) {
    switch (m.t) {
      case 'name': this.name = String(m.name || 'Player').slice(0, 16); break;
      case 'list': this.onMessage({ t: 'lobbies', list: this._publicList(cleanMap(m.map)) }); break;
      case 'leave': this._leaveLobby(); this._trackDirectory(); break;
      case 'join':
        if (m.mode === 'public') { const map = cleanMap(m.map); this._joinLobby(this._pickPublic(map), true, map); }
        else if (/^\d{1,6}$/.test(String(m.code))) {
          const c = this._lobbyCounts().get(String(m.code));
          if (c && c.count >= MAX_PLAYERS && this.lobby?.code !== String(m.code)) this.onMessage({ t: 'error', message: `Lobby ${m.code} is full` });
          else this._joinLobby(String(m.code), !!c?.pub, c?.map || cleanMap(m.map));
        } else this.onMessage({ t: 'error', message: 'Codes are 1 to 6 digits' });
        break;
      case 'signal':
        if (this.lobby) this._push(this.lobby.topic, 'broadcast', { type: 'broadcast', event: 'signal', payload: { from: this.id, to: String(m.to), data: m.data } }, this.lobby.joinRef);
        break;
    }
  }

  _publicList(map = '') {
    return [...this._lobbyCounts()]
      .filter(([, c]) => c.pub && c.count < MAX_PLAYERS && c.map === map)
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, 8)
      .map(([code, c]) => ({ code, count: c.count, max: MAX_PLAYERS }));
  }

  _pickPublic(map = '') {
    if (this.lobby?.pub && this.lobby.map === map) return this.lobby.code;
    const best = this._publicList(map)[0];
    if (best) return best.code;
    const used = this._lobbyCounts();
    for (let i = 0; i < 100; i++) {
      const code = String(1000 + Math.floor(Math.random() * 9000));
      if (!used.has(code)) return code;
    }
    return String(100000 + Math.floor(Math.random() * 900000));
  }

  _joinLobby(code, pub, map = '') {
    if (this.lobby?.code === code) { this._announce(); return; }
    this._leaveLobby();
    const topic = lobbyTopic(code);
    const L = (this.lobby = { code, pub, map, topic, joinRef: null, members: new Map(), announced: false });
    L.joinRef = this._join(topic, (ok, reason) => {
      if (this.lobby !== L) return;
      if (!ok) { this.lobby = null; this.onMessage({ t: 'error', message: `Could not join lobby ${code}: ${reason}` }); return; }
      this._push(topic, 'presence', { type: 'presence', event: 'track', payload: { name: this.name } }, L.joinRef);
      this._trackDirectory();
    });
  }

  _leaveLobby() {
    const L = this.lobby;
    if (!L) return;
    this.lobby = null;
    this._push(L.topic, 'phx_leave', {}, L.joinRef);
  }

  // presence in the lobby channel: who is here
  _lobbyPresence(joins, leaves) {
    const L = this.lobby;
    if (!L) return;
    if (leaves === null) {        // full state
      const before = new Set(L.members.keys());
      for (const [key, v] of Object.entries(joins || {})) {
        if (key === this.id) continue;
        L.members.set(key, { name: v.metas?.at(-1)?.name || 'Player' });
        before.delete(key);
      }
      for (const key of before) L.members.delete(key);
      if (!L.announced) { this._announce(); return; }
    } else {
      for (const [key] of Object.entries(leaves || {})) {
        if (key === this.id || !L.members.has(key)) continue;
        // a key may leave and rejoin in the same diff (updated presence): check joins too
        if (joins?.[key]) continue;
        L.members.delete(key);
        if (L.announced) this.onMessage({ t: 'peer-left', id: key });
      }
      for (const [key, v] of Object.entries(joins || {})) {
        if (key === this.id) continue;
        const known = L.members.has(key);
        L.members.set(key, { name: v.metas?.at(-1)?.name || 'Player' });
        if (!known && L.announced) this.onMessage({ t: 'peer-joined', id: key, name: L.members.get(key).name });
      }
      if (!L.announced) return;
    }
    this.onMessage({ t: 'lobby', code: L.code, public: L.pub, map: L.map, count: L.members.size + 1, max: MAX_PLAYERS });
    this._flushEarly();
  }

  // deliver messages that arrived before their sender was known
  _flushEarly() {
    const L = this.lobby;
    if (!L?.early?.length || !L.announced) return;
    const now = performance.now();
    L.early = L.early.filter((e) => {
      if (L.members.has(e.from)) { this.onMessage({ t: 'signal', from: e.from, data: e.data }); return false; }
      return now - e.at < 10000;
    });
  }

  _announce() {
    const L = this.lobby;
    L.announced = true;
    this.onMessage({ t: 'joined', code: L.code, public: L.pub, map: L.map, max: MAX_PLAYERS,
      peers: [...L.members].map(([id, m]) => ({ id, name: m.name })) });
    this._flushEarly();
  }
}
