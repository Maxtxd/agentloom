/**
 * Shared pixel/iso primitives for the Agent Office renderer.
 * Everything draws on a 640x340 buffer; the canvas is scaled with
 * nearest-neighbour sampling so every rect stays a crisp pixel block.
 *
 * Art rules for this file and its callers:
 *   - No anti-aliased canvas paths. Polygons go through `fillPoly` (scanline
 *     spans on integer rows), circles go through `ditherEllipse`/`pixelEllipse`,
 *     hairlines go through `pixelLine`. Nothing touches ctx.arc/ellipse/stroke
 *     on the world layer.
 *   - Gradients are ordered-dither bands (BAYER4), never smooth fills.
 *   - Walls are drawn in wall space via `wallRect` so they stay crisp too.
 */

export const VIEW_W = 640;
export const VIEW_H = 340;

export const HW = 20;
export const HH = 10;
export const GW = 11;
export const GH = 10;
export const WALL_H = 86;
export const OX = 360;
export const OY = 90;

export const TAU = Math.PI * 2;

/** 4x4 Bayer ordered-dither threshold matrix (values 0..15). */
export const BAYER4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

/** Normalised Bayer threshold in [0,1) for a screen pixel. */
export function bayer(x, y) {
  return (BAYER4[y & 3][x & 3] + 0.5) / 16;
}

export function iso(gx, gy, z = 0) {
  return [OX + (gx - gy) * HW, OY + (gx + gy) * HH - z];
}

export function wallPoint(side, u, v) {
  return side === 'left' ? [OX - u * HW, OY + u * HH - v] : [OX + u * HW, OY + u * HH - v];
}

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function rnd() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(value) {
  let hash = 0x811c9dc5;
  const text = String(value ?? 'agent');
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function hexToRgb(hex) {
  const clean = String(hex).replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const n = parseInt(full, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex([r, g, b]) {
  const to = (v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0');
  return `#${to(r)}${to(g)}${to(b)}`;
}

/** Multiply RGB by a factor (cheap shade). */
export function shade(hex, factor) {
  const [r, g, b] = hexToRgb(hex);
  return rgbToHex([r * factor, g * factor, b * factor]);
}

/** Linearly blend two hex colours, t in [0,1]. */
export function mix(hexA, hexB, t) {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  const k = clamp(t, 0, 1);
  return rgbToHex([a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k]);
}

/**
 * Hue-shifted ramp of four tones from a base colour: deep shadow, shadow,
 * base, highlight. Shadows drift toward indigo, highlights toward warm cream
 * (keeps ramps from going muddy grey like pure multiply does).
 */
export function ramp(hex) {
  return {
    deep: mix(hex, '#0b1024', 0.62),
    dark: mix(hex, '#141a36', 0.38),
    mid: hex,
    light: mix(hex, '#fff3d6', 0.32),
    hi: mix(hex, '#fff6e0', 0.62),
  };
}

export function rgba(hex, alpha) {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${alpha})`;
}

/**
 * Scanline-fill a polygon on integer pixels. Canvas path fills are anti-aliased
 * even with smoothing off, which turns diagonal iso edges into grey mush when
 * the 640x340 buffer is scaled up; drawing one-pixel spans keeps every edge
 * a hard pixel step. `fill` may be a colour or a CanvasGradient.
 */
export function fillPoly(ctx, pts, fill) {
  if (!pts || pts.length < 3) return;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [, y] of pts) {
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const y0 = Math.ceil(minY - 0.5);
  const y1 = Math.floor(maxY - 0.5);
  const prevStyle = ctx.fillStyle;
  ctx.fillStyle = fill;
  for (let y = y0; y <= y1; y++) {
    const sy = y + 0.5;
    const xs = [];
    for (let i = 0; i < pts.length; i++) {
      const [ax, ay] = pts[i];
      const [bx, by] = pts[(i + 1) % pts.length];
      if ((ay <= sy && by > sy) || (by <= sy && ay > sy)) {
        xs.push(ax + ((sy - ay) / (by - ay)) * (bx - ax));
      }
    }
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const xa = Math.round(xs[i]);
      const xb = Math.round(xs[i + 1]);
      if (xb > xa) ctx.fillRect(xa, y, xb - xa, 1);
    }
  }
  ctx.fillStyle = prevStyle;
}

/**
 * Scanline-fill a polygon where each pixel's colour comes from `colorFn(x, y)`.
 * Returning null/undefined leaves the pixel transparent, which is how ordered
 * dither fades, AO bands and pixelated glows are built.
 */
export function ditherPoly(ctx, pts, colorFn) {
  if (!pts || pts.length < 3) return;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [, y] of pts) {
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const y0 = Math.ceil(minY - 0.5);
  const y1 = Math.floor(maxY - 0.5);
  for (let y = y0; y <= y1; y++) {
    const sy = y + 0.5;
    const xs = [];
    for (let i = 0; i < pts.length; i++) {
      const [ax, ay] = pts[i];
      const [bx, by] = pts[(i + 1) % pts.length];
      if ((ay <= sy && by > sy) || (by <= sy && ay > sy)) {
        xs.push(ax + ((sy - ay) / (by - ay)) * (bx - ax));
      }
    }
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const xa = Math.round(xs[i]);
      const xb = Math.round(xs[i + 1]);
      let runStart = xa;
      let runColor = null;
      for (let x = xa; x < xb; x++) {
        const col = colorFn(x, y);
        if (col !== runColor) {
          if (runColor != null && x > runStart) {
            ctx.fillStyle = runColor;
            ctx.fillRect(runStart, y, x - runStart, 1);
          }
          runColor = col;
          runStart = x;
        }
      }
      if (runColor != null && xb > runStart) {
        ctx.fillStyle = runColor;
        ctx.fillRect(runStart, y, xb - runStart, 1);
      }
    }
  }
}

/**
 * Vertical ordered-dither gradient across a rect. `colors` are stepped top to
 * bottom; adjacent tones are mixed with a 4x4 Bayer threshold so the transition
 * reads as deliberate pixel dithering, never a smooth gradient.
 */
export function ditherGradientV(ctx, x0, y0, x1, y1, colors) {
  const last = colors.length - 1;
  if (last <= 0) {
    fillPoly(ctx, [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], colors[0]);
    return;
  }
  ditherPoly(
    ctx,
    [[x0, y0], [x1, y0], [x1, y1], [x0, y1]],
    (x, y) => {
      const t = clamp((y - y0) / Math.max(1, y1 - y0), 0, 1) * last;
      const i = Math.min(last - 1, Math.floor(t));
      const f = t - i;
      return f > bayer(x, y) ? colors[i + 1] : colors[i];
    },
  );
}

/**
 * Crisp filled ellipse on integer pixels. `fill` is a colour string or a
 * function (x, y, normDist) => colour | null, letting callers dither edges.
 */
export function ditherEllipse(ctx, cx, cy, rx, ry, fill) {
  const fn = typeof fill === 'function' ? fill : () => fill;
  const top = Math.ceil(cy - ry);
  const bottom = Math.floor(cy + ry);
  for (let y = top; y <= bottom; y++) {
    const dy = (y + 0.5 - cy) / ry;
    if (Math.abs(dy) >= 1) continue;
    const half = rx * Math.sqrt(1 - dy * dy);
    const xa = Math.round(cx - half);
    const xb = Math.round(cx + half);
    let runStart = xa;
    let runColor = null;
    for (let x = xa; x < xb; x++) {
      const dx = (x + 0.5 - cx) / rx;
      const r = Math.sqrt(dx * dx + dy * dy);
      const col = r <= 1 ? fn(x, y, r) : null;
      if (col !== runColor) {
        if (runColor != null && x > runStart) {
          ctx.fillStyle = runColor;
          ctx.fillRect(runStart, y, x - runStart, 1);
        }
        runColor = col;
        runStart = x;
      }
    }
    if (runColor != null && xb > runStart) {
      ctx.fillStyle = runColor;
      ctx.fillRect(runStart, y, xb - runStart, 1);
    }
  }
}

/** Solid pixel ellipse. */
export function pixelEllipse(ctx, cx, cy, rx, ry, fill) {
  ditherEllipse(ctx, cx, cy, rx, ry, fill);
}

/** Bresenham pixel line; width > 1 thickens by stamping neighbouring pixels. */
export function pixelLine(ctx, x0, y0, x1, y1, color, width = 1) {
  let ax = Math.round(x0);
  let ay = Math.round(y0);
  const bx = Math.round(x1);
  const by = Math.round(y1);
  const dx = Math.abs(bx - ax);
  const dy = -Math.abs(by - ay);
  const sx = ax < bx ? 1 : -1;
  const sy = ay < by ? 1 : -1;
  let err = dx + dy;
  const w = Math.max(1, Math.round(width));
  const off = Math.floor((w - 1) / 2);
  ctx.fillStyle = color;
  for (let guard = 0; guard < 10000; guard++) {
    ctx.fillRect(ax - off, ay - off, w, w);
    if (ax === bx && ay === by) break;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      ax += sx;
    }
    if (e2 <= dx) {
      err += dx;
      ay += sy;
    }
  }
}

/** Pixel run between two points, snapping both ends to integer pixels. */
export function pixelSpan(ctx, a, b, color, width = 1) {
  pixelLine(ctx, a[0], a[1], b[0], b[1], color, width);
}

export function strokePoly(ctx, pts, stroke, width = 1) {
  if (!pts || pts.length < 2) return;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    pixelLine(ctx, a[0], a[1], b[0], b[1], stroke, width);
  }
}

/** Draw a 3D box in iso space: visible left face (+gy), right face (+gx), and top. */
export function isoBox(ctx, gx, gy, w, d, z0, z1, pal) {
  const A1 = iso(gx, gy, z1);
  const B1 = iso(gx + w, gy, z1);
  const C1 = iso(gx + w, gy + d, z1);
  const D1 = iso(gx, gy + d, z1);
  const B0 = iso(gx + w, gy, z0);
  const C0 = iso(gx + w, gy + d, z0);
  const D0 = iso(gx, gy + d, z0);
  fillPoly(ctx, [D1, C1, C0, D0], pal.left);
  fillPoly(ctx, [B1, C1, C0, B0], pal.right);
  fillPoly(ctx, [A1, B1, C1, D1], pal.top);
}

/** Flat iso quad on a horizontal plane z. */
export function isoQuad(ctx, gx, gy, w, d, z, fill) {
  fillPoly(ctx, [iso(gx, gy, z), iso(gx + w, gy, z), iso(gx + w, gy + d, z), iso(gx, gy + d, z)], fill);
}

/**
 * Crisp vertical rectangle painted on a wall plane, in wall coordinates:
 * `u` runs along the wall (1 unit = one iso grid step, 20 px across), `v` is
 * height in screen pixels. Drawn in screen space through `fillPoly` so the
 * wall never gets anti-aliased edges.
 */
export function wallRect(ctx, side, u0, v0, u1, v1, fill) {
  fillPoly(
    ctx,
    [wallPoint(side, u0, v0), wallPoint(side, u1, v0), wallPoint(side, u1, v1), wallPoint(side, u0, v1)],
    fill,
  );
}

/** Crisp rectangle on a +gy face (constant y = gyFace), u measured from gx. */
export function gyRect(ctx, gx, gyFace, u0, u1, z0, z1, fill) {
  fillPoly(
    ctx,
    [
      iso(gx + u0, gyFace, z1),
      iso(gx + u1, gyFace, z1),
      iso(gx + u1, gyFace, z0),
      iso(gx + u0, gyFace, z0),
    ],
    fill,
  );
}

/** Crisp rectangle on a +gx face (constant x = gxFace), v measured from gy. */
export function gxRect(ctx, gxFace, gy, v0, v1, z0, z1, fill) {
  fillPoly(
    ctx,
    [
      iso(gxFace, gy + v0, z1),
      iso(gxFace, gy + v1, z1),
      iso(gxFace, gy + v1, z0),
      iso(gxFace, gy + v0, z0),
    ],
    fill,
  );
}

/** Draw an ASCII pixel sprite. Characters not present in `colors` are transparent. */
export function drawSprite(ctx, x, y, rows, colors) {
  const ox = Math.round(x);
  const oy = Math.round(y);
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    let c = 0;
    while (c < row.length) {
      const ch = row[c];
      const col = colors[ch];
      if (!col) {
        c++;
        continue;
      }
      let run = 1;
      while (c + run < row.length && row[c + run] === ch) run++;
      ctx.fillStyle = col;
      ctx.fillRect(ox + c, oy + r, run, 1);
      c += run;
    }
  }
}

/** Soft additive bloom (used sparingly for real light sources only). */
export function radialGlow(ctx, x, y, r, rgb, alpha) {
  if (alpha <= 0.002) return;
  const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
  grad.addColorStop(0, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha})`);
  grad.addColorStop(0.55, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha * 0.42})`);
  grad.addColorStop(1, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},0)`);
  ctx.fillStyle = grad;
  ctx.fillRect(x - r, y - r, r * 2, r * 2);
}

/**
 * Pixelated bloom: stamped 1px halo pixels around a point, thresholded with
 * Bayer dithering. Reads as pixel-art glow instead of a blurry halo.
 */
export function pixelGlow(ctx, x, y, r, hex, alpha = 0.5) {
  if (alpha <= 0.01) return;
  const cx = Math.round(x);
  const cy = Math.round(y);
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d > r || d === 0) continue;
      const fall = 1 - d / (r + 0.5);
      const th = bayer(cx + dx, cy + dy);
      if (fall * alpha > th * 0.62) {
        ctx.fillStyle = rgba(hex, clamp(alpha * fall * 1.15, 0.04, 0.85));
        ctx.fillRect(cx + dx, cy + dy, 1, 1);
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/* Workstation geometry                                                */
/* ------------------------------------------------------------------ */

export const FLOOR_SIZE = 6;

// Physical desk cells in the 2x3 grid, visited in a zig-zag so the first few
// agents on a floor land across the room instead of filling one row while the
// other row sits empty. Index in this list is the agent slot (desk 101..106).
const CELL_ORDER = [0, 4, 1, 5, 2, 3];

function buildStations() {
  const list = [];
  for (let i = 0; i < FLOOR_SIZE; i++) {
    const cell = CELL_ORDER[i];
    const col = cell % 3;
    const row = Math.floor(cell / 3);
    const gx = 1.55 + col * 3.2;
    const gy = 1.15 + row * 4.4;
    const w = 2.0;
    const d = 1.35;
    // Seated behind the desk (smaller gy) so the desk and monitor occlude the
    // lower body while the head stays clear above the screen.
    const seatGx = gx + 0.95;
    const seatGy = gy - 0.52;
    const seat = iso(seatGx, seatGy, 0);
    const mon = iso(gx + 1.0, gy + 0.28, 24);
    const keys = iso(gx + 1.01, gy + 0.99, 0);
    list.push({
      index: i,
      col,
      row,
      gx,
      gy,
      w,
      d,
      seatGx,
      seatGy,
      cx: Math.round(seat[0]),
      baseY: Math.round(seat[1]),
      depth: gx + gy + 1.7,
      mx: Math.round(mon[0]),
      my: Math.round(mon[1]),
      kx: Math.round(keys[0]),
      ky: Math.round(iso(gx + 1.01, gy + 0.99, 15.7)[1]),
    });
  }
  return list;
}

export const STATIONS = buildStations();
