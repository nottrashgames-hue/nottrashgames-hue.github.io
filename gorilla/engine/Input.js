// Keyboard / mouse input, Unity-style: getKey (held), getKeyDown (this frame), getKeyUp.
// Keys use KeyboardEvent.code names: 'KeyW', 'Space', 'ShiftLeft', 'ArrowUp', ...
// Mouse buttons: 0 left, 1 middle, 2 right.

export class Input {
  constructor() {
    this.enabled = false;
    this.element = null;
    this.keys = new Set();
    this.keysDown = new Set();
    this.keysUp = new Set();
    this.buttons = new Set();
    this.buttonsDown = new Set();
    this.buttonsUp = new Set();
    this.mouseDelta = { x: 0, y: 0 };
    this.wheel = 0;
    this.lockOnClick = true;
    this._bound = false;
  }

  attach(element) {
    this.element = element;
    if (this._bound) return;
    this._bound = true;
    const typing = (e) => {
      const t = e.target;
      return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
    };
    window.addEventListener('keydown', (e) => {
      if (!this.enabled || typing(e)) return;
      if (!this.keys.has(e.code)) this.keysDown.add(e.code);
      this.keys.add(e.code);
      if (this.pointerLocked && (e.code === 'Space' || e.code.startsWith('Arrow'))) e.preventDefault();
    });
    window.addEventListener('keyup', (e) => {
      if (this.keys.delete(e.code)) this.keysUp.add(e.code);
    });
    window.addEventListener('blur', () => this.releaseAll());
    window.addEventListener('mousemove', (e) => {
      if (!this.enabled) return;
      if (this.pointerLocked || this.buttons.size) {
        this.mouseDelta.x += e.movementX;
        this.mouseDelta.y += e.movementY;
      }
    });
    element.addEventListener('mousedown', (e) => {
      if (!this.enabled) return;
      if (this.lockOnClick && !this.pointerLocked && !this.lockFailed) {
        element.requestPointerLock?.()?.catch?.(() => { this.lockFailed = true; });
        return; // the click that grabs the mouse is not a game click
      }
      this.buttons.add(e.button);
      this.buttonsDown.add(e.button);
      e.preventDefault();
    });
    window.addEventListener('mouseup', (e) => {
      if (this.buttons.delete(e.button)) this.buttonsUp.add(e.button);
    });
    element.addEventListener('wheel', (e) => {
      if (!this.enabled) return;
      this.wheel += Math.sign(e.deltaY);
      if (this.pointerLocked) e.preventDefault();
    }, { passive: false });
    element.addEventListener('contextmenu', (e) => { if (this.enabled) e.preventDefault(); });
    document.addEventListener('pointerlockchange', () => { if (!this.pointerLocked) this.releaseAll(); });
    // If the mouse can't be captured (some embedded views), clicks still count as game clicks.
    document.addEventListener('pointerlockerror', () => { this.lockFailed = true; });
  }

  get pointerLocked() { return !!this.element && document.pointerLockElement === this.element; }
  requestPointerLock() { this.element?.requestPointerLock?.(); }
  exitPointerLock() { if (this.pointerLocked) document.exitPointerLock(); }

  getKey(code) { return this.keys.has(code); }
  getKeyDown(code) { return this.keysDown.has(code); }
  getKeyUp(code) { return this.keysUp.has(code); }
  getMouseButton(b) { return this.buttons.has(b); }
  getMouseButtonDown(b) { return this.buttonsDown.has(b); }
  getMouseButtonUp(b) { return this.buttonsUp.has(b); }
  // -1..1 axis from two keys, e.g. axis('KeyS','KeyW')
  axis(neg, pos) { return (this.getKey(pos) ? 1 : 0) - (this.getKey(neg) ? 1 : 0); }

  releaseAll() {
    for (const k of this.keys) this.keysUp.add(k);
    for (const b of this.buttons) this.buttonsUp.add(b);
    this.keys.clear();
    this.buttons.clear();
  }

  endFrame() {
    this.keysDown.clear(); this.keysUp.clear();
    this.buttonsDown.clear(); this.buttonsUp.clear();
    this.mouseDelta.x = this.mouseDelta.y = 0;
    this.wheel = 0;
  }
}
