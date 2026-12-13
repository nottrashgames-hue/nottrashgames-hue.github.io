// The text used by in-game panels, name tags and HUDs: a clean sans-serif drawn on a canvas.
// (Named PixelFont for history: panels used to be pixel art. The API is unchanged.)
//
//   PixelFont.draw(ctx, 'Hello', x, y, { scale: 2, color: '#fff', align: 'center', weight: 600 });
//   PixelFont.measure('Hello', 2)          // width in canvas pixels
//   PixelFont.fit('Hello', maxW, maxH)     // the biggest scale that fits
//
// Sizes: scale 1 = capital letters 7 canvas pixels tall (scale can be fractional).

const CAP = 7;                 // capital height at scale 1, in canvas pixels
const CAP_RATIO = 0.71;        // capital height / font size for the fonts below
const FAMILY = '"Inter", "Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, Roboto, "Helvetica Neue", Arial, sans-serif';

const probe = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null;

function clean(text) {
  return String(text ?? '').replace(/⌫/g, '←');
}

function fontFor(scale, weight = 600) {
  return `${weight} ${(CAP * scale) / CAP_RATIO}px ${FAMILY}`;
}

export const PixelFont = {
  CAP,
  FAMILY,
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
