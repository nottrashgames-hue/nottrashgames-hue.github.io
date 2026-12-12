// Online data for your game, stored in Supabase (engine.cloud and engine.profile).
//
// Put your project's address and publishable key in  assets/cloud.json :
//   { "supabaseUrl": "https://xxxx.supabase.co", "supabaseKey": "sb_publishable_..." }
// (the publishable key is meant to be inside games; the database only allows what its
//  functions allow). Without that file everything still works, just saved on this device only.
//
//   engine.profile.name / .color / .id      this player
//   engine.profile.set({ name, color })     saves on this device at once, online a moment later
//   engine.profile.on('change', fn)
//   await engine.cloud.rpc('get_leaderboard', { p_map: id })
//   await engine.cloud.select('players', 'id=eq.' + id)
import { assetUrl } from './Assets.js';

export class Cloud {
  constructor() {
    this.url = '';
    this.key = '';
    this.ready = this._load();
  }

  async _load() {
    try {
      const res = await fetch(assetUrl('assets/cloud.json', Date.now()));
      if (!res.ok) return false;
      const cfg = await res.json();
      this.url = String(cfg.supabaseUrl || '').replace(/\/+$/, '');
      this.key = String(cfg.supabaseKey || '');
    } catch { return false; }
    return this.enabled;
  }

  get enabled() { return !!(this.url && this.key); }

  _headers() {
    return { apikey: this.key, Authorization: `Bearer ${this.key}`, 'Content-Type': 'application/json' };
  }

  async rpc(name, args = {}) {
    await this.ready;
    if (!this.enabled) throw new Error('No assets/cloud.json: online saving is off');
    const res = await fetch(`${this.url}/rest/v1/rpc/${encodeURIComponent(name)}`, { method: 'POST', headers: this._headers(), body: JSON.stringify(args) });
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new Error(body?.message || `${name} failed (${res.status})`);
    return body;
  }

  async select(table, query = '') {
    await this.ready;
    if (!this.enabled) throw new Error('No assets/cloud.json: online saving is off');
    const res = await fetch(`${this.url}/rest/v1/${encodeURIComponent(table)}?${query}`, { headers: this._headers() });
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new Error(body?.message || `reading ${table} failed (${res.status})`);
    return body;
  }
}

// ---------------------------------------------------------------- player profile
const STORE = 'canopy.profile';
const NAME_RE = /[^A-Za-z0-9 _.\-]/g;

export function cleanName(name) {
  return String(name ?? '').replace(NAME_RE, '').replace(/\s+/g, ' ').trim().slice(0, 16);
}
export function cleanColor(c) {
  c = String(c ?? '').toLowerCase();
  return /^#[0-9a-f]{6}$/.test(c) ? c : null;
}

function randomHex(bytes) {
  const a = crypto.getRandomValues(new Uint8Array(bytes));
  return [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export class Profile {
  constructor(cloud) {
    this.cloud = cloud;
    this._handlers = new Set();
    this.status = 'local';      // local | saving | saved | error
    this.lastError = '';
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(STORE)); } catch { /* none yet */ }
    this.id = saved?.id && /^[0-9a-f-]{36}$/.test(saved.id) ? saved.id : crypto.randomUUID();
    this.secret = saved?.secret && saved.secret.length >= 32 ? saved.secret : randomHex(32);
    this.name = cleanName(saved?.name) || `Gorilla${Math.floor(1000 + Math.random() * 9000)}`;
    this.color = cleanColor(saved?.color) || '#ffffff';
    this._synced = !!saved?.synced;
    this._store();
    this._timer = null;
    // make sure the online copy exists (first launch) without waiting for a change
    this._queueSave(saved?.synced ? 0 : 50);
  }

  on(event, fn) { if (event === 'change') { this._handlers.add(fn); return () => this._handlers.delete(fn); } return () => {}; }

  set({ name, color } = {}) {
    let changed = false;
    if (name !== undefined) { const n = cleanName(name); if (n && n !== this.name) { this.name = n; changed = true; } }
    if (color !== undefined) { const c = cleanColor(color); if (c && c !== this.color) { this.color = c; changed = true; } }
    if (!changed) return false;
    this._synced = false;
    this._store();
    for (const fn of [...this._handlers]) { try { fn(this); } catch (err) { console.error(err); } }
    this._queueSave(800);   // sliders change many times a second: save once they settle
    return true;
  }

  _store() {
    try {
      localStorage.setItem(STORE, JSON.stringify({ id: this.id, secret: this.secret, name: this.name, color: this.color, synced: !!this._synced }));
    } catch { /* storage full or blocked */ }
  }

  _queueSave(delay) {
    if (delay === 0) return;
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this.saveNow(), delay);
  }

  async saveNow() {
    clearTimeout(this._timer);
    if (!(await this.cloud.ready)) { this.status = 'local'; return false; }
    this.status = 'saving';
    try {
      await this.cloud.rpc('save_player', { p_id: this.id, p_secret: this.secret, p_name: this.name, p_color: this.color });
      this.status = 'saved';
      this._synced = true;
      this._store();
      return true;
    } catch (err) {
      this.status = 'error';
      this.lastError = err.message;
      console.warn('Profile: could not save online:', err.message);
      return false;
    }
  }
}
