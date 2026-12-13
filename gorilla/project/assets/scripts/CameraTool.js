// Camera Tool: a video camera you can record the game with.
//
// Put it on the player (the entity with the GorillaPlayer). Open the camera panel with the left
// thumbstick click (VR) or P (desktop). Two views:
//   Selfie        - the camera floats in front of you, looking back at you (your whole body shows)
//   First person  - what you see, smoothed so it isn't shaky
// Each view has its own field of view (FOV). Record starts a video; press the thumbstick again and
// Stop to finish. The video downloads to this device (on a Quest: the headset's Downloads folder).
// A recording keeps going when the scene changes (leaving a map, opening the maker, and so on).
import * as THREE from 'three';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { Component } from '/gorilla/engine/Component.js';
import { TouchPanel, PALETTE, tone, mix, roundRect, drawIcon } from '/gorilla/engine/components/TouchPanel.js';

const VW = 1280, VH = 720, FPS = 30;
const MAX_SECONDS = 5 * 60;                 // long videos use up the headset's memory
const PREFS_KEY = 'canopy.camera';
const UP = new THREE.Vector3(0, 1, 0);
const FOV_MIN = 30, FOV_MAX = 120, FOV_STEP = 5;
const { red: RED, grey: GREY, light: LIGHT } = PALETTE;

const findComp = (scene, type) => { for (const e of scene.entities()) { const c = e.components.find((x) => x.typeName === type); if (c) return c; } return null; };
const findAll = (scene, type) => { const out = []; for (const e of scene.entities()) for (const c of e.components) if (c.typeName === type) out.push(c); return out; };
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

// ---------------------------------------------------------------- shared between scenes
// One camera and one recorder for the whole game, so a recording survives scene changes.
const cam = {
  mode: 'selfie',
  fov: { selfie: 70, first: 90 },
  recording: false,
  recorder: null,
  chunks: [],
  t0: 0,
  lastBlob: null,
  lastName: '',
  note: '',
  reading: false,
};
try { Object.assign(cam, JSON.parse(localStorage.getItem(PREFS_KEY) || '{}'), { recording: false }); } catch { /* ignore */ }
const savePrefs = () => { try { localStorage.setItem(PREFS_KEY, JSON.stringify({ mode: cam.mode, fov: cam.fov })); } catch { /* ignore */ } };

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

// Sounds made while recording also go into the video: anything connected to the game's audio
// output gets a second connection to the recorder.
function hookAudio() {
  if (AudioNode.prototype.connect.__camera) return;
  const connect = AudioNode.prototype.connect;
  const hooked = function (dest, ...rest) {
    const r = connect.call(this, dest, ...rest);
    const tap = dest && dest === this.context?.destination && this.context.__cameraTap;
    if (tap) { try { connect.call(this, tap); } catch { /* ignore */ } }
    return r;
  };
  hooked.__camera = true;
  AudioNode.prototype.connect = hooked;
}

function pickMime() {
  const types = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1.42E01F,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4',
    'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
  return types.find((t) => window.MediaRecorder?.isTypeSupported?.(t)) || '';
}

function stamp() {
  const d = new Date(), p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; a.style.display = 'none';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function startRecording(bitrate) {
  if (cam.recording) return true;
  if (!window.MediaRecorder || !cam.canvas.captureStream) { cam.note = "This browser can't record video"; return false; }
  const stream = cam.canvas.captureStream(FPS);
  const ac = window.canopyAudio;
  if (ac?.createMediaStreamDestination) {
    hookAudio();
    cam.tap = ac.createMediaStreamDestination();
    ac.__cameraTap = cam.tap;
    const track = cam.tap.stream.getAudioTracks()[0];
    if (track) stream.addTrack(track);
  }
  const mimeType = pickMime();
  try {
    cam.recorder = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), videoBitsPerSecond: bitrate * 1e6, audioBitsPerSecond: 128000 });
  } catch (err) { cam.note = `Couldn't start: ${err.message}`; return false; }
  cam.chunks = [];
  cam.mime = cam.recorder.mimeType || mimeType || 'video/webm';
  cam.recorder.ondataavailable = (e) => { if (e.data?.size) cam.chunks.push(e.data); };
  cam.recorder.onstop = () => {
    const blob = new Blob(cam.chunks, { type: cam.mime });
    cam.chunks = [];
    if (window.canopyAudio) window.canopyAudio.__cameraTap = null;
    cam.tap = null;
    if (!blob.size) { cam.note = 'Nothing was recorded'; cam.onChange?.(); return; }
    cam.lastBlob = blob;
    cam.lastName = `gorilla-${stamp()}.${cam.mime.includes('mp4') ? 'mp4' : 'webm'}`;
    download(blob, cam.lastName);
    cam.note = `Saved ${cam.lastName} to Downloads`;
    cam.onChange?.();
  };
  cam.recorder.start(1000);
  cam.recording = true;
  cam.t0 = performance.now();
  cam.note = '';
  return true;
}

function stopRecording() {
  if (!cam.recording) return;
  cam.recording = false;
  try { cam.recorder.stop(); } catch { /* ignore */ }
  cam.note = 'Saving…';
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
    // open / close the panel
    const gp = p.vr ? p.gripFor?.(0)?.userData.source?.gamepad : null;
    const stick = !!gp?.buttons?.[3]?.pressed;
    if ((stick && !this.stickWas) || (!p.vr && this.engine.input.getKeyDown(this.desktopKey))) this.togglePanel();
    this.stickWas = stick;
    if (cam.recording && (performance.now() - cam.t0) / 1000 >= MAX_SECONDS) { stopRecording(); cam.note = 'Stopped at 5 minutes'; }

    this.updateRecLight();
    this.body.visible = this.running && cam.mode === 'selfie';
    this.panel && this.placePanel();
    if (!this.running) { this.pos = null; return; }
    setupGpu();
    this.aim(dt);
    this.acc += dt;
    if (this.acc >= 1 / FPS - 0.002) { this.acc = Math.min(this.acc - 1 / FPS, 1 / FPS); this.shoot(); }
  }

  // where the camera is this frame
  aim(dt) {
    const p = this.player, s = this.scale;
    const head = p.headPosition();
    const hq = p.headQuat?.clone() || new THREE.Quaternion();
    let pos, quat;
    if (cam.mode === 'first') {
      pos = head; quat = hq;
    } else {
      const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(hq); fwd.y = 0;
      if (fwd.lengthSq() < 1e-4) fwd.set(0, 0, -1);
      fwd.normalize();
      pos = head.clone().addScaledVector(fwd, this.selfieDistance * s).addScaledVector(UP, 0.12 * s);
      const m = new THREE.Matrix4().lookAt(pos, head.clone().addScaledVector(UP, -0.05 * s), UP);
      quat = new THREE.Quaternion().setFromRotationMatrix(m);
    }
    if (!this.pos) { this.pos = pos.clone(); this.quat.copy(quat); }
    // follow smoothly (the selfie camera floats; first person just loses the shake)
    const kp = 1 - Math.exp(-dt * (cam.mode === 'first' ? 30 : 6));
    const kr = 1 - Math.exp(-dt * (cam.mode === 'first' ? 9 : 6));
    this.pos.lerp(pos, kp);
    this.quat.slerp(quat, kr);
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
    g.add(box, lens, glass, this.lamp);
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
    this.recMesh.position.set(vr ? 0.07 : 0.13, vr ? 0.07 : 0.075, -0.3);
    this.recMesh.visible = cam.recording;
    this.lamp.material.color.set(cam.recording && Math.floor(performance.now() / 500) % 2 === 0 ? 0xff3344 : 0x444444);
    if (!cam.recording) return;
    const text = clock((performance.now() - cam.t0) / 1000);
    if (text === this._recText) return;
    this._recText = text;
    const ctx = this.recCanvas.getContext('2d'), W = 256, H = 72;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(12,14,18,0.72)'; roundRect(ctx, 0, 0, W, H, H / 2); ctx.fill();
    ctx.beginPath(); ctx.arc(36, H / 2, 12, 0, Math.PI * 2); ctx.fillStyle = '#ff3344'; ctx.fill();
    ctx.fillStyle = '#eef0f3'; ctx.font = '700 34px "Inter","Segoe UI",system-ui,sans-serif'; ctx.textBaseline = 'middle';
    ctx.fillText(`REC ${text}`, 60, H / 2 + 1);
    this.recTex.needsUpdate = true;
    this.panel?.draw();
  }

  // ------------------------------------------------------------------ the panel
  togglePanel() {
    if (this.panel) { this.closePanel(); return; }
    const p = this.player, s = this.rigScale;
    const e = this.scene.createEntity('Camera Panel');
    const panel = e.addComponent(CameraPanel, { accent: PALETTE.yellow });
    panel.tool = this;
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

  press(id) {
    if (id === 'mode:selfie' || id === 'mode:first') { cam.mode = id.slice(5); this.pos = null; savePrefs(); }
    else if (id === 'fov-' || id === 'fov+') {
      cam.fov[cam.mode] = THREE.MathUtils.clamp(cam.fov[cam.mode] + (id === 'fov+' ? FOV_STEP : -FOV_STEP), FOV_MIN, FOV_MAX);
      savePrefs();
    }
    else if (id === 'record') {
      setupGpu();
      if (startRecording(this.videoBitrate)) setTimeout(() => this.closePanel(), 250);   // out of your way while you play
    }
    else if (id === 'stop') stopRecording();
    else if (id === 'again' && cam.lastBlob) { download(cam.lastBlob, cam.lastName); cam.note = `Saved ${cam.lastName} to Downloads`; }
    else if (id === 'close') this.closePanel();
  }

  onDetach() {
    this.closePanel();
    this.body?.removeFromParent();
    this.recMesh?.removeFromParent();
    this.recTex?.dispose();
    if (cam.onChange && this.panel === null) cam.onChange = null;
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
    this.tool = null;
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
    const sec = cam.recording ? Math.floor((performance.now() - cam.t0) / 1000) : -1;
    if (sec !== this._sec) { this._sec = sec; this.layout(); this.draw(); }
  }

  get previewRect() { return [10, 30, 192, 108]; }

  layout() {
    const W = this.canvas.width, H = this.canvas.height, els = [];
    const [px, py, pw, ph] = this.previewRect;
    // the preview plane sits over its spot on the canvas
    if (this.preview) {
      this.preview.position.set((px + pw / 2) / W - 0.5, 0.5 - (py + ph / 2) / H, 0.002);
      this.preview.scale.set(pw / W, ph / H, 1);
    }
    const rx = 212, rw = W - 10 - rx;
    els.push({ id: 'mode:selfie', label: 'Selfie', color: GREY, rect: [rx, 42, rw, 22] });
    els.push({ id: 'mode:first', label: 'First person', color: GREY, rect: [rx, 68, rw, 22] });
    const fov = cam.fov[cam.mode];
    els.push({ id: 'fov-', label: '−', color: GREY, rect: [rx, 112, 26, 22], disabled: fov <= FOV_MIN });
    els.push({ id: 'fov+', label: '+', color: GREY, rect: [rx + rw - 26, 112, 26, 22], disabled: fov >= FOV_MAX });
    if (cam.recording) els.push({ id: 'stop', label: 'Stop', icon: 'stop', color: RED, rect: [px, 150, pw, 30] });
    else els.push({ id: 'record', label: 'Record', icon: 'dot', color: mix(RED, PALETTE.slate, 0.15), rect: [px, 150, pw, 30] });
    els.push({ id: 'close', label: 'Close', icon: 'close', color: GREY, rect: [rx, 150, rw, 30] });
    if (cam.lastBlob && !cam.recording) els.push({ id: 'again', label: 'Save again', color: GREY, rect: [rx, 188, rw, 20] });
    this.elements = els;
  }

  drawContent(ctx, W, H) {
    const [px, py, pw, ph] = this.previewRect;
    this.text('Camera', 10, 17, { size: 7.5, weight: 700 });
    if (cam.recording) {
      const t = clock((performance.now() - cam.t0) / 1000);
      ctx.beginPath(); ctx.arc(W - 10 - this.text(`Recording  ${t}`, W - 10, 17, { size: 4.6, weight: 700, align: 'right', color: '#ff8a8f' }) - 7, 17, 2.4, 0, Math.PI * 2);
      ctx.fillStyle = '#ff3344'; ctx.fill();
    } else this.text(this.tool?.player?.vr ? 'Left stick click opens this' : 'P opens this', W - 10, 17, { size: 4.2, weight: 500, align: 'right', color: LIGHT });
    // the preview's frame (the live view is drawn on top of it)
    this.box(px - 1, py - 1, pw + 2, ph + 2, { fill: '#000000', radius: 4 });
    this.caption('View', 212, 36);
    this.caption('Field of view', 212, 104);
    const fov = cam.fov[cam.mode];
    this.text(`${fov}°`, 212 + (W - 10 - 212) / 2, 123, { size: 6, weight: 700, align: 'center' });
    const note = cam.note || 'Videos save to this device\'s Downloads folder';
    this.text(note, 10, 198, { size: 4.2, weight: 500, color: cam.note.startsWith('Saved') ? '#5fe0a0' : LIGHT, maxWidth: cam.lastBlob && !cam.recording ? 192 : W - 20 });
    for (const e of this.elements) {
      const on = e.id === 'mode:' + cam.mode;
      this.drawButton(e, { disabled: e.disabled, color: on ? tone(GREY, 0.16) : e.color });
      if (on) { const [x, y, w, h] = e.rect; ctx.fillStyle = this.accent; roundRect(ctx, x + w * 0.3, y + h - 2.6, w * 0.4, 1.6, 0.8); ctx.fill(); }
    }
  }

  onPress(e) {
    this.tool?.press(e.id);
    if (this.tool?.panel === this) { this.layout(); this.draw(); }
  }
}
