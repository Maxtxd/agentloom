/**
 * The room: static cached isometric layer (floor, walls, windows, rug) plus
 * the ambient wall life drawn every frame (stars, neon, string lights, clock).
 *
 * Everything here is hard-pixel art: no ctx paths, no anti-aliased strokes,
 * no blur shadows. Sky gradients, light spills and glow halos are ordered
 * 4x4 Bayer dithers in a fixed palette.
 */
import {
  VIEW_W,
  VIEW_H,
  HW,
  HH,
  GW,
  GH,
  WALL_H,
  OX,
  OY,
  TAU,
  iso,
  wallPoint,
  mulberry32,
  fillPoly,
  ditherPoly,
  ditherEllipse,
  ditherGradientV,
  pixelLine,
  wallRect,
  bayer,
  clamp,
  rgba,
} from './pixel.js';

export const WINDOWS = [
  { side: 'left', u0: 0.9, u1: 3.1, v0: 29, v1: 73 },
  { side: 'left', u0: 4.1, u1: 6.3, v0: 29, v1: 73 },
  { side: 'right', u0: 0.9, u1: 3.1, v0: 29, v1: 73 },
  { side: 'right', u0: 3.8, u1: 6.0, v0: 29, v1: 73, moon: { u: 5.32, v: 66 } },
];

// Neon sign sits on the right wall above the bookshelf. The clock hangs on
// the left wall in the gap between the second window and the whiteboard.
const NEON = { side: 'right', u: 8.55, v: 56 };
const NEON_PLATE = { u0: 6.35, u1: 10.75, v0: 50, v1: 62 };
const CLOCK = { side: 'left', u: 6.72, v: 58.2 };

/* ------------------------------------------------------------------ */
/* Palette                                                             */
/* ------------------------------------------------------------------ */

const WOOD = ['#d79c64', '#cf9259', '#dda66f', '#c88a52', '#e2ad78', '#cc8f57'];
const WOOD_GRAIN_LIGHT = '#f2c894';
const WOOD_GRAIN_DARK = '#a66b3c';
const WOOD_SEAM = '#5c351c';
const WOOD_TRIM = '#6d4426';
const WOOD_TRIM_HI = '#8f5a34';

const WALL = {
  left: { base: '#222f52', stripe: '#26365b', fleck: '#33476f' },
  right: { base: '#1e2a48', stripe: '#223152', fleck: '#2d4066' },
};
const WAINSCOT = '#16213a';
const WAINSCOT_GROOVE = '#0f182c';
const WAINSCOT_HI = '#243656';
const RAIL = '#30456b';
const RAIL_HI = '#4d6899';
const RAIL_SH = '#1a2844';
const CROWN = '#2a3d61';
const CROWN_TOP = '#5574a4';
const BASEBOARD = '#0b1322';
const LED = '#2fd4b6';
const LED_HI = '#8ff5e2';

const SKY_BANDS = ['#08122c', '#0d1b40', '#142a56', '#2a2b64'];

/* ------------------------------------------------------------------ */
/* Wall-space helpers                                                  */
/* ------------------------------------------------------------------ */

/** Crisp wall-space rect. v is screen pixels up from the floor line. */
function wrect(g, side, u0, v0, u1, v1, fill) {
  wallRect(g, side, u0, v0, u1, v1, fill);
}

function wallCoords(side, x, y) {
  if (side === 'left') {
    const u = (OX - x) / HW;
    return [u, OY + u * HH - y];
  }
  const u = (x - OX) / HW;
  return [u, OY + u * HH - y];
}

/** Dithered wall-space rect; `fn(u, v, x, y)` returns a colour or null. */
function wdither(g, side, u0, v0, u1, v1, fn) {
  ditherPoly(
    g,
    [wallPoint(side, u0, v0), wallPoint(side, u1, v0), wallPoint(side, u1, v1), wallPoint(side, u0, v1)],
    (x, y) => {
      const [u, v] = wallCoords(side, x, y);
      return fn(u, v, x, y);
    },
  );
}

/** Crisp ellipse painted on the wall plane. */
function wallEllipse(g, side, cu, cv, ru, rv, fn) {
  wdither(g, side, cu - ru, cv - rv, cu + ru, cv + rv, (u, v) => {
    const du = (u - cu) / ru;
    const dv = (v - cv) / rv;
    const r = Math.sqrt(du * du + dv * dv);
    return r <= 1 ? fn(r, u, v) : null;
  });
}

function gridFromScreen(x, y) {
  const a = (x - OX) / HW;
  const b = (y - OY) / HH;
  return [(a + b) / 2, (b - a) / 2];
}

/* ------------------------------------------------------------------ */
/* Static layer                                                        */
/* ------------------------------------------------------------------ */

export function buildStaticLayer() {
  const canvas = document.createElement('canvas');
  canvas.width = VIEW_W;
  canvas.height = VIEW_H;
  const g = canvas.getContext('2d');
  g.imageSmoothingEnabled = false;

  drawBackdrop(g);
  drawUnderShadow(g);
  drawSlab(g);
  drawFloor(g);
  drawWallShadowBands(g);
  drawLoungeRug(g);
  drawWalls(g);
  return canvas;
}

function drawBackdrop(g) {
  ditherGradientV(g, 0, 0, VIEW_W, VIEW_H, ['#0c152c', '#0a1124', '#080d1a', '#070b16', '#060912']);

  // Dithered halo behind the diorama so the room reads as a lit stage.
  ditherEllipse(g, 360, 152, 300, 168, (x, y, r) => {
    if (r >= 1) return null;
    return bayer(x, y) < (1 - r) * 0.52 ? '#101d3a' : null;
  });

  const rnd = mulberry32(7);
  for (let i = 0; i < 95; i++) {
    const x = Math.floor(rnd() * VIEW_W);
    const y = Math.floor(rnd() * VIEW_H);
    const k = rnd();
    g.fillStyle = k > 0.84 ? '#9db4e0' : k > 0.5 ? '#5d7199' : '#2f4166';
    g.fillRect(x, y, k > 0.92 ? 2 : 1, 1);
  }
}

function drawUnderShadow(g) {
  ditherEllipse(g, 372, 322, 318, 44, (x, y, r) => {
    if (r >= 1) return null;
    return bayer(x, y) < (1 - r) * 0.86 ? '#04070f' : null;
  });
}

function drawSlab(g) {
  const B = iso(GW, 0, 0);
  const C = iso(GW, GH, 0);
  const D = iso(0, GH, 0);
  const T = 11;

  const face = (quad, base, dark) => {
    const ys = quad.map((p) => p[1]);
    const yMax = Math.max(...ys);
    ditherPoly(g, quad, (x, y) => {
      const d = yMax - y;
      if (d < 4 && bayer(x, y) < ((4 - d) / 4) * 0.85) return dark;
      return base;
    });
  };

  // right-front slab face (in shade, picks up a little neon)
  face([B, C, [C[0], C[1] + T], [B[0], B[1] + T]], '#1a2640', '#111b30');
  // left-front slab face (darkest)
  face([D, C, [C[0], C[1] + T], [D[0], D[1] + T]], '#121b2f', '#0a1220');

  // seams and edge highlights, one pixel at a time
  pixelLine(g, B[0], B[1], C[0], C[1], '#2b3d60', 1);
  pixelLine(g, D[0], D[1], C[0], C[1], '#243352', 1);
  pixelLine(g, D[0], D[1] + T, C[0], C[1] + T, '#0a1120', 1);
  pixelLine(g, B[0], B[1] + T, C[0], C[1] + T, '#0a1120', 1);

  // chunky corner bevel
  const cxp = Math.round(C[0]);
  const cyp = Math.round(C[1]);
  g.fillStyle = '#31456c';
  g.fillRect(cxp - 1, cyp, 2, T);
  g.fillStyle = '#3e5788';
  g.fillRect(cxp - 1, cyp, 1, 2);
}

function drawFloor(g) {
  const rnd = mulberry32(1337);

  for (let gy = 0; gy < GH; gy++) {
    let gx = 0;
    while (gx < GW) {
      const len = Math.min(GW - gx, 2 + Math.floor(rnd() * 3));
      const color = WOOD[Math.floor(rnd() * WOOD.length)];
      fillPoly(g, [iso(gx, gy), iso(gx + len, gy), iso(gx + len, gy + 1), iso(gx, gy + 1)], color);

      // wood grain: short pixel dashes running along the plank
      const dashes = 2 + Math.floor(rnd() * 2);
      for (let k = 0; k < dashes; k++) {
        const u0 = gx + 0.2 + rnd() * Math.max(0.1, len - 0.8);
        const u1 = Math.min(gx + len - 0.12, u0 + 0.18 + rnd() * 0.4);
        const v = gy + 0.2 + rnd() * 0.6;
        const p0 = iso(u0, v);
        const p1 = iso(u1, v);
        const col = rnd() > 0.5 ? WOOD_GRAIN_LIGHT : WOOD_GRAIN_DARK;
        pixelLine(g, p0[0], p0[1], p1[0], p1[1], col, 1);
      }

      // plank end seam
      if (gx + len < GW) {
        const s0 = iso(gx + len, gy);
        const s1 = iso(gx + len, gy + 1);
        pixelLine(g, s0[0], s0[1], s1[0], s1[1], WOOD_SEAM, 1);
      }
      gx += len;
    }
  }

  // lane seams
  for (let gy = 0; gy <= GH; gy++) {
    const a = iso(0, gy);
    const b = iso(GW, gy);
    pixelLine(g, a[0], a[1], b[0], b[1], WOOD_SEAM, 1);
  }

  // border trim + inner highlight
  const perim = [iso(0, 0), iso(GW, 0), iso(GW, GH), iso(0, GH)];
  for (let i = 0; i < 4; i++) {
    const a = perim[i];
    const b = perim[(i + 1) % 4];
    pixelLine(g, a[0], a[1], b[0], b[1], WOOD_TRIM, 2);
  }
  const inner = [
    iso(0.08, 0.08),
    iso(GW - 0.08, 0.08),
    iso(GW - 0.08, GH - 0.08),
    iso(0.08, GH - 0.08),
  ];
  for (let i = 0; i < 4; i++) {
    const a = inner[i];
    const b = inner[(i + 1) % 4];
    pixelLine(g, a[0], a[1], b[0], b[1], WOOD_TRIM_HI, 1);
  }
}

function drawWallShadowBands(g) {
  // walls cast dithered occlusion onto the floor along both back edges
  const band = (pts, axis) => {
    ditherPoly(g, pts, (x, y) => {
      const [gx, gy] = gridFromScreen(x, y);
      const d = axis === 'gy' ? gy : gx;
      const strength = clamp(1 - d / 1.7, 0, 1);
      if (strength <= 0) return null;
      return bayer(x, y) < strength * 0.62 ? 'rgba(5,9,20,0.55)' : null;
    });
  };
  band([iso(0, 0), iso(GW, 0), iso(GW, 1.7), iso(0, 1.7)], 'gy');
  band([iso(0, 0), iso(1.7, 0), iso(1.7, GH), iso(0, GH)], 'gx');
}

function drawLoungeRug(g) {
  const c = iso(2.25, 8.75);
  const cx = Math.round(c[0]);
  const cy = Math.round(c[1]);
  const rx = 1.45 * HW * Math.SQRT2; // ~41 px
  const ry = 1.45 * HH * Math.SQRT2; // ~20.5 px

  const rings = [
    [1.0, '#22375f'],
    [0.925, '#2c8f88'],
    [0.83, '#293a6b'],
    [0.72, '#3b2f66'],
    [0.38, '#5b3f9c'],
    [0.232, '#39e0c0'],
    [0.092, '#ff7aa8'],
  ];

  // woven outer fringe: checker drop-off
  ditherEllipse(g, cx, cy, rx + 2, ry + 2, (x, y, r) => {
    if (r > 1) return null;
    const rr = r * (rx + 2) / rx;
    if (rr < 0.97) return null;
    return bayer(x, y) < 0.5 ? '#16244a' : null;
  });

  ditherEllipse(g, cx, cy, rx, ry, (x, y, r) => {
    const n = rings.length;
    let colour = rings[0][1];
    for (let i = 0; i < n; i++) {
      const edge = rings[i][0];
      if (r <= edge) {
        colour = rings[i][1];
        // one-pixel ordered dither on every ring boundary keeps bands woven
        const next = i + 1 < n ? rings[i + 1] : null;
        if (r > edge - 0.035) {
          const th = bayer(x, y);
          const f = (edge - r) / 0.035;
          if (th > f) colour = next ? next[1] : '#16244a';
        }
        return colour;
      }
    }
    return colour;
  });
}

function drawWalls(g) {
  drawWallSide(g, 'left');
  drawWallSide(g, 'right');
  // corner post where the two walls meet
  const top = iso(0, 0, WALL_H);
  const x = Math.round(top[0]);
  const y = Math.round(top[1]);
  g.fillStyle = '#0e172c';
  g.fillRect(x - 1, y, 2, WALL_H);
  g.fillStyle = '#3b5480';
  g.fillRect(x + 1, y, 1, WALL_H);
}

function drawWallSide(g, side) {
  const len = side === 'left' ? GH : GW;
  const pal = WALL[side];

  // base wallpaper field
  wrect(g, side, 0, 23.2, len, 81.8, pal.base);

  // broad vertical stripes (2u period) + tiny diamond damask flecks
  for (let u = 0; u < len; u += 2) {
    wrect(g, side, u, 23.2, u + 1, 81.8, pal.stripe);
  }
  for (let u = 0.55; u < len; u += 1.5) {
    for (let v = 31; v < 78; v += 14) {
      wrect(g, side, u - 0.04, v + 0.4, u + 0.04, v + 2.4, pal.fleck);
      wrect(g, side, u - 0.11, v + 1, u + 0.11, v + 1.8, pal.fleck);
    }
  }

  // wainscot panelling
  wrect(g, side, 0, 4.6, len, 20.5, WAINSCOT);
  for (let u = 0.95; u < len; u += 1.4) {
    wrect(g, side, u, 5.4, u + 0.06, 19.6, WAINSCOT_GROOVE);
    wrect(g, side, u + 0.06, 5.4, u + 0.11, 19.6, WAINSCOT_HI);
  }
  wrect(g, side, 0, 18.8, len, 19.5, WAINSCOT_GROOVE);
  wrect(g, side, 0, 19.5, len, 20.0, WAINSCOT_HI);

  // chair rail
  wrect(g, side, 0, 20.5, len, 21.1, RAIL_SH);
  wrect(g, side, 0, 21.1, len, 22.6, RAIL);
  wrect(g, side, 0, 22.6, len, 23.2, RAIL_HI);

  // baseboard + LED strip
  wrect(g, side, 0, 0, len, 3.2, BASEBOARD);
  wrect(g, side, 0, 3.2, len, 3.7, '#1c2a45');
  wrect(g, side, 0, 3.9, len, 4.9, LED);
  wrect(g, side, 0, 4.6, len, 4.9, LED_HI);

  // dithered LED spill onto the lower wainscot
  wdither(g, side, 0, 4.9, len, 10.5, (u, v) => {
    const f = 1 - (v - 4.9) / 5.6;
    if (f <= 0) return null;
    const th = bayer(Math.round(u * HW), Math.round(v));
    return th < f * 0.34 ? 'rgba(57,224,192,0.28)' : null;
  });

  // crown moulding
  wrect(g, side, 0, 81.8, len, 82.4, '#16223c');
  wrect(g, side, 0, 82.4, len, 85.2, CROWN);
  wrect(g, side, 0, 85.2, len, 86, CROWN_TOP);

  // windows
  WINDOWS.forEach((win, index) => {
    if (win.side === side) drawWindow(g, win, 101 + index * 37);
  });

  if (side === 'left') drawWhiteboard(g);
  if (side === 'right') drawWallShelf(g);
}

function drawWindow(g, win, seed) {
  const { u0, u1, v0, v1 } = win;
  const w = u1 - u0;
  const h = v1 - v0;

  // outer trim
  wrect(g, win.side, u0 - 0.34, v0 - 0.34, u1 + 0.34, v1 + 0.34, '#33486f');
  wrect(g, win.side, u0 - 0.34, v1 + 0.1, u1 + 0.34, v1 + 0.34, '#47608f');
  wrect(g, win.side, u0 - 0.34, v0 - 0.34, u1 + 0.34, v0 - 0.1, '#1c2b48');
  // inner frame
  wrect(g, win.side, u0 - 0.18, v0 - 0.18, u1 + 0.18, v1 + 0.18, '#0d1628');

  // night sky: ordered dither between four fixed blues
  wdither(g, win.side, u0, v0, u1, v1, (u, v) => {
    const t = clamp((v1 - v) / h, 0, 1) * (SKY_BANDS.length - 1);
    const i = Math.min(SKY_BANDS.length - 1, Math.floor(t));
    const f = t - i;
    const th = bayer(Math.round(u * HW), Math.round(v));
    return SKY_BANDS[Math.min(SKY_BANDS.length - 1, i + (th < f ? 1 : 0))];
  });

  // distant skyline
  const rnd = mulberry32(seed);
  let u = u0 + 0.04;
  while (u < u1 - 0.14) {
    const bw = Math.min(0.22 + rnd() * 0.26, u1 - 0.02 - u);
    if (bw < 0.12) break;
    const bh = 5 + rnd() * 11;
    const body = rnd() > 0.5 ? '#0a1531' : '#0e1b3c';
    wrect(g, win.side, u, v0, u + bw, v0 + bh, body);
    if (rnd() > 0.62) wrect(g, win.side, u + bw * 0.42, v0 + bh, u + bw * 0.42 + 0.05, v0 + bh + 2.4, body);
    const cols = Math.max(1, Math.floor(bw / 0.13));
    const rows = Math.max(1, Math.floor(bh / 3));
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (rnd() > 0.6) {
          const lit = rnd() > 0.35 ? '#ffd166' : '#6fb8ff';
          wrect(g, win.side, u + 0.045 + c * 0.13, v0 + 1.4 + r * 3, u + 0.095 + c * 0.13, v0 + 2.5 + r * 3, lit);
        }
      }
    }
    u += bw + 0.025;
  }

  // moon with craters
  if (win.moon) {
    const mu = win.moon.u;
    const mv = win.moon.v;
    wallEllipse(g, win.side, mu, mv, 0.3, 6.2, (r, pu, pv) => {
      const c1 = ((pu - (mu - 0.08)) / 0.07) ** 2 + ((pv - (mv + 1.8)) / 1.6) ** 2;
      const c2 = ((pu - (mu + 0.1)) / 0.09) ** 2 + ((pv - (mv - 2.2)) / 1.9) ** 2;
      if (c1 <= 1 || c2 <= 1) return '#d6c185';
      if (r > 0.86 && bayer(Math.round(pu * HW), Math.round(pv)) < 0.5) return '#d6c185';
      return '#f4e3ae';
    });
  }

  // mullions
  const mid = (u0 + u1) / 2;
  const vmid = v0 + h * 0.52;
  wrect(g, win.side, mid - 0.06, v0, mid + 0.06, v1, '#263453');
  wrect(g, win.side, mid - 0.06, v0, mid - 0.02, v1, '#3b4f78');
  wrect(g, win.side, u0, vmid - 0.6, u1, vmid + 0.6, '#263453');
  wrect(g, win.side, u0, vmid + 0.25, u1, vmid + 0.6, '#3b4f78');

  // glass shine strips (dithered, never smooth)
  wdither(g, win.side, u0 + 0.14, v0 + h * 0.3, u0 + 0.42, v1 - h * 0.2, (pu, pv) => {
    if (bayer(Math.round(pu * 20), Math.round(pv)) < 0.55) return 'rgba(160,205,255,0.10)';
    return null;
  });
  wdither(g, win.side, u0 + 0.56, v0 + h * 0.34, u0 + 0.66, v1 - h * 0.42, (pu, pv) => {
    if (bayer(Math.round(pu * 20), Math.round(pv)) < 0.45) return 'rgba(160,205,255,0.09)';
    return null;
  });
  // top inner shadow
  wdither(g, win.side, u0, v1 - 2.4, u1, v1, (pu, pv) => {
    const f = (pv - (v1 - 2.4)) / 2.4;
    return bayer(Math.round(pu * 20), Math.round(pv)) < (1 - f) * 0.7 ? 'rgba(4,8,18,0.5)' : null;
  });

  // sill
  wrect(g, win.side, u0 - 0.46, v0 - 1.9, u1 + 0.46, v0 - 1.2, '#1a2540');
  wrect(g, win.side, u0 - 0.46, v0 - 1.2, u1 + 0.46, v0 + 0.2, '#5a74a6');
  wrect(g, win.side, u0 - 0.46, v0 + 0.05, u1 + 0.46, v0 + 0.2, '#8fb0e0');
  void w;
}

function drawWhiteboard(g) {
  const side = 'left';
  const u0 = 7.3;
  const u1 = 9.7;
  const v0 = 27;
  const v1 = 62;
  const w = u1 - u0;

  // frame + board
  wrect(g, side, u0 - 0.22, v0 - 0.22, u1 + 0.22, v1 + 0.22, '#0f1830');
  wrect(g, side, u0 - 0.12, v0 - 0.12, u1 + 0.12, v1 + 0.12, '#9fb0cc');
  wrect(g, side, u0, v0, u1, v1, '#e8eef8');
  wrect(g, side, u0, v0, u1, v0 + 2, '#ffffff');
  wrect(g, side, u0, v1 - 1.5, u1, v1, 'rgba(120,140,175,0.28)');

  // marker tray + pens
  wrect(g, side, u0 + 0.25, v0 - 1.15, u0 + 1.15, v0 - 0.6, '#6d7f9f');
  wrect(g, side, u0 + 0.32, v0 - 1.5, u0 + 0.46, v0 - 1.05, '#39e0c0');
  wrect(g, side, u0 + 0.55, v0 - 1.5, u0 + 0.69, v0 - 1.05, '#ff7aa8');

  // heading + subheading bars
  wrect(g, side, u0 + 0.16, v1 - 6.6, u0 + 0.16 + w * 0.5, v1 - 4.9, '#3f4f6e');
  wrect(g, side, u0 + 0.16, v1 - 9.2, u0 + 0.16 + w * 0.28, v1 - 8.0, '#ff7aa8');

  // bullets
  for (let i = 0; i < 3; i++) {
    const v = v1 - 15 - i * 4;
    wrect(g, side, u0 + 0.18, v, u0 + 0.28, v + 1.2, '#39b8a8');
    wrect(g, side, u0 + 0.36, v, u0 + 0.36 + w * (0.5 - i * 0.06), v + 1.1, '#5b6c8d');
  }

  // mini flow diagram
  const boxY = v0 + 4.5;
  const boxH = 6.5;
  const boxes = [
    [u0 + 0.18, 0.52, '#39b8a8'],
    [u0 + 1.02, 0.52, '#ffd166'],
    [u0 + 1.86, 0.52, '#ff8fb0'],
  ];
  for (const [bx, bw, col] of boxes) {
    wrect(g, side, bx, boxY, bx + bw, boxY + boxH, col);
    wrect(g, side, bx + 0.1, boxY + 2.2, bx + bw - 0.1, boxY + 4.2, '#e8eef8');
  }
  const arrowV = boxY + boxH / 2;
  const a0 = wallPoint(side, u0 + 0.72, arrowV);
  const a1 = wallPoint(side, u0 + 1.0, arrowV);
  const a2 = wallPoint(side, u0 + 1.56, arrowV);
  const a3 = wallPoint(side, u0 + 1.84, arrowV);
  pixelLine(g, a0[0], a0[1], a1[0], a1[1], '#5b6c8d', 1);
  pixelLine(g, a2[0], a2[1], a3[0], a3[1], '#5b6c8d', 1);

  // sticky notes
  sticky(g, u0 + 1.88, v1 - 11.5, '#ffd166', '#b98a2a');
  sticky(g, u0 + 1.94, v1 - 20, '#ff8fb0', '#b9587c');
  sticky(g, u0 + 0.16, v0 + 13.4, '#63e0cf', '#2f9b8c');
}

function sticky(g, u, v, fill, ink) {
  const side = 'left';
  wrect(g, side, u, v, u + 0.38, v + 5.2, fill);
  wrect(g, side, u + 0.02, v + 4.4, u + 0.36, v + 5.2, 'rgba(0,0,0,0.25)');
  wrect(g, side, u + 0.07, v + 2.6, u + 0.29, v + 3.5, ink);
  wrect(g, side, u + 0.07, v + 1.2, u + 0.23, v + 2.1, ink);
}

function drawWallShelf(g) {
  const side = 'right';
  const u0 = 7.5;
  const u1 = 10.35;
  const v = 35;

  // brackets
  wrect(g, side, u0 + 0.2, v - 3.2, u0 + 0.28, v, '#2a3348');
  wrect(g, side, u1 - 0.28, v - 3.2, u1 - 0.2, v, '#2a3348');
  // plank
  wrect(g, side, u0, v, u1, v + 1.7, '#5a3c2c');
  wrect(g, side, u0, v + 1.3, u1, v + 1.7, '#8a6044');

  // upright books
  const books = [
    [u0 + 0.18, 0.16, 7.5, '#39b8a8'],
    [u0 + 0.36, 0.14, 9.0, '#ff7aa8'],
    [u0 + 0.52, 0.18, 6.5, '#ffd166'],
    [u0 + 0.74, 0.13, 8.2, '#8a6cf0'],
  ];
  for (const [bu, bw, bh, col] of books) {
    wrect(g, side, bu, v + 1.7, bu + bw, v + 1.7 + bh, col);
    wrect(g, side, bu, v + 1.7 + bh - 1.4, bu + bw, v + 1.7 + bh - 0.7, 'rgba(255,255,255,0.3)');
  }

  // flat stack
  wrect(g, side, u0 + 1.05, v + 1.7, u0 + 1.57, v + 3.0, '#4c8ae8');
  wrect(g, side, u0 + 1.1, v + 3.0, u0 + 1.56, v + 4.3, '#e8963a');
  wrect(g, side, u0 + 1.04, v + 4.3, u0 + 1.58, v + 5.5, '#e85a8a');

  // little plant
  const pu = u1 - 0.62;
  wrect(g, side, pu, v + 1.7, pu + 0.34, v + 5.9, '#c96f4a');
  wrect(g, side, pu - 0.14, v + 5.3, pu + 0.48, v + 7.7, '#2f8f6a');
  wrect(g, side, pu - 0.02, v + 7.5, pu + 0.36, v + 9.7, '#2f8f6a');
  wrect(g, side, pu + 0.04, v + 6.3, pu + 0.2, v + 7.7, '#7be0a4');
}

/* ------------------------------------------------------------------ */
/* Ambient wall life (dynamic)                                         */
/* ------------------------------------------------------------------ */

export function createSkyLife() {
  const rnd = mulberry32(4242);
  const stars = [];
  WINDOWS.forEach((win, wi) => {
    for (let i = 0; i < 16; i++) {
      const mid = (win.u0 + win.u1) / 2;
      const leftPane = rnd() > 0.5;
      const u = leftPane
        ? win.u0 + 0.14 + rnd() * (mid - win.u0 - 0.26)
        : mid + 0.12 + rnd() * (win.u1 - mid - 0.24);
      const h = win.v1 - win.v0;
      const v = win.v0 + h * 0.6 + rnd() * (h * 0.34);
      stars.push({
        side: win.side,
        u,
        v,
        phase: rnd() * TAU,
        speed: 0.8 + rnd() * 1.8,
        big: rnd() > 0.8,
        gold: rnd() > 0.78,
        win: wi,
      });
    }
  });
  return { stars };
}

export function drawSkyLife(ctx, time, sky) {
  const t = time * 0.001;
  for (const s of sky.stars) {
    const wave = 0.5 + 0.5 * Math.sin(t * s.speed + s.phase);
    // snap twinkle to three brightness steps so every star is a hard pixel
    const level = wave > 0.72 ? 1 : wave > 0.42 ? 0.66 : wave > 0.16 ? 0.34 : 0;
    if (level <= 0) continue;
    const [x, y] = wallPoint(s.side, s.u, s.v);
    const px = Math.round(x);
    const py = Math.round(y);
    ctx.fillStyle = s.gold ? rgba('#ffe096', level) : rgba('#d2e6ff', level);
    ctx.fillRect(px, py, s.big ? 2 : 1, 1);
    if (s.big && level > 0.8) {
      ctx.fillStyle = rgba('#d2e6ff', 0.38);
      ctx.fillRect(px - 1, py + 1, 3, 1);
      ctx.fillRect(px, py - 1, 1, 3);
    }
  }

  // occasional shooting star inside the second left window
  const period = 6200;
  const p = (time % period) / period;
  if (p < 0.085) {
    const f = p / 0.085;
    const w = WINDOWS[1];
    const su = w.u0 + 0.2 + f * (w.u1 - w.u0 - 0.6);
    const sv = w.v1 - 6 - f * 10;
    const fade = 1 - f * 0.7;
    for (let k = 0; k < 4; k++) {
      const [x, y] = wallPoint(w.side, su - k * 0.09, sv + k * 1.5);
      ctx.fillStyle = rgba('#dcf0ff', fade * (1 - k * 0.22));
      ctx.fillRect(Math.round(x), Math.round(y), k === 0 ? 2 : 1, k === 0 ? 2 : 1);
    }
  }
}

/* 5x7 pixel font for the neon sign — all we need is A G E N T L O M */
const NEON_FONT = {
  A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  G: ['.###.', '#...#', '#....', '#.###', '#...#', '#...#', '.###.'],
  E: ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
  N: ['#...#', '##..#', '#.#.#', '#..##', '#...#', '#...#', '#...#'],
  T: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
  L: ['#....', '#....', '#....', '#....', '#....', '#....', '#####'],
  O: ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  M: ['#...#', '##.##', '#.#.#', '#.#.#', '#...#', '#...#', '#...#'],
};

export function drawNeon(ctx, time) {
  const side = NEON.side;
  const t = time * 0.001;
  const pulse = 0.5 + 0.5 * Math.sin(time * 0.0024);
  const flickerFrame = Math.sin(time * 0.041) > 0.985;

  wrect(ctx, side, NEON_PLATE.u0, NEON_PLATE.v0, NEON_PLATE.u1, NEON_PLATE.v1, '#0d1a2e');
  wrect(ctx, side, NEON_PLATE.u0, NEON_PLATE.v0, NEON_PLATE.u1, NEON_PLATE.v0 + 0.8, '#081120');
  wrect(ctx, side, NEON_PLATE.u0, NEON_PLATE.v1 - 0.8, NEON_PLATE.u1, NEON_PLATE.v1, '#1a2f4c');
  // corner bolts
  for (const bu of [NEON_PLATE.u0 + 0.14, NEON_PLATE.u1 - 0.2]) {
    wrect(ctx, side, bu, NEON_PLATE.v0 + 1.2, bu + 0.06, NEON_PLATE.v0 + 2.2, '#2b4568');
    wrect(ctx, side, bu, NEON_PLATE.v1 - 2.2, bu + 0.06, NEON_PLATE.v1 - 1.2, '#2b4568');
  }

  // dithered teal halo around the plate (no blur, just stippled pixels)
  wdither(ctx, side, 5.5, 47.5, 11, 64.5, (u, v) => {
    const inside = u >= NEON_PLATE.u0 && u <= NEON_PLATE.u1 && v >= NEON_PLATE.v0 && v <= NEON_PLATE.v1;
    if (inside) return null;
    const dx = Math.max(NEON_PLATE.u0 - u, u - NEON_PLATE.u1, 0);
    const dy = Math.max(NEON_PLATE.v0 - v, v - NEON_PLATE.v1, 0);
    const d = Math.sqrt(dx * dx * 16 + dy * dy);
    if (d > 4.5) return null;
    const th = bayer(Math.round(u * HW), Math.round(v));
    return th < (1 - d / 4.5) * (0.3 + pulse * 0.15) ? 'rgba(57,224,192,0.42)' : null;
  });

  // tube pixels: 5x7 glyph scaled into wall space (u step 0.078 -> ~1.6px)
  const text = 'AGENTLOOM';
  const s = 0.078;
  const vTop = 60.2;
  const uStart = 6.5;
  for (let i = 0; i < text.length; i++) {
    const glyph = NEON_FONT[text[i]];
    if (!glyph) continue;
    const dimLetter = i % 4 === 2 ? flickerFrame : false;
    const tube = dimLetter ? '#2f8f8c' : '#39e0c0';
    const core = dimLetter ? '#7fb8b4' : '#eafffb';
    const uBase = uStart + i * 6 * s;
    for (let r = 0; r < 7; r++) {
      const row = glyph[r];
      const rowTop = vTop - r;
      for (let c = 0; c < 5; c++) {
        if (row[c] !== '#') continue;
        const u0 = uBase + c * s;
        // glass tube body
        wrect(ctx, side, u0 - s * 0.14, rowTop - 1.14, u0 + s * 1.14, rowTop + 0.14, tube);
        // bright core
        wrect(ctx, side, u0, rowTop - 1, u0 + s, rowTop, core);
      }
    }
    // stippled light spill below the letters onto the plate
    for (let k = 0; k < 4; k++) {
      const su = uBase + k * s * 1.3;
      if (bayer(Math.round(su * 20), k) < 0.45 + pulse * 0.2) {
        wrect(ctx, side, su, vTop - 9.2 - (k % 2), su + s, vTop - 8.2 - (k % 2), 'rgba(57,224,192,0.32)');
      }
    }
  }

  // pink underline bars
  const bars = [
    [6.55, 7.75],
    [9.35, 10.55],
    [8.12, 8.2],
    [8.32, 8.4],
  ];
  for (const [b0, b1] of bars) {
    wrect(ctx, side, b0, 51.0, b1, 52.2, '#ff7aa8');
    wrect(ctx, side, b0, 51.6, b1, 52.2, '#ffc4dc');
    // dimmer halo pixels under the bar
    if (pulse > 0.3) wrect(ctx, side, b0, 50.6, b1, 51.0, 'rgba(255,122,168,0.4)');
  }
}

export function drawStringLights(ctx, time) {
  const t = time * 0.001;
  const cols = ['#ffd166', '#39e0c0', '#ff7aa8', '#b18cff'];
  const runs = [
    { side: 'left', u0: 0.35, u1: 9.75, v: 80, sag: 6 },
    { side: 'right', u0: 0.35, u1: 10.65, v: 81, sag: 5 },
  ];
  for (const run of runs) {
    const samples = 26;
    const pts = [];
    for (let i = 0; i <= samples; i++) {
      const f = i / samples;
      const u = run.u0 + (run.u1 - run.u0) * f;
      const v = run.v - Math.sin(f * Math.PI) * run.sag;
      pts.push(wallPoint(run.side, u, v));
    }
    // wire: a single pixel line between samples
    for (let i = 0; i < samples; i++) {
      pixelLine(ctx, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], '#080d1c', 1);
    }

    for (let i = 2; i < samples - 1; i += 2) {
      const [x, y] = pts[i];
      const px = Math.round(x);
      const py = Math.round(y);
      const col = cols[(i / 2) % cols.length];
      const glow = 0.5 + 0.5 * Math.sin(t * 2.4 + i * 0.9);
      // crisp bulb body + hot core
      ctx.fillStyle = col;
      ctx.fillRect(px - 1, py + 1, 2, 2);
      ctx.fillStyle = '#fff6d8';
      ctx.fillRect(px, py + 1, 1, 1);
      // dotted halo in two brightness steps
      const haloA = glow > 0.62 ? 0.4 : glow > 0.3 ? 0.24 : 0;
      if (haloA > 0) {
        ctx.fillStyle = rgba(col, haloA);
        ctx.fillRect(px - 2, py + 1, 1, 1);
        ctx.fillRect(px + 2, py + 1, 1, 1);
        ctx.fillRect(px - 1, py + 3, 1, 1);
        ctx.fillRect(px, py + 3, 1, 1);
        ctx.fillRect(px + 1, py, 1, 1);
      }
    }
  }
}

export function drawClock(ctx) {
  const side = CLOCK.side;
  const { u: cu, v: cv } = CLOCK;
  const ru = 0.34;
  const rv = 7.6;

  // frame rim (offset down one pixel for a chunky rim shadow)
  wallEllipse(ctx, side, cu, cv - 1, ru, rv, () => '#0b1222');
  wallEllipse(ctx, side, cu, cv, ru, rv, (r) => {
    if (r > 0.9) return '#3b4c6e';
    if (r > 0.78) return '#d9c9a3';
    return '#0f1a30';
  });

  // hour ticks
  const tick = (u, v, wu, hv) => wrect(ctx, side, u - wu, v, u + wu, v + hv, '#8ea0c4');
  tick(cu, cv + 4.1, 0.015, 1.4);
  tick(cu, cv - 5.4, 0.015, 1.4);
  wrect(ctx, side, cu - 4.5 / HW, cv - 0.02, cu - 3.4 / HW, cv + 0.02, '#8ea0c4');
  wrect(ctx, side, cu + 3.4 / HW, cv - 0.02, cu + 4.5 / HW, cv + 0.02, '#8ea0c4');

  const now = new Date();
  const sec = now.getSeconds() + now.getMilliseconds() / 1000;
  const min = now.getMinutes() + sec / 60;
  const hr = (now.getHours() % 12) + min / 60;

  const origin = wallPoint(side, cu, cv);
  const hand = (angle, len, color, width) => {
    const endU = cu + (Math.sin(angle) * len) / HW;
    const endV = cv + Math.cos(angle) * len;
    const end = wallPoint(side, endU, endV);
    pixelLine(ctx, origin[0], origin[1], end[0], end[1], color, width);
  };
  hand((hr / 12) * TAU, 3.2, '#e9effc', 2);
  hand((min / 60) * TAU, 4.6, '#e9effc', 1);
  hand((sec / 60) * TAU, 5.2, '#ff5d73', 1);

  const cx = Math.round(origin[0]);
  const cy = Math.round(origin[1]);
  ctx.fillStyle = '#ffd166';
  ctx.fillRect(cx - 1, cy - 1, 2, 2);
}

/** Coarse lighting positions shared with the lighting pass. */
export const NEON_LIGHT = (() => {
  const [x, y] = wallPoint(NEON.side, NEON.u, NEON.v);
  return { x, y };
})();

export { rgba };
