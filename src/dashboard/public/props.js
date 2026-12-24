/**
 * Office furniture beyond the desks: server rack, plants, water cooler,
 * beanbags, a sleeping cat on empty stations, a floor lamp, the robot
 * vacuum, mugs and steam. All hand-pixelled: rects, sprites, iso faces and
 * ordered-dither shadows — no anti-aliased paths or blur glows.
 */
import {
  iso,
  isoBox,
  gyRect,
  gxRect,
  drawSprite,
  ditherEllipse,
  ditherPoly,
  pixelLine,
  pixelGlow,
  bayer,
  clamp,
  mix,
  rgba,
  mulberry32,
} from './pixel.js';

/** Flat dithered contact shadow on the floor. */
function floorShadow(ctx, cx, cy, rx, ry, strength = 0.45) {
  const bx = Math.round(cx);
  const by = Math.round(cy);
  ditherEllipse(ctx, bx, by, rx, ry, (x, y, r) => {
    if (r >= 1) return null;
    const th = bayer(x, y);
    return th < (1 - r) * strength ? 'rgba(5,8,18,0.55)' : null;
  });
}

/* ------------------------------------------------------------------ */
/* Back-wall server rack                                               */
/* ------------------------------------------------------------------ */

export function drawServerRack(ctx, time, gx, gy) {
  const t = time * 0.001;
  const faceY = gy + 0.85;

  // body: dark cabinet, face toward viewer (+gy)
  isoBox(ctx, gx, gy, 0.95, 0.85, 0, 50, { top: '#3a4d70', left: '#1a2742', right: '#111c32' });

  // crisp edge outline on the visible faces
  const e0 = iso(gx, faceY, 50);
  const e1 = iso(gx + 0.95, faceY, 50);
  const e2 = iso(gx + 0.95, faceY, 0);
  pixelLine(ctx, e0[0], e0[1], e1[0], e1[1], '#5a74a6', 1);
  pixelLine(ctx, e1[0], e1[1], e2[0], e2[1], '#22304e', 2);
  // top bevel
  pixelLine(ctx, e0[0], e0[1], iso(gx, gy, 50)[0], iso(gx, gy, 50)[1], '#557096', 1);

  // rack side accent strip on the +gx face
  gxRect(ctx, gx + 0.95, gy + 0.08, 0, 0.14, 8, 44, '#0e1a2e');
  gxRect(ctx, gx + 0.95, gy + 0.08, 0.04, 0.1, 10, 42, '#1f4a5c');

  // front face LED rows: panels via gyRect keep every edge on a hard pixel
  for (let row = 0; row < 11; row++) {
    const z = 6 + row * 4;
    gyRect(ctx, gx, faceY, 0.09, 0.86, z, z + 3, '#0a1222');
    for (let k = 0; k < 5; k++) {
      const on = Math.sin(t * (1.6 + row * 0.37) + k * 1.9 + row) > 0.15;
      const fresh = Math.sin(t * (5 + (row % 4) * 2) + k * 3.1) > 0.8;
      const col = fresh ? '#ffd166' : on ? (row % 3 === 0 ? '#39e0c0' : '#6fb8ff') : '#1c2b46';
      gyRect(ctx, gx, faceY, 0.16 + k * 0.13, 0.23 + k * 0.13, z + 1.2, z + 2.3, col);
    }
    gyRect(ctx, gx, faceY, 0.09, 0.86, z - 0.9, z - 0.55, row % 2 === 0 ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.28)');
  }

  // top vent slats
  for (let i = 0; i < 4; i++) {
    const a = iso(gx + 0.2 + i * 0.15, gy + 0.14, 50.5);
    const b = iso(gx + 0.2 + i * 0.15, gy + 0.6, 50.5);
    pixelLine(ctx, a[0], a[1], b[0], b[1], '#0d1628', 1);
  }

  // pixelated rack glow spilling onto the floor/wall
  const glow = iso(gx + 0.25, faceY, 26);
  const pulse = 0.16 + 0.05 * Math.sin(t * 2.2);
  pixelGlow(ctx, glow[0], glow[1], 18, '#39e0c0', pulse);
}

/* ------------------------------------------------------------------ */
/* Plants                                                              */
/* ------------------------------------------------------------------ */

const LEAF_SPRAY = [
  '.....X.X.....',
  '..X..XhX..X..',
  '.XXX.XhX.XXX.',
  '..XXXhXXXXX..',
  '...XXhXXhX...',
  '.X..XXXXX..X.',
  '.XX..XXX..XX.',
  '..X...X...X..',
];

const LEAF_SPRAY_SMALL = [
  '...X.X...',
  '.X.XhX.X.',
  '.XXXXXXX.',
  '..XXhXX..',
  '.X.XXX.X.',
  '...X.X...',
];

export function drawPlant(ctx, gx, gy, seed = 1, time = 0) {
  const [fx, fy] = iso(gx, gy);
  const x = Math.round(fx);
  const y = Math.round(fy);
  const rnd = mulberry32(seed * 977 + 13);
  const t = time * 0.001;
  const sway = Math.round(Math.sin(t * 1.3 + seed * 2.1) * 0.6);
  const swayB = Math.round(Math.sin(t * 1.1 + seed * 1.3 + 1) * 0.6);

  // contact shadow
  floorShadow(ctx, x, y + 1, 12, 4.5, 0.5);

  // chunky pixel planter: rim lip, body, shaded right side
  const pot = [
    // [x0, y0, w, h, colour]
    [x - 7, y - 12, 14, 3, '#4f2e20'],
    [x - 7, y - 12, 14, 1, '#c88460'],
    [x - 6, y - 9, 12, 9, '#8a5238'],
    [x - 6, y - 9, 4, 9, '#b06c48'],
    [x + 2, y - 9, 4, 9, '#5f3724'],
    [x - 3, y - 9, 2, 1, '#d09a74'],
    [x - 7, y - 3, 14, 1, 'rgba(0,0,0,0.28)'],
    [x - 6, y - 10, 12, 1, '#2a1810'],
  ];
  for (const [px, py, w, h, col] of pot) {
    ctx.fillStyle = col;
    ctx.fillRect(px, py, w, h);
  }

  // leaf sprays: three clumps at varying heights, seeded highlight pixels
  const colsA = { X: '#226b55', h: '#3fae80' };
  const colsB = { X: '#2f8f6a', h: '#7be0a4' };
  const colsC = { X: '#1c5a48', h: '#3fae80' };

  drawSprite(ctx, x - 6 + sway, y - 31, LEAF_SPRAY, colsB);
  drawSprite(ctx, x - 15 + swayB, y - 23, LEAF_SPRAY_SMALL, colsA);
  drawSprite(ctx, x + 6 + swayB, y - 22, LEAF_SPRAY_SMALL, colsC);
  drawSprite(ctx, x - 2 + sway, y - 19, LEAF_SPRAY_SMALL, colsA);

  // deterministic sparkle pixels so each plant has its own silhouette accents
  for (let i = 0; i < 4; i++) {
    const dx = Math.round((rnd() - 0.5) * 16);
    const dy = Math.round(rnd() * 16) - 28;
    ctx.fillStyle = rnd() > 0.45 ? '#9af0c0' : '#63d89b';
    ctx.fillRect(x + dx, y + dy, 1, 1);
  }
}

/* ------------------------------------------------------------------ */
/* Water cooler                                                        */
/* ------------------------------------------------------------------ */

export function drawWaterCooler(ctx, gx, gy, time = 0) {
  const [fx, fy] = iso(gx, gy);
  const bx = Math.round(fx);
  const by = Math.round(fy);
  const t = time * 0.001;

  floorShadow(ctx, bx, by, 10, 4, 0.45);

  const rect = (x, y, w, h, col) => {
    ctx.fillStyle = col;
    ctx.fillRect(bx + x, by + y, w, h);
  };

  // base cabinet: light left face, darker right band
  rect(-7, -22, 14, 22, '#d7deea');
  rect(-7, -22, 1, 22, '#f2f6fc');
  rect(2, -22, 5, 22, '#b4c0d4');
  rect(5, -22, 2, 22, '#8c9ab5');
  rect(-7, -22, 14, 1, '#ffffff');
  rect(-7, -2, 14, 2, '#7c8aa5');
  // drip tray grille
  rect(-4, -5, 8, 2, '#5f6e8c');
  rect(-3, -5, 1, 2, '#2c3a58');
  rect(0, -5, 1, 2, '#2c3a58');
  rect(2, -5, 1, 2, '#2c3a58');

  // tap panel
  rect(-5, -18, 9, 7, '#1b2740');
  rect(-5, -18, 9, 1, '#33466b');
  rect(-4, -16, 2, 3, '#39e0c0');
  rect(-4, -16, 2, 1, '#9af5e4');
  rect(0, -16, 2, 3, '#ff7aa8');
  rect(0, -16, 2, 1, '#ffc4dc');

  // bottle: clear blue water, hard highlight column, cap
  rect(-5, -40, 10, 18, '#5fb8e8');
  rect(-5, -40, 1, 18, '#3d8fc0');
  rect(-4, -40, 3, 18, '#8fd6f6');
  rect(-3, -39, 1, 14, '#d9f1ff');
  rect(2, -40, 3, 18, '#3d8fc0');
  rect(-3, -43, 6, 3, '#7fc8ee');
  rect(-3, -43, 6, 1, '#c4ecfa');
  rect(-2, -45, 4, 2, '#4fa6d6');
  rect(-1, -40, 2, 1, '#eaf8ff');

  // rising bubbles (two-frame pixel tick)
  const bub = [
    [-2, -34],
    [1, -30],
    [-1, -26],
  ];
  for (let i = 0; i < bub.length; i++) {
    const phase = (t * 0.6 + i * 0.37) % 1;
    const yy = Math.round(-24 - phase * 15);
    const xx = bub[i][0] + Math.round(Math.sin(phase * 6 + i) * 0.6);
    ctx.fillStyle = phase > 0.75 ? 'rgba(234,248,255,0.35)' : '#eaf8ff';
    ctx.fillRect(bx + xx, by + yy, 1, 1);
  }
}

/* ------------------------------------------------------------------ */
/* Beanbags + floor lamp (lounge)                                      */
/* ------------------------------------------------------------------ */

export function drawBeanbag(ctx, gx, gy, color, dark, time, seed = 0) {
  const [fx, fy] = iso(gx, gy);
  const bx = Math.round(fx);
  const by = Math.round(fy);
  const breathe = Math.sin(time * 0.0012 + seed * 1.7) > 0.55 ? 1 : 0;

  floorShadow(ctx, bx, by + 1, 16, 5.5, 0.55);

  // five-tone ramp with hue-shifted highlights
  const ramp = {
    deep: mix(dark, '#0b1024', 0.45),
    dark,
    base: color,
    light: mix(color, '#fff3d6', 0.28),
    hi: mix(color, '#fff6e0', 0.55),
  };
  const tones = [ramp.deep, ramp.dark, ramp.base, ramp.light, ramp.hi];
  const cy = by - 10 - breathe;
  const rx = 15;
  const ry = 11;

  ditherEllipse(ctx, bx, cy, rx, ry, (x, y) => {
    if (y > by - 2) return null;
    const lx = (x - bx) / rx;
    const ly = (y - cy) / ry;
    // light from top-left, falling off toward bottom-right
    let lit = clamp(0.62 - lx * 0.42 - ly * 0.6, 0, 0.999);
    // quantise to 5 tones with ordered dither at band edges
    const scaled = lit * (tones.length - 1);
    const idx = Math.floor(scaled);
    const f = scaled - idx;
    const th = bayer(x, y);
    const pick = Math.min(tones.length - 1, idx + (th < f ? 1 : 0));
    return tones[pick];
  });

  // flat base rows + seam dimple
  ctx.fillStyle = ramp.deep;
  ctx.fillRect(bx - 10, by - 3, 20, 2);
  ctx.fillStyle = rgba('#050814', 0.35);
  ctx.fillRect(bx - 8, by - 1, 16, 1);
  ctx.fillStyle = ramp.dark;
  ctx.fillRect(bx - 1, cy - 2, 2, 4);
  ctx.fillStyle = ramp.hi;
  ctx.fillRect(bx - 8, cy - 6, 4, 1);
  ctx.fillRect(bx - 5, cy - 7, 2, 1);
}

export function drawFloorLamp(ctx, gx, gy, time) {
  const [fx, fy] = iso(gx, gy);
  const bx = Math.round(fx);
  const by = Math.round(fy);
  const t = time * 0.001;
  const warm = 0.8 + 0.2 * Math.sin(t * 1.4);

  floorShadow(ctx, bx, by, 9, 3.5, 0.4);

  // dithered light cone onto the floor
  ditherPoly(
    ctx,
    [
      [bx - 8, by - 44],
      [bx + 8, by - 44],
      [bx + 23, by + 2],
      [bx - 23, by + 2],
    ],
    (x, y) => {
      const depth = (y - (by - 44)) / 46;
      const half = 8 + depth * 15;
      const dx = Math.abs(x - bx) / half;
      if (dx > 1) return null;
      const strength = (1 - depth * 0.55) * (1 - dx * 0.7) * 0.5 * warm;
      return bayer(x, y) < strength ? 'rgba(255,218,146,0.32)' : null;
    },
  );

  const rect = (x, y, w, h, col) => {
    ctx.fillStyle = col;
    ctx.fillRect(bx + x, by + y, w, h);
  };

  // base + pole
  rect(-7, -3, 14, 3, '#2a3650');
  rect(-7, -3, 14, 1, '#465a80');
  rect(-4, -5, 8, 2, '#394662');
  rect(-1, -42, 2, 37, '#394662');
  rect(-1, -42, 1, 37, '#5a719c');

  // shade: stepped trapezoid
  rect(-9, -54, 18, 2, '#e8963a');
  rect(-8, -52, 16, 4, '#ffd166');
  rect(-6, -48, 12, 4, '#ffd166');
  rect(-5, -48, 10, 3, '#fff2c8');
  rect(-5, -45, 10, 2, '#fffbe8');
  rect(-7, -44, 14, 2, '#e8963a');
  rect(-9, -54, 18, 1, '#ffbe6a');

  // warm pixel halo around the shade
  pixelGlow(ctx, bx, by - 47, 16, '#ffcf80', 0.24 * warm);
}

/* ------------------------------------------------------------------ */
/* Desk cat (empty stations)                                           */
/* ------------------------------------------------------------------ */

const CAT = [
  '.H.......H..',
  '.HH.....HH..',
  '.HhHHHHHHh..',
  '.HHHHHHHHH..',
  '.HHHEHHEHH..',
  '.HHHHHHHHH..',
  '..HHHHHHH...',
  '..HHHHHHHH..',
  '.HHHHHHHHHH.',
  '.HHHHHHHHHHH',
  '.HHHHHHHHHH.',
];
const CAT_TAIL = [
  '.......HH..',
  '......HH...',
  '......Hh...',
];

export function drawCat(ctx, x, y, time, seed = 0, bodyColor = '#3b4360', hi = '#5a658a') {
  const t = time * 0.001;
  const bx = Math.round(x);
  const by = Math.round(y);
  const breathe = Math.sin(t * 1.6 + seed) > 0.4 ? 1 : 0;

  ditherEllipse(ctx, bx, by + 1, 10, 3, (sx, sy, r) => {
    return r < 1 - bayer(sx, sy) * 0.4 ? 'rgba(6,10,22,0.35)' : null;
  });

  drawSprite(ctx, bx - 6, by - 12, CAT, {
    H: bodyColor,
    h: hi,
    E: '#ffd166',
  });
  // tail flick
  const flick = Math.sin(t * 2 + seed) > 0.55 ? 1 : 0;
  drawSprite(ctx, bx + 4, by - 5 - flick, CAT_TAIL, { H: bodyColor, h: hi });
  // ear twitch pixel
  ctx.fillStyle = bodyColor;
  ctx.fillRect(bx - 6, by - 14 - breathe, 1, 1);
}

/* ------------------------------------------------------------------ */
/* Robot vacuum                                                        */
/* ------------------------------------------------------------------ */

export function drawVacuum(ctx, time) {
  const t = time * 0.00022;
  // slow patrol loop around the open middle of the floor
  const gx = 5.5 + Math.cos(t) * 1.9;
  const gy = 7.15 + Math.sin(t * 1.3) * 1.25;
  const [fx, fy] = iso(gx, gy);
  const bx = Math.round(fx);
  const by = Math.round(fy);

  floorShadow(ctx, bx, by + 1, 9, 4.5, 0.5);

  // stacked pixel discs: dark bumper, body, top plate, centre cap
  ditherEllipse(ctx, bx, by - 2, 8, 4, () => '#2d3a58');
  ditherEllipse(ctx, bx, by - 3, 7, 3.2, (x, y) => {
    const lx = (x - bx) / 7;
    const ly = (y - (by - 3)) / 3.2;
    const lit = clamp(0.58 - lx * 0.35 - ly * 0.45, 0, 1);
    if (bayer(x, y) < lit * 0.55) return '#5c739e';
    return lit > 0.35 ? '#4a5c86' : '#35466c';
  });
  ditherEllipse(ctx, bx, by - 3, 3.2, 1.6, () => '#18223c');
  // bumper seam
  ctx.fillStyle = '#1a2540';
  ctx.fillRect(bx - 7, by - 1, 14, 1);
  // status LED
  const led = Math.sin(time * 0.004) > 0 ? '#39e0c0' : '#1f8f7e';
  ctx.fillStyle = led;
  ctx.fillRect(bx - 1, by - 5, 2, 1);
  // motion trail specks behind the vacuum
  ctx.fillStyle = 'rgba(180,210,255,0.16)';
  ctx.fillRect(bx + 7, by + 1, 1, 1);
  ctx.fillRect(bx + 9, by, 1, 1);
}

/* ------------------------------------------------------------------ */
/* Loose props                                                         */
/* ------------------------------------------------------------------ */

export function drawMug(ctx, x, y, color = '#ffd166') {
  const bx = Math.round(x);
  const by = Math.round(y);
  ctx.fillStyle = color;
  ctx.fillRect(bx, by, 4, 4);
  ctx.fillStyle = mix(color, '#fff3d6', 0.45);
  ctx.fillRect(bx, by, 1, 4);
  ctx.fillStyle = mix(color, '#141a36', 0.38);
  ctx.fillRect(bx + 3, by + 1, 1, 3);
  ctx.fillRect(bx + 4, by + 1, 1, 2);
  ctx.fillStyle = '#0a1122';
  ctx.fillRect(bx + 1, by, 2, 1);
}

export function drawPlantShelf(ctx) {
  // reserved hook for extra shelf decoration (currently drawn in room.js)
  void ctx;
}

/** steam wisps rising from a mug, snapped to two alpha levels */
export function drawSteam(ctx, x, y, time, seed = 0) {
  const t = time * 0.001;
  for (let i = 0; i < 3; i++) {
    const f = (t * 0.35 + i * 0.33 + seed * 0.17) % 1;
    const a = 1 - f;
    if (a < 0.22) continue;
    const px = Math.round(x + Math.sin(f * 6 + i + seed) * 2);
    const py = Math.round(y - f * 12);
    ctx.fillStyle = a > 0.55 ? 'rgba(230,240,255,0.38)' : 'rgba(230,240,255,0.2)';
    ctx.fillRect(px, py, 1, 2);
  }
}

export const officeProps = {
  drawServerRack,
  drawPlant,
  drawWaterCooler,
  drawBeanbag,
  drawFloorLamp,
  drawCat,
  drawVacuum,
  drawMug,
  drawSteam,
};

void clamp;
