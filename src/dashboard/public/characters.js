/**
 * Agent sprites: seated pixel workers for the office and the bigger
 * chibi bust used in the inspector portrait. Everything is drawn from
 * the deterministic `look` object produced by state.js.
 *
 * Sprite grid: 18 x 28, anchor bottom-centre. Head rows 0..10, neck 11,
 * torso 12..20. Seated legs are hidden behind the desk, so the lower rows
 * are lap/pants that the desk occludes anyway.
 */
import { drawSprite, mix, shade, ditherEllipse, pixelGlow, BAYER4, clamp } from './pixel.js';

/* ------------------------------------------------------------------ */
/* Hair styles: rows 0..3 (top of head) as 18-char rows                */
/* ------------------------------------------------------------------ */

const HAIR_TOPS = [
  // 0 — classic bob
  [
    '......HHHHHH......',
    '....HHHHHHHHHH....',
    '..HHHhhhhhHHHHHH..',
    '..HHHHHHHHHHHHHH..',
  ],
  // 1 — tousled / spiky
  [
    '..H..HHHHHH..H....',
    '..HHHHHHHHHHHHHH..',
    '..HHhhHHHHHHhhHH..',
    '..HHHHHHHHHHHHHH..',
  ],
  // 2 — bun on top
  [
    '.......HHHH.......',
    '......HHhhHH......',
    '....HHHHHHHHHH....',
    '..HHHHHHHHHHHHHH..',
  ],
  // 3 — long hair (side locks drawn separately)
  [
    '.....HHHHHHHH.....',
    '...HHHHHHHHHHHH...',
    '..HHHhhhhHHHHHHH..',
    '..HHHHHHHHHHHHHH..',
  ],
  // 4 — swept quiff
  [
    '....HHHHHHHHHH....',
    '..HHHHHHHHHHHHH...',
    '..HHhhhhHHHHHHHH..',
    '..HHHHHHHHHHHHHH..',
  ],
];

// Fringe row (head row 4) block, 10 chars across cols 4..13.
const FRINGE = [
  'HHHSSSSHHH',
  'HHHSSSSSSS',
  'HHHHHHHHHH',
  'HHSSSSSSHH',
  'HHHHSSSSSS',
];
// Optional second fringe row (head row 5 block) for styles that sweep lower.
const FRINGE2 = [null, null, null, null, 'HHSSSSSSSS'];

// How many head rows below the fringe keep hair on the sides (cols 2,3 and 14,15).
const SIDE_ROWS = [5, 3, 5, 8, 3];

function faceBlocks(look, frame, mouthColor) {
  const blink = frame.blink || frame.sleepy;
  const row4 = FRINGE[look.style % 5];
  const row5 = FRINGE2[look.style % 5] ?? 'SSSSSSSSSS';
  const eyesTop = blink ? 'SSSSSSSSSS' : 'SSWESSWESS';
  const eyesBottom = blink ? 'SSEESSEESS' : 'SSEESSEESS';
  return [
    row4,
    row5,
    eyesTop,
    eyesBottom,
    'sSSSSSSSSs',
    'sSSSMMSSSs',
    { chin: true, mouthColor },
  ];
}

function buildRows(look, frame) {
  const style = look.style % 5;
  const rows = [...HAIR_TOPS[style]];
  const sideCount = SIDE_ROWS[style];

  // Head rows 4..10
  const face = faceBlocks(look, frame, frame.mouthColor);
  for (let i = 0; i < 7; i++) {
    let block;
    if (i === 6) {
      rows.push('....sSSSSSSs....');
      continue;
    }
    block = face[i];
    const hasSides = i < sideCount;
    if (hasSides) {
      const sideHi = i === 0 && style !== 1 ? 'Hh' : 'HH';
      const sideHiR = i === 0 && style !== 1 ? 'hH' : 'HH';
      rows.push(`..${sideHi}${block}${sideHiR}..`);
    } else {
      rows.push(`....${block}....`);
    }
  }

  // Neck row 11 (long hair keeps its side locks over the shoulders)
  if (style === 3) rows.push('..HH...SSSS...HH..');
  else rows.push('.......SSSS.......');

  // Torso rows 12..20
  rows.push('...TTTTAAAATTTT...');
  rows.push('..TTTTTTTTTTTTTT..');
  rows.push('..tTTTTTTTTTTTTt..');
  rows.push('.tTTTTTTAATTTTTTt.');
  rows.push('.tTTTTTTTTTTTTTTt.');
  rows.push('..tTTTTTTTTTTTTt..');
  rows.push('...tTTTTTTTTTTt...');
  rows.push('...tTTTTTTTTTTt...');
  rows.push('..PPPPPPPPPPPPPP..');

  // Recolour mouth via a marker: swap the two M chars with the status colour.
  return rows.map((row) => row.replace(/MM/g, 'M'));
}

function agentColors(look, frame) {
  return {
    H: look.hair,
    h: look.hairHi,
    S: look.skin,
    s: mix(look.skin, '#5a2a3a', 0.24),
    T: look.shirt,
    t: mix(look.shirt, '#0f162c', 0.34),
    A: look.accent,
    P: '#2f3a5c',
    p: '#1e2742',
    E: '#10162a',
    W: '#f8fbff',
    G: '#0e1626',
    M: frame.mouthColor,
    B: '#070c18',
  };
}

export function statusMouth(status) {
  switch (status) {
    case 'failed':
      return '#ff5d73';
    case 'aborted':
      return '#c96a7a';
    case 'ok':
      return '#d96a7e';
    case 'skipped':
    case 'queued':
      return '#8a5a66';
    default:
      return '#a24e5c';
  }
}

const GLASSES_FRAME = [
  // relative to face block origin: cols are sprite cols, rows are sprite rows
  [5, 5], [6, 5], [7, 5], [8, 5],
  [5, 8], [6, 8], [7, 8], [8, 8],
  [5, 6], [5, 7],
  [8, 6], [8, 7],
  [9, 5], [10, 5], [11, 5], [12, 5],
  [9, 8], [10, 8], [11, 8], [12, 8],
  [9, 6], [9, 7],
  [12, 6], [12, 7],
];

const BUBBLE_GLYPHS = {
  ok: [
    '.......',
    '......G',
    '.....GG',
    'G...GG.',
    'GG.GG..',
    '.GGG...',
    '..G....',
  ],
  failed: [
    'RR...RR',
    '.RR.RR.',
    '..RRR..',
    '...R...',
    '..RRR..',
    '.RR.RR.',
    'RR...RR',
  ],
  aborted: [
    'RR...RR',
    '.RR.RR.',
    '..RRR..',
    '...R...',
    '..RRR..',
    '.RR.RR.',
    'RR...RR',
  ],
  skipped: [
    'ZZZZ...',
    '...Z...',
    '..Z....',
    '.Z.....',
    'ZZZZ...',
    '.......',
    '.......',
  ],
};

const BUBBLE_COLORS = {
  ok: { G: '#7be08a' },
  failed: { R: '#ff5d73' },
  aborted: { R: '#c96a7a' },
  skipped: { Z: '#8b9cc0' },
};

function drawBubble(ctx, bx, by, status, frame, time, seed) {
  const t = time * 0.001;
  const float = Math.round(Math.sin(t * 3 + seed) * 1.2);
  const x = bx;
  const y = by - 11 + float;
  const isOk = status === 'ok';
  const isBad = status === 'failed' || status === 'aborted';
  const color = isOk ? '#7be08a' : isBad ? (status === 'failed' ? '#ff5d73' : '#c96a7a') : status === 'retrying' ? '#ffd166' : '#8b9cc0';

  // dark backing + 1px frame + tail
  ctx.fillStyle = '#070c18';
  ctx.fillRect(x - 1, y - 1, 11, 9);
  ctx.fillStyle = color;
  ctx.fillRect(x, y, 9, 1);
  ctx.fillRect(x, y + 7, 9, 1);
  ctx.fillRect(x, y + 1, 1, 6);
  ctx.fillRect(x + 8, y + 1, 1, 6);
  ctx.fillStyle = '#0d1527';
  ctx.fillRect(x + 1, y + 1, 7, 6);
  // tail
  ctx.fillStyle = '#070c18';
  ctx.fillRect(x + 1, y + 8, 3, 1);
  ctx.fillRect(x + 1, y + 9, 2, 1);
  ctx.fillStyle = color;
  ctx.fillRect(x + 1, y + 8, 2, 1);

  if (status === 'retrying') {
    const orbit = [[3, 1], [5, 2], [5, 4], [3, 5], [1, 4], [1, 2]];
    const step = Math.floor(t * 8 + seed) % orbit.length;
    for (let i = 0; i < orbit.length; i++) {
      const [ox, oy] = orbit[i];
      const lead = i === step;
      const trail = i === (step + orbit.length - 1) % orbit.length;
      ctx.fillStyle = lead ? '#fff3c4' : trail ? '#ffd166' : '#7a5a1e';
      ctx.fillRect(x + 1 + ox, y + 1 + oy, 1, 1);
    }
  } else if (status === 'queued') {
    const dots = Math.floor(t * 2.5 + seed) % 4;
    ctx.fillStyle = '#7d8db3';
    for (let i = 0; i < 3; i++) if (i <= dots) ctx.fillRect(x + 2 + i * 2, y + 3, 1, 1);
  } else {
    const glyph = BUBBLE_GLYPHS[status];
    if (glyph) drawSprite(ctx, x + 1, y + 1, glyph, { ...BUBBLE_COLORS[status], ...{} });
  }
}

function isBlinking(t, seed) {
  const s = Math.sin(t * 1.9 + seed * 2.3) + Math.sin(t * 3.4 + seed);
  return s > 1.9;
}

/**
 * Draw a seated agent. `x, y` is the seat floor point (bottom centre of chair).
 * opts: { status, time, seed, typing }
 */
export function drawAgent(ctx, look, x, y, opts = {}) {
  const { status = 'working', time = 0, seed = 0, typing = true } = opts;
  const t = time * 0.001;
  const px = Math.round(x);
  const py = Math.round(y);

  const working = status === 'working' || status === 'retrying';
  const sleepy = status === 'skipped' || status === 'queued';
  const blink = sleepy || isBlinking(t, seed);

  const frame = {
    blink,
    sleepy,
    mouthColor: statusMouth(status),
  };

  const rows = buildRows(look, frame);
  const colors = agentColors(look, frame);
  const bob = working && Math.sin(t * 7.5 + seed * 1.7) > 0.72 ? -1 : 0;
  const ox = px - 9;
  const oy = py - 28 + bob;

  // contact shadow
  ditherEllipse(ctx, px, py - 1, 12, 4.5, (sx, sy, r) => {
    const th = (BAYER4[sy & 3][sx & 3] + 0.5) / 16;
    return r < 1 - th * 0.45 ? 'rgba(5,8,18,0.42)' : null;
  });

  drawSprite(ctx, ox, oy, rows, colors);

  // Glasses frame overlay
  if (look.glasses) {
    ctx.fillStyle = colors.G;
    for (const [cx, cy] of GLASSES_FRAME) ctx.fillRect(ox + cx, oy + cy, 1, 1);
    // temples back toward the ears
    ctx.fillRect(ox + 3, oy + 6, 2, 1);
    ctx.fillRect(ox + 13, oy + 6, 2, 1);
    if (!blink) {
      ctx.fillStyle = 'rgba(255,255,255,0.55)';
      ctx.fillRect(ox + 6, oy + 6, 1, 1);
      ctx.fillRect(ox + 10, oy + 6, 1, 1);
    }
  }

  // Headset ear cups + mic for working agents
  if (working) {
    ctx.fillStyle = '#0b1222';
    ctx.fillRect(ox + 1, oy + 6, 3, 4);
    ctx.fillRect(ox + 14, oy + 6, 3, 4);
    ctx.fillStyle = look.accent;
    ctx.fillRect(ox + 2, oy + 7, 2, 2);
    ctx.fillRect(ox + 14, oy + 7, 2, 2);
    // mic boom pixel near the jaw
    ctx.fillStyle = colors.s;
    ctx.fillRect(ox + 12, oy + 10, 1, 1);
  }

  // Hands: typing flicker or resting
  const skin = look.skin;
  const skinShade = mix(look.skin, '#5a2a3a', 0.3);
  const tick = typing && working ? Math.floor(t * 9 + seed * 5) % 2 : 0;
  const leftRise = tick === 0 ? 1 : 0;
  const rightRise = tick === 1 ? 1 : 0;
  const hand = (hx, rise) => {
    ctx.fillStyle = look.shirt;
    ctx.fillRect(ox + hx - 1, oy + 17 - rise, 3, 1);
    ctx.fillStyle = skin;
    ctx.fillRect(ox + hx, oy + 18 - rise, 2, 1);
    ctx.fillRect(ox + hx, oy + 19, 2, 1);
    ctx.fillStyle = skinShade;
    ctx.fillRect(ox + hx, oy + 20, 2, 1);
  };
  hand(2, leftRise);
  hand(14, rightRise);

  // Status bubble
  if (status !== 'working') {
    drawBubble(ctx, ox + 15, oy, status, frame, time, seed);
  }
}

/* ------------------------------------------------------------------ */
/* Inspector portrait: 22x22 grid blown up 4x to 88x88                 */
/* ------------------------------------------------------------------ */

export function drawAvatar(canvas, look, status = 'working') {
  const ctx = canvas.getContext('2d');
  const size = canvas.width;
  const grid = 22;
  const cell = size / grid; // 4px on the 88px canvas: integer cells, crisp pixels
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, size, size);

  const style = look.style % 5;
  const now = typeof performance !== 'undefined' ? performance.now() : 0;
  const blink = Math.sin(now * 0.0016) > 0.975;
  const working = status === 'working' || status === 'retrying';

  const px = (x, y, w = 1, h = 1, color) => {
    ctx.fillStyle = color;
    ctx.fillRect(Math.round(x * cell), Math.round(y * cell), Math.round(w * cell), Math.round(h * cell));
  };

  const H = look.hair;
  const h = look.hairHi;
  const S = look.skin;
  const s = mix(look.skin, '#5a2a3a', 0.24);
  const c = mix(look.skin, '#ff5d8a', 0.42);
  const T = look.shirt;
  const t = mix(look.shirt, '#0f162c', 0.34);
  const A = look.accent;
  const aHi = mix(look.accent, '#ffffff', 0.45);
  const EYE = '#10162a';
  const WHITE = '#f8fbff';

  // ---- backdrop: dithered accent diamond + bands -----------------------
  px(0, 0, 22, 22, '#0c1730');
  const band = mix('#0c1730', A, 0.12);
  const band2 = mix('#0c1730', A, 0.2);
  for (let y = 0; y < 22; y++) {
    for (let x = 0; x < 22; x++) {
      const dx = Math.abs(x - 10.5);
      const dy = Math.abs(y - 9.5);
      const d = dx + dy;
      if (d > 9 && d < 10) px(x, y, 1, 1, band2);
      else if (d > 7 && d < 8.2) px(x, y, 1, 1, band);
      else if (d < 3.2) px(x, y, 1, 1, band2);
    }
  }
  // corner sparkles
  px(2, 2, 1, 1, '#3f5a8c');
  px(19, 3, 1, 1, '#3f5a8c');
  px(3, 19, 1, 1, '#22345a');
  px(18, 19, 1, 1, '#22345a');
  // desk line at the bottom
  px(0, 21, 22, 1, '#070d1c');

  // ---- shoulders / shirt ----------------------------------------------
  px(4, 17, 14, 4, T);
  px(3, 18, 16, 3, T);
  px(2, 19, 18, 2, T);
  px(2, 19, 2, 2, t);
  px(18, 19, 2, 2, t);
  px(4, 21, 14, 1, t);
  // collar accent + zip
  px(8, 17, 6, 1, A);
  px(9, 18, 1, 1, A);
  px(12, 18, 1, 1, A);
  px(10, 19, 2, 1, aHi);
  px(10, 20, 2, 1, A);
  // shoulder highlight
  px(5, 17, 3, 1, mix(T, '#ffffff', 0.28));
  px(14, 17, 3, 1, mix(T, '#ffffff', 0.14));

  // ---- neck ------------------------------------------------------------
  px(9, 15, 4, 2, s);
  px(10, 15, 2, 2, S);

  // ---- head ------------------------------------------------------------
  px(5, 6, 12, 8, S); // main face block rows 6..13
  px(6, 5, 10, 1, S); // forehead
  px(6, 14, 10, 1, S);
  px(7, 15, 8, 1, S);
  px(8, 16, 6, 1, s); // chin shadow above neck? hidden by neck; fine
  // jaw shading
  px(6, 14, 1, 1, s);
  px(15, 14, 1, 1, s);
  px(7, 15, 1, 1, s);
  px(14, 15, 1, 1, s);
  // ears
  px(4, 10, 1, 3, S);
  px(17, 10, 1, 3, S);
  px(4, 12, 1, 1, s);
  px(17, 12, 1, 1, s);
  // face side shading
  px(5, 11, 1, 3, mix(S, s, 0.5));
  px(16, 11, 1, 3, mix(S, s, 0.5));

  // blush
  px(6, 12, 2, 1, c);
  px(14, 12, 2, 1, c);

  // nose
  px(10, 12, 1, 1, s);
  px(11, 13, 1, 1, mix(S, s, 0.6));

  // eyes (2 wide x 3 tall, rows 9..11)
  if (status === 'skipped' || status === 'queued' || blink) {
    px(7, 11, 2, 1, EYE);
    px(13, 11, 2, 1, EYE);
  } else {
    px(7, 9, 2, 3, EYE);
    px(13, 9, 2, 3, EYE);
    px(7, 9, 1, 1, WHITE);
    px(13, 9, 1, 1, WHITE);
    px(8, 11, 1, 1, '#3a4a80');
    px(14, 11, 1, 1, '#3a4a80');
  }
  // brows
  const brow = mix(H, '#000000', 0.25);
  px(6, 8, 3, 1, brow);
  px(13, 8, 3, 1, brow);

  // mouth
  if (status === 'ok') {
    px(9, 13, 5, 1, '#c95d6e');
    px(9, 13, 1, 1, '#a84a5c');
    px(13, 13, 1, 1, '#a84a5c');
    px(10, 14, 3, 1, '#c95d6e');
  } else if (status === 'failed') {
    px(10, 13, 3, 1, '#e04a62');
    px(10, 14, 3, 1, '#ff5d73');
  } else if (status === 'aborted') {
    px(10, 13, 3, 1, '#c96a7a');
  } else if (status === 'retrying') {
    px(10, 13, 3, 1, '#c95d6e');
    px(11, 14, 1, 1, '#c95d6e');
  } else if (status === 'skipped' || status === 'queued') {
    px(10, 13, 2, 1, '#8a4a56');
  } else {
    px(10, 13, 2, 1, '#a84a5c');
    px(11, 14, 1, 1, '#a84a5c');
  }

  // ---- hair by style ---------------------------------------------------
  // common cap
  px(8, 2, 6, 1, H);
  px(6, 3, 10, 1, H);
  px(5, 4, 12, 1, H);
  px(4, 5, 14, 2, H); // rows 5..6 full hairline
  // shine
  px(7, 3, 4, 1, h);
  px(5, 5, 3, 1, h);

  if (style === 0) {
    // bob: straight fringe + side panels to jaw
    px(4, 7, 3, 1, H);
    px(15, 7, 3, 1, H);
    px(5, 8, 1, 1, H);
    px(16, 8, 1, 1, H);
    px(4, 7, 2, 8, H);
    px(16, 7, 2, 8, H);
    px(4, 13, 2, 2, H);
    px(16, 13, 2, 2, H);
    px(4, 12, 1, 3, mix(H, '#000000', 0.2));
    px(17, 12, 1, 3, mix(H, '#000000', 0.2));
  } else if (style === 1) {
    // tousled: spikes
    px(5, 1, 2, 2, H);
    px(9, 0, 3, 2, H);
    px(14, 1, 2, 2, H);
    px(11, 1, 2, 1, h);
    px(4, 7, 2, 3, H);
    px(16, 7, 2, 3, H);
    px(5, 7, 2, 1, H);
    px(15, 7, 2, 1, H);
    // stray tufts
    px(5, 2, 1, 1, H);
    px(17, 2, 1, 1, H);
  } else if (style === 2) {
    // bun
    px(9, 0, 4, 1, H);
    px(8, 1, 6, 2, H);
    px(9, 0, 2, 1, h);
    px(10, 1, 1, 1, h);
    // straight fringe
    px(4, 7, 14, 1, H);
    px(4, 8, 2, 2, H);
    px(16, 8, 2, 2, H);
  } else if (style === 3) {
    // long: centre-part fringe, long side locks falling to shoulders
    px(5, 7, 3, 2, H);
    px(14, 7, 3, 2, H);
    px(4, 7, 2, 10, H);
    px(16, 7, 2, 10, H);
    px(4, 17, 2, 1, mix(H, '#000000', 0.15));
    px(16, 17, 2, 1, mix(H, '#000000', 0.15));
    px(4, 13, 1, 4, mix(H, '#000000', 0.18));
    px(17, 13, 1, 4, mix(H, '#000000', 0.18));
  } else {
    // quiff: swept upper volume + side-swept fringe
    px(7, 1, 7, 2, H);
    px(6, 2, 10, 1, H);
    px(8, 1, 3, 1, h);
    px(4, 7, 2, 4, H);
    px(16, 7, 2, 4, H);
    px(6, 7, 4, 2, H);
    px(10, 7, 1, 1, H);
  }

  // ---- glasses ---------------------------------------------------------
  if (look.glasses) {
    const F = '#0e1626';
    for (const [gx, gy, gw, gh] of [
      [6, 8, 4, 1], [6, 12, 4, 1], [6, 9, 1, 3], [9, 9, 1, 3],
      [12, 8, 4, 1], [12, 12, 4, 1], [12, 9, 1, 3], [15, 9, 1, 3],
      [10, 9, 2, 1], [4, 9, 2, 1], [16, 9, 2, 1],
    ]) {
      px(gx, gy, gw, gh, F);
    }
    if (!blink) {
      px(7, 9, 1, 1, 'rgba(255,255,255,0.65)');
      px(13, 9, 1, 1, 'rgba(255,255,255,0.65)');
    }
  }

  // ---- status accessories ----------------------------------------------
  if (working) {
    // headset: band over the hair + ear cups + mic arm
    px(8, 1, 6, 1, mix(A, '#000000', 0.25));
    px(5, 3, 1, 3, A);
    px(16, 3, 1, 3, A);
    px(3, 9, 2, 4, '#0e1626');
    px(4, 10, 1, 2, A);
    px(17, 9, 2, 4, '#0e1626');
    px(17, 10, 1, 2, A);
    px(15, 14, 1, 2, mix(A, '#000000', 0.2));
    px(14, 15, 2, 1, A);
  } else if (status === 'ok') {
    px(16, 2, 4, 4, '#101a2f');
    px(17, 3, 2, 2, '#7be08a');
    px(18, 4, 1, 1, '#7be08a');
    px(17, 4, 1, 1, '#c9f5d0');
  } else if (status === 'failed' || status === 'aborted') {
    px(16, 2, 4, 4, '#101a2f');
    px(17, 3, 1, 1, status === 'failed' ? '#ff5d73' : '#c96a7a');
    px(18, 4, 1, 1, status === 'failed' ? '#ff5d73' : '#c96a7a');
    px(18, 3, 1, 1, status === 'failed' ? '#ff5d73' : '#c96a7a');
    px(17, 4, 1, 1, status === 'failed' ? '#ff5d73' : '#c96a7a');
  } else if (status === 'retrying') {
    px(16, 2, 4, 4, '#101a2f');
    px(17, 3, 3, 2, '#ffd166');
    px(18, 3, 1, 1, '#fff3c4');
  } else if (status === 'skipped' || status === 'queued') {
    px(16, 2, 4, 4, '#101a2f');
    px(17, 3, 3, 2, '#6e7f9f');
  }

  // ---- pixelated corner vignette (ordered dither) -----------------------
  for (let y = 0; y < 22; y++) {
    for (let x = 0; x < 22; x++) {
      const dx = Math.abs(x - 10.5) / 11;
      const dy = Math.abs(y - 10.5) / 11;
      const d = Math.sqrt(dx * dx + dy * dy) / 1.35;
      if (d < 0.72) continue;
      const th = (BAYER4[y & 3][x & 3] + 0.5) / 16;
      const a = clamp((d - 0.72) / 0.5, 0, 1) * 0.7;
      if (a > th) px(x, y, 1, 1, `rgba(4,7,16,${(a * 0.8).toFixed(3)})`);
    }
  }
}

/* ------------------------------------------------------------------ */
/* 28x28 brand logo: a tiny teal-screened terminal with an agent face  */
/* ------------------------------------------------------------------ */

export function drawLogo(canvas) {
  const ctx = canvas.getContext('2d');
  const size = canvas.width;
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, size, size);
  const grid = 14;
  const cell = size / grid; // 2px cells at 28px: integer, crisp
  const px = (x, y, w, h, col) => {
    ctx.fillStyle = col;
    ctx.fillRect(Math.round(x * cell), Math.round(y * cell), Math.round(w * cell), Math.round(h * cell));
  };

  const D = '#16233f';
  const D2 = '#0c1529';
  const T = '#39e0c0';
  const Td = '#1f8f7e';
  const A = '#ffd166';
  const Ad = '#c98f3a';
  const E = '#141b2e';
  const P = '#ff7aa8';
  const W = '#f4f8ff';

  // monitor body
  px(2, 1, 10, 8, D);
  px(3, 2, 8, 6, Td);
  px(3, 2, 8, 1, T);
  px(3, 2, 1, 6, T);
  px(10, 2, 1, 6, T);
  px(4, 3, 6, 4, '#0f2b33');
  // agent face on the screen
  px(5, 3, 4, 1, A);
  px(4, 4, 6, 3, A);
  px(5, 4, 1, 1, E);
  px(8, 4, 1, 1, E);
  px(6, 5, 2, 1, '#e8963a');
  px(4, 6, 1, 1, P);
  px(9, 6, 1, 1, P);
  px(5, 7, 4, 1, Ad);
  // glint
  px(4, 3, 1, 1, T);
  px(9, 3, 1, 1, W);
  // stand
  px(6, 9, 2, 2, D);
  px(4, 11, 6, 1, D);
  // desk
  px(2, 12, 10, 1, A);
  px(3, 13, 8, 1, Ad);
  px(11, 12, 1, 2, D2);
  // tiny pink cursor pixel
  px(12, 4, 1, 1, P);
}
