// Camera Tool: a video camera you can record the game with.
//
// Put it on the player (the entity with the GorillaPlayer). Open the camera panel with the left
// thumbstick click (VR) or P (desktop). Two views:
//   Selfie        - a camera that follows you and looks back at you (your whole body shows).
//                   Grab it with a grip to hold it or put it somewhere; it keeps looking at you.
//   First person  - what you see, smoothed so it isn't shaky
// Each view has its own field of view (FOV). Videos record your microphone, other players'
// voices and the game's sounds.
//
// Every video is kept on this device (IndexedDB) while it records, so nothing is lost if the
// page closes. Browsers only allow a download right after you press something, so after a
// recording a trigger pull (or a click) downloads it; the Videos list can download any of them
// again. On a Quest, downloads go to the headset's Downloads folder.
import * as THREE from 'three';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { Component } from '/gorilla/engine/Component.js';
import { TouchPanel, PALETTE, tone, mix, roundRect } from '/gorilla/engine/components/TouchPanel.js';
import { PixelFont } from '/gorilla/engine/ui/PixelFont.js';

const VW = 1280, VH = 720, FPS = 30;
const MAX_SECONDS = 15 * 60;
const PREFS_KEY = 'canopy.camera';
const UP = new THREE.Vector3(0, 1, 0);
const FOV_MIN = 30, FOV_MAX = 120, FOV_STEP = 5;
const GRAB_REACH = 0.2;                   // metres (before player scale)
const { red: RED, grey: GREY, light: LIGHT, green: GREEN } = PALETTE;

const findComp = (scene, type) => { for (const e of scene.entities()) { const c = e.components.find((x) => x.typeName === type); if (c) return c; } return null; };
const findAll = (scene, type) => { const out = []; for (const e of scene.entities()) for (const c of e.components) if (c.typeName === type) out.push(c); return out; };
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const mb = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(0.1, b / 1e6).toFixed(b < 1e7 ? 1 : 0)} MB`);
// one audio context for the whole game (three.js sounds, hand taps, beeps), so all of it can be recorded
const audioCtx = () => (window.canopyAudio ||= THREE.AudioContext.getContext());

// ---------------------------------------------------------------- shared between scenes
// One camera and one recorder for the whole game, so a recording survives scene changes.
const cam = {
  mode: 'selfie',
  fov: { selfie: 70, first: 90 },
  mic: true,
  recording: false,
  recorder: null,
  t0: 0,
  note: '',
  reading: false,
  pending: [],             // finished videos waiting for a press to download
  videos: null,            // the list on this device (loaded when needed)
  listeners: new WeakSet(),
};
try { const p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}'); Object.assign(cam, { mode: p.mode || cam.mode, fov: { ...cam.fov, ...p.fov }, mic: p.mic ?? true }); } catch { /* ignore */ }
const savePrefs = () => { try { localStorage.setItem(PREFS_KEY, JSON.stringify({ mode: cam.mode, fov: cam.fov, mic: cam.mic })); } catch { /* ignore */ } };
const changed = () => cam.onChange?.();

function setupGpu() {
  if (cam.rtScene) return;
  cam.camera = new THREE.PerspectiveCamera(cam.fov[cam.mode], VW / VH, 0.03, 4000);
  cam.rtScene = new THREE.WebGLRenderTarget(VW, VH, { type: THREE.HalfFloatType, samples: 4 });   // the scene, in linear light
  cam.rtOut = new THREE.WebGLRenderTarget(VW, VH);                                                 // tone mapped, ready to show / save
  cam.output = new OutputPass();
  cam.pixels = new Uint8Array(VW * VH * 4);
  cam.canvas = document.createElement('canvas'); cam.canvas.width = VW; cam.canvas.height = VH;    // what the video records
  cam.ctx = cam.canvas.getContext('2d');
  cam.flip = document.createElement('canvas'); cam.flip.width = VW; cam.flip.height = VH;
  cam.flipCtx = cam.flip.getContext('2d');
  cam.image = cam.flipCtx.createImageData(VW, VH);
}

// ---------------------------------------------------------------- videos kept on this device
const Store = {
  db() {
    return (this._db ||= new Promise((res, rej) => {
      const r = indexedDB.open('canopy-videos', 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        d.createObjectStore('videos', { keyPath: 'id' });
        d.createObjectStore('chunks', { autoIncrement: true }).createIndex('vid', 'vid');
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    }));
  },
  async run(stores, mode, fn) {
    const d = await this.db();
    return new Promise((res, rej) => {
      const t = d.transaction(stores, mode);
      const req = fn(t);
      t.oncomplete = () => res(req?.result);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error || new Error('storage full'));
    });
  },
  put(v) { return this.run('videos', 'readwrite', (t) => t.objectStore('videos').put(v)); },
  addChunk(vid, blob) { return this.run('chunks', 'readwrite', (t) => t.objectStore('chunks').add({ vid, blob })); },
  async list() { return ((await this.run('videos', 'readonly', (t) => t.objectStore('videos').getAll())) || []).sort((a, b) => b.created - a.created); },
  async blob(v) {
    const chunks = ((await this.run('chunks', 'readonly', (t) => t.objectStore('chunks').index('vid').getAll(v.id))) || []).map((c) => c.blob);
    return joinVideo(chunks, v);
  },
  async remove(id) {
    const d = await this.db();
    await new Promise((res, rej) => {
      const t = d.transaction(['videos', 'chunks'], 'readwrite');
      t.objectStore('videos').delete(id);
      const cur = t.objectStore('chunks').index('vid').openCursor(IDBKeyRange.only(id));
      cur.onsuccess = () => { const c = cur.result; if (c) { c.delete(); c.continue(); } };
      t.oncomplete = res; t.onerror = () => rej(t.error);
    });
  },
};

// A recorded WebM has no length in it, so players can't show it or seek. Write it into the header
// (the Info section at the start of the first piece).
async function joinVideo(parts, v) {
  if (parts.length && v.mime.includes('webm') && v.duration > 0) {
    // the header can be split over the first pieces (the first one may be a single byte)
    let k = 0, bytes = 0;
    while (k < parts.length && bytes < 4096) bytes += parts[k++].size;
    try { parts = [await webmWithDuration(new Blob(parts.slice(0, k)), v.duration * 1000), ...parts.slice(k)]; } catch (err) { console.warn('Camera: length not written', err.message); }
  }
  return new Blob(parts, { type: v.mime.split(';')[0] });
}
async function webmWithDuration(head, ms) {
  const b = new Uint8Array(await head.arrayBuffer());
  const vint = (i) => { let len = 1; while (len <= 8 && !(b[i] & (0x80 >> (len - 1)))) len++; let val = b[i] & (0xff >> len); for (let k = 1; k < len; k++) val = val * 256 + b[i + k]; return { len, val, unknown: val === 2 ** (7 * len) - 1 }; };
  const id = (i) => { let len = 1; while (len <= 4 && !(b[i] & (0x80 >> (len - 1)))) len++; let val = 0; for (let k = 0; k < len; k++) val = val * 256 + b[i + k]; return { len, val }; };
  let i = 0;
  const ebml = id(i); if (ebml.val !== 0x1a45dfa3) throw new Error('not webm');
  let sz = vint(i + ebml.len); i += ebml.len + sz.len + sz.val;
  const seg = id(i); if (seg.val !== 0x18538067) throw new Error('no segment');
  sz = vint(i + seg.len); i += seg.len + sz.len;
  while (i < b.length) {                    // find Info among the segment's first elements
    const e = id(i), s = vint(i + e.len);
    if (e.val === 0x1549a966) {
      const sizeAt = i + e.len, body = sizeAt + s.len, end = body + s.val;
      let timescale = 1e6;
      for (let j = body; j < end;) {
        const c = id(j), cs = vint(j + c.len), data = j + c.len + cs.len;
        if (c.val === 0x2ad7b1) { timescale = 0; for (let k = 0; k < cs.val; k++) timescale = timescale * 256 + b[data + k]; }
        if (c.val === 0x4489) { new DataView(b.buffer).setFloat64(data, ms * 1e6 / timescale); if (cs.val === 8) return new Blob([b]); }
        j = data + cs.val;
      }
      const dur = new Uint8Array(11); dur[0] = 0x44; dur[1] = 0x89; dur[2] = 0x88;
      new DataView(dur.buffer).setFloat64(3, ms * 1e6 / timescale);
      const size = s.val + 11, sizeBytes = new Uint8Array(8);   // write the new Info size as an 8-byte number
      sizeBytes[0] = 0x01; let n = size; for (let k = 7; k >= 1; k--) { sizeBytes[k] = n % 256; n = Math.floor(n / 256); }
      return new Blob([b.subarray(0, sizeAt), sizeBytes, b.subarray(body, end), dur, b.subarray(end)]);
    }
    if (s.unknown || e.val === 0x1f43b675) break;   // reached the video data
    i += e.len + s.len + s.val;
  }
  throw new Error('no info');
}

// refresh the list; a video that was still "recording" when the page closed is finished now
async function loadVideos() {
  try {
    const list = await Store.list();
    for (const v of list) if (!v.done && v.id !== cam.current?.id) { v.done = true; v.recovered = true; await Store.put(v); }
    cam.videos = list;
  } catch (err) { cam.videos = []; console.warn('Videos:', err.message); }
  changed();
}

// ---------------------------------------------------------------- downloads
// Browsers block downloads that don't follow a press, so finished videos wait in cam.pending and
// go out on the next trigger pull / click / key press (one per press).
function saveFile(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; a.style.display = 'none';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 120000);
}
function flushDownload() {
  const next = cam.pending.shift();
  if (!next) return false;
  saveFile(next.blob, next.name);
  cam.note = `Downloaded ${next.name}`;
  if (next.id) Store.list().then((l) => { const v = l.find((x) => x.id === next.id); if (v) { v.saved = true; return Store.put(v); } }).then(loadVideos).catch(() => {});
  changed();
  return true;
}
function queueDownload(item) {
  cam.pending = cam.pending.filter((p) => p.id !== item.id);
  cam.pending.push(item);
  if (navigator.userActivation?.isActive) flushDownload();
  else cam.note = cam.xrSession ? 'Pull a trigger to download the video' : 'Click to download the video';
  changed();
}
if (!window.__cameraDownloadHook) {
  window.__cameraDownloadHook = true;
  const onPress = () => { if (cam.pending.length) flushDownload(); };
  window.addEventListener('pointerup', onPress, true);
  window.addEventListener('keyup', onPress, true);
}
function watchSession(session) {
  if (!session || cam.xrSession === session) return;
  cam.xrSession = session;
  session.addEventListener('select', () => { if (cam.pending.length) flushDownload(); });   // a trigger pull counts as a press
  session.addEventListener('end', () => { if (cam.xrSession === session) cam.xrSession = null; });
}

// ---------------------------------------------------------------- sound
// Anything connected to the speakers while recording also goes to the recorder.
function hookAudio() {
  if (AudioNode.prototype.connect.__camera) return;
  const connect = AudioNode.prototype.connect;
  const hooked = function (dest, ...rest) {
    const r = connect.call(this, dest, ...rest);
    const tap = dest && dest === this.context?.destination && this.context.__cameraTap;
    if (tap && this !== tap) { try { connect.call(this, tap); } catch { /* ignore */ } }
    return r;
  };
  hooked.__camera = true;
  AudioNode.prototype.connect = hooked;
}

// sounds that were already playing to the speakers before recording (three.js listeners: other players' voices)
function tapListeners(scene3) {
  if (!cam.tap) return;
  scene3.traverse((o) => {
    if (o.type === 'AudioListener' && !cam.listeners.has(o) && o.context === cam.tap.context) {
      try { o.getInput().connect(cam.tap); cam.listeners.add(o); (cam.tapped ||= []).push(o); } catch { /* ignore */ }
    }
  });
}

async function attachMic(net) {
  if (!cam.tap || cam.micSrc || !cam.recording) return;
  try {
    let track = net?._mic?.readyState === 'live' ? net._mic.clone() : null;
    if (!track) track = (await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })).getAudioTracks()[0];
    if (!track || !cam.recording) { track?.stop(); return; }
    track.enabled = true;                        // even when voice chat is muted
    const ac = cam.tap.context;
    cam.micTrack = track;
    cam.micGain = ac.createGain();
    cam.micGain.gain.value = cam.mic ? 1 : 0;
    cam.micSrc = ac.createMediaStreamSource(new MediaStream([track]));
    cam.micSrc.connect(cam.micGain);
    cam.micGain.connect(cam.tap);
  } catch (err) {
    cam.note = "Couldn't use the microphone";
    console.warn('Camera mic:', err?.message || err);
    changed();
  }
}

function detachAudio() {
  const ac = window.canopyAudio;
  if (ac) ac.__cameraTap = null;
  for (const l of cam.tapped || []) { try { l.getInput().disconnect(cam.tap); } catch { /* ignore */ } cam.listeners.delete(l); }
  cam.tapped = [];
  try { cam.micSrc?.disconnect(); cam.micGain?.disconnect(); } catch { /* ignore */ }
  cam.micTrack?.stop();
  cam.micSrc = cam.micGain = cam.micTrack = null;
  cam.tap = null;
}

// ---------------------------------------------------------------- recording
// WebM first: with sound, the browser's MP4 recorder keeps the whole video in memory until Stop
// (so a long recording can run out of memory, and nothing reaches storage while it records).
function pickMime() {
  const types = ['video/webm;codecs=h264,opus', 'video/webm;codecs=avc1,opus', 'video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm',
    'video/mp4;codecs=avc1,opus', 'video/mp4'];
  return types.find((t) => window.MediaRecorder?.isTypeSupported?.(t)) || '';
}
function stamp(t = Date.now()) {
  const d = new Date(t), p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function startRecording(tool) {
  if (cam.recording) return true;
  setupGpu();
  if (!window.MediaRecorder || !cam.canvas.captureStream) { cam.note = "This browser can't record video"; return false; }
  const stream = cam.canvas.captureStream(FPS);
  try {
    const ac = audioCtx();
    if (ac.state !== 'running') ac.resume().catch(() => {});
    hookAudio();
    cam.tap = ac.createMediaStreamDestination();
    ac.__cameraTap = cam.tap;
    const track = cam.tap.stream.getAudioTracks()[0];
    if (track) stream.addTrack(track);
  } catch (err) { console.warn('Camera audio:', err.message); }
  const mimeType = pickMime();
  let rec;
  try {
    rec = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), videoBitsPerSecond: tool.videoBitrate * 1e6, audioBitsPerSecond: 128000 });
  } catch (err) { detachAudio(); cam.note = `Couldn't start: ${err.message}`; return false; }
  const mime = rec.mimeType || mimeType || 'video/webm';
  const created = Date.now();
  const video = { id: `v${created}`, name: `gorilla-${stamp(created)}.${mime.includes('mp4') ? 'mp4' : 'webm'}`, mime, created, duration: 0, size: 0, done: false };
  cam.current = video;
  cam.memory = null;                        // used only if this device can't store the video
  let writes = Store.put(video).catch(() => { cam.memory = []; });
  rec.ondataavailable = (e) => {
    if (!e.data?.size) return;
    video.size += e.data.size;
    video.duration = (performance.now() - cam.t0) / 1000;
    const blob = e.data;
    writes = writes.then(() => (cam.memory ? cam.memory.push(blob) : Store.addChunk(video.id, blob).then(() => Store.put({ ...video })))).catch((err) => {
      console.warn('Camera: storing the video failed', err?.message);
      (cam.memory ||= []).push(blob);
    });
  };
  rec.onerror = (e) => { cam.note = `Recording stopped: ${e.error?.message || e.error?.name || 'error'}`; changed(); };
  rec.onstop = async () => {
    cam.recording = false;
    detachAudio();
    await writes.catch(() => {});
    video.done = true;
    video.duration = (performance.now() - cam.t0) / 1000;
    cam.current = null;
    let blob;
    if (cam.memory) blob = await joinVideo(cam.memory, video);
    else { await Store.put({ ...video }).catch(() => {}); blob = await Store.blob(video).catch(() => null); }
    cam.memory = null;
    if (!blob?.size) { cam.note = 'Nothing was recorded'; changed(); return; }
    queueDownload({ id: video.id, blob, name: video.name });
    loadVideos();
  };
  rec.start(1000);                          // a piece every second, stored as it comes
  cam.recorder = rec;
  cam.recording = true;
  cam.t0 = performance.now();
  cam.note = '';
  navigator.storage?.persist?.().catch(() => {});
  attachMic(tool.engine.network);
  return true;
}

function stopRecording() {
  if (!cam.recording) return;
  try { cam.recorder.stop(); } catch { cam.recording = false; detachAudio(); }
  cam.note = 'Saving…';
  changed();
}

// ================================================================= the component
export class CameraTool extends Component {
  static category = 'Player';
  static allowMultiple = false;
  static props = {
    desktopKey: { type: 'string', default: 'KeyP', tooltip: 'Desktop: the key that opens the camera panel' },
    selfieDistance: { type: 'number', default: 1.3, min: 0.4, max: 5, step: 0.05, tooltip: 'How far the selfie camera floats from your head (metres, before player scale)' },
    videoBitrate: { type: 'number', default: 6, min: 1, max: 20, step: 0.5, tooltip: 'Video quality in Mbit/s (higher = sharper, bigger files)' },
  };

  start() {
    this.player = this.getComponent('GorillaPlayer') || findComp(this.scene, 'GorillaPlayer');
    this.panel = null;
    this.acc = 0;
    this.stickWas = false;
    this.pos = null; this.quat = new THREE.Quaternion();
    this.anchor = null;                // the selfie camera put somewhere (world position), or null = following you
    this.held = null;                  // the hand holding it (0 left, 1 right)
    this.gripOn = [false, false];
    this.makeBody();
    this.makeRecLight();
    cam.onChange = () => { this.panel?.layout(); this.panel?.draw(); };
  }

  get scale() { return this.player?.playerScale || 1; }
  get rigScale() { return this.player?.vr ? this.player.playerScale : 1; }
  get running() { return !!this.panel || cam.recording; }

  // ------------------------------------------------------------------ frame
  update(dt) {
    const p = this.player;
    if (!p || !p._started) return;
    if (p.vr) watchSession(this.engine.renderer.xr.getSession?.());
    // open / close the panel
    const gp = p.vr ? p.gripFor?.(0)?.userData.source?.gamepad : null;
    const stick = !!gp?.buttons?.[3]?.pressed;
    if ((stick && !this.stickWas) || (!p.vr && this.engine.input.getKeyDown(this.desktopKey))) this.togglePanel();
    this.stickWas = stick;
    if (cam.recording && (performance.now() - cam.t0) / 1000 >= MAX_SECONDS) { stopRecording(); cam.note = 'Stopped at 15 minutes'; }
    if (cam.recording) tapListeners(this.scene.three);
    // while recording, the panel tidies itself away if you leave it open
    if (this.panel && cam.recording && performance.now() - this.panel.lastUse > 10000) this.closePanel();

    this.updateRecLight();
    this.body.visible = this.running && cam.mode === 'selfie';
    if (this.panel) this.placePanel();
    if (!this.running) { this.pos = null; this.release(); return; }
    setupGpu();
    this.grab();
    this.aim(dt);
    this.acc += dt;
    if (this.acc >= 1 / FPS - 0.002) { this.acc = Math.min(this.acc - 1 / FPS, 1 / FPS); this.shoot(); }
  }

  // VR: squeeze a grip with your hand on the selfie camera to hold it; let go to leave it there
  grab() {
    const p = this.player;
    if (!p.vr || cam.mode !== 'selfie' || !this.pos) { this.release(); return; }
    const reach = GRAB_REACH * this.scale;
    let near = false;
    for (let i = 0; i < 2; i++) {
      const v = p.gripFor?.(i)?.userData.source?.gamepad?.buttons?.[1]?.value ?? 0;
      const was = this.gripOn[i];
      this.gripOn[i] = was ? v > 0.35 : v > 0.6;
      const hand = p.currentHandPosition(i);
      const close = hand && hand.distanceTo(this.pos) < reach;
      if (close) near = true;
      if (this.gripOn[i] && !was && close && this.held === null) {
        this.held = i;
        this.buzz(i, 0.5, 40);
      }
      if (this.held === i && !this.gripOn[i]) { this.release(); this.buzz(i, 0.3, 30); }
    }
    p.cameraHeld = [this.held === 0, this.held === 1];
    this.glow.visible = near || this.held !== null;
  }

  release() {
    if (this.held !== null) { this.anchor = this.pos?.clone() || null; changed(); }
    this.held = null;
    if (this.player) this.player.cameraHeld = [false, false];
    if (this.glow) this.glow.visible = false;
  }

  buzz(i, strength, ms) {
    try { this.player.gripFor?.(i)?.userData.source?.gamepad?.hapticActuators?.[0]?.pulse?.(strength, ms); } catch { /* none */ }
  }

  // where the camera is this frame
  aim(dt) {
    const p = this.player, s = this.scale;
    const head = p.headPosition();
    const hq = p.headQuat?.clone() || new THREE.Quaternion();
    const lookAtHead = (from) => new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(from, head.clone().addScaledVector(UP, -0.05 * s), UP));
    let pos, quat, kp, kr;
    if (cam.mode === 'first') {
      pos = head; quat = hq; kp = 30; kr = 9;
    } else if (this.held !== null) {
      // in your hand, a little past your fingers, still pointing at you
      const hand = p.currentHandPosition(this.held);
      pos = hand.clone().addScaledVector(head.clone().sub(hand).normalize(), -0.06 * s);
      quat = lookAtHead(pos); kp = 40; kr = 12;
      this.anchor = pos.clone();
    } else if (this.anchor) {
      pos = this.anchor; quat = lookAtHead(pos); kp = 40; kr = 6;
    } else {
      const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(hq); fwd.y = 0;
      if (fwd.lengthSq() < 1e-4) fwd.set(0, 0, -1);
      fwd.normalize();
      pos = head.clone().addScaledVector(fwd, this.selfieDistance * s).addScaledVector(UP, 0.12 * s);
      quat = lookAtHead(pos); kp = 6; kr = 6;
    }
    if (!this.pos) { this.pos = pos.clone(); this.quat.copy(quat); }
    this.pos.lerp(pos, 1 - Math.exp(-dt * kp));
    this.quat.slerp(quat, 1 - Math.exp(-dt * kr));
    const c = cam.camera;
    c.position.copy(this.pos); c.quaternion.copy(this.quat);
    if (c.fov !== cam.fov[cam.mode]) { c.fov = cam.fov[cam.mode]; c.updateProjectionMatrix(); }
    c.near = 0.03 * s;
    c.updateMatrixWorld(true);
    this.body.position.copy(this.pos); this.body.quaternion.copy(this.quat); this.body.scale.setScalar(s);
  }

  // render one frame of the camera
  shoot() {
    const r = this.engine.renderer, xr = r.xr, three = this.scene.three;
    // things that aren't in the shot: the panel, the camera itself, anything stuck to your view
    const hidden = [];
    const hide = (o) => { if (o && o.visible) { o.visible = false; hidden.push(o); } };
    hide(this.panel?.mesh); hide(this.panel?.reticle); hide(this.body);
    const view = this.engine.getMainCamera?.();
    for (const ch of view?.children || []) hide(ch);
    for (const panel of findAll(this.scene, 'MakerMenu')) hide(panel.mesh);
    // your avatar: the whole body for a selfie, arms only (no head) for first person
    const avatars = findAll(this.scene, 'GorillaAvatar').filter((a) => !a.remoteSource);
    const restore = avatars.map((a) => ({ a, head: a.head?.scale.x ?? 1 }));
    for (const { a } of restore) {
      a.showArmsOnly?.(cam.mode === 'first' && a.armsOnlyInFirstPerson);
      a.head?.scale.setScalar(cam.mode === 'first' ? 1e-4 : 1);
    }

    const prevTarget = r.getRenderTarget(), xrWas = xr.enabled, shadows = r.shadowMap.autoUpdate;
    try {
      xr.enabled = false;
      r.shadowMap.autoUpdate = false;        // reuse this frame's shadows
      r.setRenderTarget(cam.rtScene);
      r.clear();
      r.render(three, cam.camera);
      cam.output.render(r, cam.rtOut, cam.rtScene);
    } catch (err) {
      console.warn('Camera:', err.message);
    } finally {
      xr.enabled = xrWas;
      r.shadowMap.autoUpdate = shadows;
      r.setRenderTarget(prevTarget);
      for (const o of hidden) o.visible = true;
      const p = this.player;
      for (const { a, head } of restore) {
        a.showArmsOnly?.(a.armsOnlyInFirstPerson && (p.firstPerson || p.uiFirstPerson));
        a.head?.scale.setScalar(head);
      }
    }
    if (cam.recording && !cam.reading) this.capture();
  }

  // copy the frame into the video (without stalling the GPU)
  capture() {
    cam.reading = true;
    this.engine.renderer.readRenderTargetPixelsAsync(cam.rtOut, 0, 0, VW, VH, cam.pixels)
      .then(() => {
        cam.image.data.set(cam.pixels);
        cam.flipCtx.putImageData(cam.image, 0, 0);
        cam.ctx.save(); cam.ctx.scale(1, -1); cam.ctx.drawImage(cam.flip, 0, -VH); cam.ctx.restore();   // GPU rows run bottom-up
      })
      .catch((err) => console.warn('Camera:', err.message))
      .finally(() => { cam.reading = false; });
  }

  // ------------------------------------------------------------------ the camera you can see
  makeBody() {
    const g = new THREE.Group();
    const dark = new THREE.MeshStandardMaterial({ color: 0x23262d, roughness: 0.5, metalness: 0.2 });
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.07, 0.05), dark);
    const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.024, 0.03, 20).rotateX(Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x0b0c0f, roughness: 0.2, metalness: 0.6 }));
    lens.position.z = -0.038;
    const glass = new THREE.Mesh(new THREE.CircleGeometry(0.016, 20).rotateY(Math.PI), new THREE.MeshBasicMaterial({ color: 0x3a6ff0 }));
    glass.position.z = -0.0535;
    this.lamp = new THREE.Mesh(new THREE.SphereGeometry(0.007, 10, 8), new THREE.MeshBasicMaterial({ color: 0x555555, toneMapped: false }));
    this.lamp.position.set(0.04, 0.025, -0.026);
    // an outline when your hand can grab it
    this.glow = new THREE.Mesh(new THREE.BoxGeometry(0.125, 0.085, 0.065), new THREE.MeshBasicMaterial({ color: 0xffffff, wireframe: true, transparent: true, opacity: 0.7, toneMapped: false }));
    this.glow.visible = false;
    g.add(box, lens, glass, this.lamp, this.glow);
    g.visible = false;
    this.scene.three.add(g);
    this.body = g;
  }

  // a small "REC 0:12" tag in the corner of your view while recording
  makeRecLight() {
    const c = document.createElement('canvas'); c.width = 256; c.height = 72;
    this.recCanvas = c;
    this.recTex = new THREE.CanvasTexture(c); this.recTex.colorSpace = THREE.SRGBColorSpace;
    this.recMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.05, 0.014), new THREE.MeshBasicMaterial({ map: this.recTex, transparent: true, depthTest: false, depthWrite: false, toneMapped: false, fog: false }));
    this.recMesh.renderOrder = 999;
    this.recMesh.frustumCulled = false;
    this.recMesh.visible = false;
  }

  updateRecLight() {
    const view = this.player?.camComp?.camera || this.engine.getMainCamera?.();
    if (view && this.recMesh.parent !== view) view.add(this.recMesh);
    const vr = this.player?.vr;
    const waiting = !cam.recording && cam.pending.length > 0;
    this.recMesh.position.set(vr ? 0.07 : 0.13, vr ? 0.07 : 0.075, -0.3);
    this.recMesh.scale.set(waiting ? 2.6 : 1, 1, 1);
    this.recMesh.visible = cam.recording || waiting;
    this.lamp.material.color.set(cam.recording && Math.floor(performance.now() / 500) % 2 === 0 ? 0xff3344 : 0x444444);
    const text = cam.recording ? `REC ${clock((performance.now() - cam.t0) / 1000)}` : waiting ? (cam.xrSession ? 'Pull a trigger to download your video' : 'Click to download your video') : '';
    if (!text || text === this._recText) return;
    this._recText = text;
    const W = waiting ? 666 : 256, H = 72;
    if (this.recCanvas.width !== W) { this.recCanvas.width = W; this.recTex.dispose(); }
    const ctx = this.recCanvas.getContext('2d');
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(12,14,18,0.72)'; roundRect(ctx, 0, 0, W, H, H / 2); ctx.fill();
    ctx.beginPath(); ctx.arc(36, H / 2, 12, 0, Math.PI * 2); ctx.fillStyle = cam.recording ? '#ff3344' : '#5aa9ff'; ctx.fill();
    ctx.fillStyle = '#eef0f3'; ctx.font = `normal ${waiting ? 30 : 36}px ${PixelFont.FAMILY}`; ctx.textBaseline = 'middle';
    ctx.fillText(text, 60, H / 2 + 1);
    this.recTex.needsUpdate = true;
    if (cam.recording) this.panel?.draw();
  }

  // ------------------------------------------------------------------ the panel
  togglePanel() {
    if (this.panel) { this.closePanel(); return; }
    const p = this.player, s = this.rigScale;
    const e = this.scene.createEntity('Camera Panel');
    const panel = e.addComponent(CameraPanel, { accent: PALETTE.yellow });
    panel.tool = this;
    panel.lastUse = performance.now();
    panel.handLock = [true, true];       // a hand already in front of you doesn't press anything
    panel._poked = [true, true];
    this.panel = panel;
    // in front of you, carried along with you
    const look = new THREE.Vector3(0, 0, -1).applyQuaternion(p.headQuat); look.y = 0;
    if (look.lengthSq() < 1e-6) look.set(0, 0, -1);
    look.normalize();
    const world = p.headPosition().addScaledVector(look, 0.45 * s).addScaledVector(UP, -0.14 * s);
    const rig = p.object, inv = rig.quaternion.clone().invert();
    this.panelLocal = world.sub(rig.position).applyQuaternion(inv).divideScalar(s);
    this.panelYaw = Math.atan2(-look.x, -look.z) - new THREE.Euler().setFromQuaternion(rig.quaternion, 'YXZ').y;
    this.placePanel();
    // your hands show in front of it
    for (const a of findAll(this.scene, 'GorillaAvatar')) if (!a.remoteSource) a.entity.object.traverse((o) => { if (o.isMesh) o.renderOrder = 1000; });
    if (!cam.videos) loadVideos();
    panel.layout(); panel.draw();
  }

  closePanel() {
    const e = this.panel?.entity;
    this.panel = null;
    if (e?.scene) this.scene.destroy(e);
    if (this.player) this.player.uiFirstPerson = false;
  }

  placePanel() {
    const p = this.player, s = this.rigScale, rig = p.object, o = this.panel.entity.object;
    if (!p.vr) {   // desktop: in front of the view
      o.position.copy(p.headPosition().addScaledVector(new THREE.Vector3(0, 0, -1).applyQuaternion(p.headQuat), 0.5));
      o.quaternion.copy(p.headQuat);
      o.scale.setScalar(1);
      return;
    }
    o.position.copy(this.panelLocal).multiplyScalar(s).applyQuaternion(rig.quaternion).add(rig.position);
    o.quaternion.copy(rig.quaternion).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.35, this.panelYaw, 0, 'YXZ')));
    o.scale.setScalar(s);
  }

  async press(id, panel) {
    panel.lastUse = performance.now();
    if (id !== 'stop') panel.stopArmed = 0;
    if (id === 'mode:selfie' || id === 'mode:first') { cam.mode = id.slice(5); this.pos = null; savePrefs(); }
    else if (id === 'fov-' || id === 'fov+') {
      cam.fov[cam.mode] = THREE.MathUtils.clamp(cam.fov[cam.mode] + (id === 'fov+' ? FOV_STEP : -FOV_STEP), FOV_MIN, FOV_MAX);
      savePrefs();
    }
    else if (id === 'place') { if (this.anchor) this.anchor = null; else this.anchor = this.pos?.clone() || null; this.pos = this.anchor ? this.pos : null; }
    else if (id === 'mic') {
      cam.mic = !cam.mic; savePrefs();
      if (cam.micGain) cam.micGain.gain.value = cam.mic ? 1 : 0;
    }
    else if (id === 'record') { if (startRecording(this)) setTimeout(() => { if (this.panel === panel) this.closePanel(); }, 300); }
    else if (id === 'stop') {
      // two presses, so a hand swinging past can't end a recording
      if (panel.stopArmed && performance.now() - panel.stopArmed < 3000) { panel.stopArmed = 0; stopRecording(); }
      else panel.stopArmed = performance.now();
    }
    else if (id === 'videos') { panel.page = 'videos'; panel.listPage = 0; loadVideos(); }
    else if (id === 'back') panel.page = 'main';
    else if (id === 'vprev') panel.listPage = Math.max(0, panel.listPage - 1);
    else if (id === 'vnext') panel.listPage += 1;
    else if (id.startsWith('save:')) {
      const v = cam.videos?.find((x) => x.id === id.slice(5));
      if (v) { const blob = await Store.blob(v).catch(() => null); if (blob?.size) queueDownload({ id: v.id, blob, name: v.name }); else cam.note = "That video couldn't be read"; }
    }
    else if (id.startsWith('del:')) {
      const vid = id.slice(4);
      if (panel.delArmed === vid) { panel.delArmed = null; await Store.remove(vid).catch(() => {}); cam.pending = cam.pending.filter((x) => x.id !== vid); await loadVideos(); }
      else panel.delArmed = vid;
    }
    else if (id === 'close') this.closePanel();
    if (!id.startsWith('del:')) panel.delArmed = null;
    if (this.panel === panel) { panel.layout(); panel.draw(); }
  }

  onDetach() {
    this.closePanel();
    this.release();
    this.body?.removeFromParent();
    this.recMesh?.removeFromParent();
    this.recTex?.dispose();
  }
}

// ================================================================= the camera panel
class CameraPanel extends TouchPanel {
  static props = {
    width: { type: 'number', default: 0.5 },
    height: { type: 'number', default: 0.34 },
    ...TouchPanel.panelProps,
  };

  onAttach() {
    this.tool = null; this.page = 'main'; this.listPage = 0; this.stopArmed = 0; this.delArmed = null; this.lastUse = performance.now();
    super.onAttach();
    // drawn over the world; your hands still show in front of it
    const m = this.material;
    m.transparent = false; m.alphaTest = 0.5;
    m.depthTest = true; m.depthFunc = THREE.AlwaysDepth; m.depthWrite = true;
    this.mesh.renderOrder = 900;
    this.reticle.renderOrder = 901;
    // the live view, on top of the panel
    setupGpu();
    this.preview = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({
      uniforms: { map: { value: cam.rtOut.texture } },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: 'uniform sampler2D map; varying vec2 vUv; void main() { gl_FragColor = vec4(texture2D(map, vUv).rgb, 1.0); }',   // already tone mapped
      depthFunc: THREE.AlwaysDepth,
    }));
    this.preview.renderOrder = 901;
    this.mesh.add(this.preview);
    this.layout();
  }

  update(dt) {
    super.update(dt);
    const now = performance.now();
    const sec = cam.recording ? Math.floor((now - cam.t0) / 1000) : -1;
    const armed = this.stopArmed && now - this.stopArmed < 3000;
    if (sec !== this._sec || armed !== this._armed) { this._sec = sec; this._armed = armed; if (!armed) this.stopArmed = 0; this.layout(); this.draw(); }
  }

  get previewRect() { return [10, 30, 192, 108]; }

  layout() {
    const W = this.canvas.width, H = this.canvas.height, els = [];
    if (this.preview) this.preview.visible = this.page === 'main';
    if (this.page === 'videos') { this.layoutVideos(W, H, els); this.elements = els; return; }
    const [px, py, pw, ph] = this.previewRect;
    if (this.preview) {   // the preview plane sits over its spot on the canvas
      this.preview.position.set((px + pw / 2) / W - 0.5, 0.5 - (py + ph / 2) / H, 0.002);
      this.preview.scale.set(pw / W, ph / H, 1);
    }
    const rx = 212, rw = W - 10 - rx;
    els.push({ id: 'mode:selfie', label: 'Selfie', color: GREY, rect: [rx, 40, rw, 20] });
    els.push({ id: 'mode:first', label: 'First person', color: GREY, rect: [rx, 63, rw, 20] });
    const fov = cam.fov[cam.mode];
    els.push({ id: 'fov-', label: '−', color: GREY, rect: [rx, 98, 24, 20], disabled: fov <= FOV_MIN });
    els.push({ id: 'fov+', label: '+', color: GREY, rect: [rx + rw - 24, 98, 24, 20], disabled: fov >= FOV_MAX });
    if (cam.mode === 'selfie') els.push({ id: 'place', label: this.tool?.anchor ? 'Follow me' : 'Stay here', icon: this.tool?.anchor ? 'person' : 'pin', color: GREY, rect: [rx, 122, rw, 18] });
    if (cam.recording) {
      const armed = this.stopArmed && performance.now() - this.stopArmed < 3000;
      els.push({ id: 'stop', label: armed ? 'Tap again to stop' : 'Stop', icon: 'stop', color: armed ? tone(RED, 0.15) : RED, rect: [px, 148, 142, 28] });
    } else els.push({ id: 'record', label: 'Record', icon: 'dot', color: mix(RED, PALETTE.slate, 0.15), rect: [px, 148, 142, 28] });
    els.push({ id: 'mic', label: cam.mic ? 'Mic' : 'Mic', icon: 'mic', color: cam.mic ? tone(GREY, 0.16) : GREY, rect: [px + 146, 148, 46, 28], micOn: cam.mic });
    const n = cam.videos?.length || 0;
    els.push({ id: 'videos', label: n ? `Videos  ${n}` : 'Videos', icon: 'film', color: GREY, rect: [rx, 148, rw, 28] });
    els.push({ id: 'close', label: 'Close', icon: 'close', color: GREY, rect: [rx, 184, rw, 22] });
    this.elements = els;
  }

  layoutVideos(W, H, els) {
    const list = cam.videos || [], per = 4, pages = Math.max(1, Math.ceil(list.length / per));
    this.listPage = Math.min(this.listPage, pages - 1);
    this.pages = pages;
    els.push({ id: 'back', label: 'Camera', icon: 'back', color: GREY, rect: [10, 8, 70, 18] });
    list.slice(this.listPage * per, this.listPage * per + per).forEach((v, i) => {
      const y = 34 + i * 36;
      els.push({ id: 'row:' + v.id, video: v, button: false, rect: [10, y, W - 20, 32] });
      els.push({ id: 'del:' + v.id, label: this.delArmed === v.id ? 'Sure?' : '', icon: this.delArmed === v.id ? null : 'trash', color: mix(RED, PALETTE.slate, this.delArmed === v.id ? 0.1 : 0.55), rect: [W - 16 - 34, y + 6, 34, 20] });
      els.push({ id: 'save:' + v.id, label: 'Download', color: GREY, rect: [W - 16 - 34 - 6 - 72, y + 6, 72, 20] });
    });
    els.push({ id: 'vprev', icon: 'back', color: GREY, rect: [W - 10 - 46, 184, 20, 22], disabled: this.listPage <= 0 });
    els.push({ id: 'vnext', icon: 'next', color: GREY, rect: [W - 10 - 22, 184, 20, 22], disabled: this.listPage >= pages - 1 });
  }

  drawContent(ctx, W, H) {
    if (this.page === 'videos') { this.drawVideos(ctx, W, H); return; }
    const [px, py, pw, ph] = this.previewRect;
    this.text('Camera', 10, 17, { size: 7.5, weight: 700 });
    if (cam.recording) {
      const t = clock((performance.now() - cam.t0) / 1000);
      ctx.beginPath(); ctx.arc(W - 10 - this.text(`Recording  ${t}`, W - 10, 17, { size: 4.6, weight: 700, align: 'right', color: '#ff8a8f' }) - 7, 17, 2.4, 0, Math.PI * 2);
      ctx.fillStyle = '#ff3344'; ctx.fill();
    } else this.text(this.tool?.player?.vr ? 'Left stick click opens this' : 'P opens this', W - 10, 17, { size: 4.2, weight: 500, align: 'right', color: LIGHT });
    // the preview's frame (the live view is drawn on top of it)
    this.box(px - 1, py - 1, pw + 2, ph + 2, { fill: '#000000', radius: 4 });
    this.caption('View', 212, 34);
    this.caption('Field of view', 212, 91);
    this.text(`${cam.fov[cam.mode]}°`, 212 + (W - 10 - 212) / 2, 108, { size: 5.6, weight: 700, align: 'center' });
    const tip = cam.mode === 'selfie' && this.tool?.player?.vr ? 'Grab the camera with a grip to hold it or move it' : 'Videos are kept on this device';
    const note = cam.note || tip;
    const good = /^(Downloaded|Saved)/.test(cam.note);
    this.text(note, 10, 195, { size: 4.2, weight: 500, color: good ? '#5fe0a0' : cam.note ? '#f2b36b' : LIGHT, maxWidth: 192 });
    for (const e of this.elements) {
      const on = e.id === 'mode:' + cam.mode;
      this.drawButton(e, { disabled: e.disabled, color: on ? tone(GREY, 0.16) : e.color });
      if (on || (e.id === 'mic' && e.micOn)) { const [x, y, w, h] = e.rect; ctx.fillStyle = this.accent; roundRect(ctx, x + w * 0.3, y + h - 2.6, w * 0.4, 1.6, 0.8); ctx.fill(); }
      if (e.id === 'mic' && !e.micOn) { const [x, y, w, h] = e.rect; ctx.strokeStyle = '#ff8a8f'; ctx.lineWidth = 1.4; ctx.beginPath(); ctx.moveTo(x + w * 0.22, y + h * 0.25); ctx.lineTo(x + w * 0.78, y + h * 0.75); ctx.stroke(); }
    }
  }

  drawVideos(ctx, W, H) {
    this.text('Videos', W / 2, 17, { size: 7, weight: 700, align: 'center' });
    const list = cam.videos;
    if (!list) this.text('Loading…', W / 2, 100, { size: 5, align: 'center', color: LIGHT });
    else if (!list.length) {
      this.text('No videos yet', W / 2, 92, { size: 6, weight: 700, align: 'center' });
      this.text('Press Record on the camera to make one.', W / 2, 106, { size: 4.4, weight: 500, align: 'center', color: LIGHT });
    }
    for (const e of this.elements) {
      if (e.video) {
        const [x, y, w, h] = e.rect, v = e.video;
        this.box(x, y, w, h, { fill: PALETTE.slate, radius: 6 });
        const d = new Date(v.created);
        const when = d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
        this.text(when, x + 10, y + 11, { size: 5, weight: 700 });
        const bits = [v.duration ? clock(v.duration) : '', v.size ? mb(v.size) : '', v.saved ? 'downloaded' : '', v.recovered ? 'recovered' : ''].filter(Boolean);
        this.text(bits.join('  ·  '), x + 10, y + 22, { size: 4, weight: 500, color: v.saved ? '#5fe0a0' : LIGHT, maxWidth: w - 130 });
        continue;
      }
      this.drawButton(e, { disabled: e.disabled });
    }
    if (list?.length) this.text(`${this.listPage + 1} / ${this.pages}`, W - 64, 195, { size: 4.2, weight: 500, align: 'right', color: LIGHT });
    const note = cam.note || 'Download a video to save it to this device\'s Downloads folder';
    this.text(note, 10, 195, { size: 4.2, weight: 500, color: /^Downloaded/.test(cam.note) ? '#5fe0a0' : cam.note ? '#f2b36b' : LIGHT, maxWidth: W - 90 });
  }

  onPress(e) {
    this.tool?.press(e.id, this);
  }
}
