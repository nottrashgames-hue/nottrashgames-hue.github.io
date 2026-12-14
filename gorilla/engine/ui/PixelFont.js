// The text used by in-game panels, name tags and HUDs: Biscuit Crab (engine/ui/fonts), a chunky
// cartoon display font, drawn on a canvas. Until it has loaded, a system sans-serif stands in.
// (Named PixelFont for history: panels used to be pixel art. The API is unchanged.)
//
//   PixelFont.draw(ctx, 'Hello', x, y, { scale: 2, color: '#fff', align: 'center', weight: 600 });
//   PixelFont.measure('Hello', 2)          // width in canvas pixels
//   PixelFont.fit('Hello', maxW, maxH)     // the biggest scale that fits
//
// Sizes: scale 1 = capital letters 7 canvas pixels tall (scale can be fractional).

import { trackLoad } from '../Assets.js';

const CAP = 7;                 // capital height at scale 1, in canvas pixels
const FACE = 'Biscuit Crab';
const FAMILY = `"${FACE}", "Segoe UI", system-ui, -apple-system, Roboto, Arial, sans-serif`;
let capRatio = 0.71;           // capital height / font size (measured once the font has loaded)

const probe = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null;

// Load the font once for the whole page. Panels redraw when it arrives ('canopy-font').
export const fontReady = typeof FontFace === 'undefined' ? Promise.resolve(false) : trackLoad((async () => {
  try {
    const face = new FontFace(FACE, `url("${new URL('./fonts/BiscuitCrab.otf', import.meta.url).href}")`);
    await face.load();
    document.fonts.add(face);
    probe.font = `100px "${FACE}"`;
    const m = probe.measureText('H');
    if (m.actualBoundingBoxAscent > 20) capRatio = m.actualBoundingBoxAscent / 100;
    window.dispatchEvent(new Event('canopy-font'));
    return true;
  } catch (err) {
    console.warn('Font not loaded:', err.message);
    return false;
  }
})(), 'Loading fonts');

function clean(text) {
  return String(text ?? '').replace(/⌫/g, '←');
}

// Biscuit Crab has one weight; asking for bold would smear it, so weight only shapes the stand-in.
function fontFor(scale, weight = 600) {
  return `normal ${(CAP * scale) / capRatio}px ${FAMILY}`;
}

export const PixelFont = {
  CAP,
  FAMILY,
  FACE,
  font: fontFor,
  // width of text in canvas pixels at this scale
  measure(text, scale = 1, weight = 600) {
    if (!probe) return String(text ?? '').length * CAP * scale * 0.6;
    probe.font = fontFor(scale, weight);
    return probe.measureText(clean(text)).width;
  },
  // the biggest scale at which text fits in maxW x maxH (capitals only count for height)
  fit(text, maxW, maxH = Infinity, maxScale = 12, weight = 600) {
    const w = this.measure(text, 1, weight) || 1;
    return Math.max(0.5, Math.min(maxScale, maxW / w, maxH / CAP));
  },
  // cut text with '…' so it is at most maxW wide
  clip(text, maxW, scale = 1, weight = 600) {
    let t = clean(text);
    if (this.measure(t, scale, weight) <= maxW) return t;
    while (t.length > 1 && this.measure(t + '…', scale, weight) > maxW) t = t.slice(0, -1);
    return t.trimEnd() + '…';
  },
  // y is the middle of the capitals (baseline 'middle') or their top (baseline 'top')
  draw(ctx, text, x, y, { scale = 1, color = '#ffffff', align = 'left', baseline = 'middle', shadow = null, weight = 600, tracking = 0 } = {}) {
    const t = clean(text);
    const cap = CAP * scale;
    ctx.save();
    ctx.font = fontFor(scale, weight);
    ctx.textAlign = align;
    ctx.textBaseline = 'alphabetic';
    if ('letterSpacing' in ctx) ctx.letterSpacing = `${tracking}px`;
    if (shadow) { ctx.shadowColor = 'rgba(0,0,0,0.55)'; ctx.shadowBlur = Math.max(1, cap * 0.35); ctx.shadowOffsetY = cap * 0.08; }
    ctx.fillStyle = color;
    const base = baseline === 'top' ? y + cap : y + cap / 2;
    ctx.fillText(t, x, base);
    const w = ctx.measureText(t).width;
    ctx.restore();
    return w;
  },
};
