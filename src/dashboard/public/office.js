/**
 * OfficeScene — composes the static room, ambient wall life, props, desks,
 * seated agents, monitor screens, particles, and lighting into the 640x340
 * hard-pixel office buffer. Driven by the dashboard view model from state.js.
 *
 * Every shape is an integer-pixel rect, a scanline polygon, or a sprite.
 * There are no anti-aliased canvas paths, blur shadows or smooth gradients
 * anywhere in this renderer.
 */
import {
  VIEW_W,
  VIEW_H,
  TAU,
  iso,
  isoBox,
  isoQuad,
  gyRect,
  gxRect,
  STATIONS,
  fillPoly,
  pixelLine,
  ditherPoly,
  ditherEllipse,
  pixelGlow,
  bayer,
  mulberry32,
  hashString,
  rgba,
  clamp,
  mix,
} from './pixel.js';
import {
  buildStaticLayer,
  createSkyLife,
  drawSkyLife,
  drawNeon,
  drawStringLights,
  drawClock,
  NEON_LIGHT,
} from './room.js';
import { drawAgent, drawAvatar, drawLogo } from './characters.js';
import {
  drawServerRack,
  drawPlant,
  drawWaterCooler,
  drawBeanbag,
  drawFloorLamp,
  drawCat,
  drawVacuum,
} from './props.js';

export { drawAvatar, drawLogo, VIEW_W, VIEW_H };

const SCREEN = {
  working: { main: '#39e0c0', dark: '#0c3d38', text: '#b9fff2' },
  ok: { main: '#7be08a', dark: '#173f2a', text: '#c9f5d0' },
  failed: { main: '#ff5d73', dark: '#4a121e', text: '#ffc4cd' },
  aborted: { main: '#c96a7a', dark: '#3d1a24', text: '#f0c4cd' },
  retrying: { main: '#ffd166', dark: '#4a3810', text: '#ffeab5' },
  skipped: { main: '#6e7f9f', dark: '#1c2538', text: '#c0cce4' },
  queued: { main: '#52658f', dark: '#161f36', text: '#aebbd8' },
};

// Wood desk ramp: warm honey top, darker shaded edges and carcass.
const DESK_WOOD = { top: '#d79c64', left: '#8f5a37', right: '#7a4a2d' };
const DESK_EDGE = '#5e3721';
const DESK_TOP_HI = '#f0c690';
const DESK_GRAIN_DARK = '#bb8050';
const DESK_GRAIN_LIGHT = '#e7b884';

const CHAIR = {
  backHi: '#48608f',
  back: '#2b3b5e',
  backSh: '#1c2842',
  post: '#161f35',
  base: '#222f4d',
  foot: '#0e1526',
};

const PROPS = [
  { kind: 'rack', gx: 10.12, gy: 0.06, depth: 10.2 },
  { kind: 'cooler', gx: 10.32, gy: 4.35, depth: 14.9 },
  { kind: 'plant', gx: 0.62, gy: 9.25, seed: 1, depth: 9.9 },
  { kind: 'plant', gx: 5.05, gy: 9.35, seed: 2, depth: 14.45 },
  { kind: 'plant', gx: 10.35, gy: 9.15, seed: 3, depth: 19.6 },
  { kind: 'beanbag', gx: 1.55, gy: 8.85, color: '#ff7aa8', dark: '#a83d68', seed: 1, depth: 10.4 },
  { kind: 'beanbag', gx: 2.6, gy: 8.85, color: '#8a6cf0', dark: '#5038a8', seed: 2, depth: 11.5 },
  { kind: 'lamp', gx: 2.25, gy: 9.55, depth: 11.8 },
  { kind: 'beanbag', gx: 1.95, gy: 8.1, color: '#39b8a8', dark: '#1f6e66', seed: 3, depth: 10.05 },
];

function screenFor(status) {
  return SCREEN[status] ?? SCREEN.queued;
}

export class OfficeScene {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.ctx.imageSmoothingEnabled = false;
    this.staticLayer = buildStaticLayer();
    this.sky = createSkyLife();
    this.vignette = buildVignette();
    this.data = null;
    this.floor = 0;
    this.selected = null;
    this.selectedAgentId = null;
    this.seeds = new Map();
    this.pulses = [];
    this.toastPops = [];

    const rnd = mulberry32(2024);
    this.dust = [];
    for (let i = 0; i < 46; i++) {
      this.dust.push({
        x: rnd() * VIEW_W,
        y: 60 + rnd() * 260,
        vx: (rnd() - 0.5) * 3.2,
        vy: -1.2 - rnd() * 2.4,
        phase: rnd() * TAU,
        depth: 0.15 + rnd() * 0.5,
        gold: rnd() > 0.72,
      });
    }

    this.lastSnapCounts = new Map();
    this.lastTime = 0;
    this.typingBoost = new Map();
  }

  /** Feed the latest run state. `run` is the `run` object from /api/state. */
  setData(run) {
    this.data = run;
    this.seeds.clear();
    if (run?.agents) {
      for (const agent of run.agents) {
        this.seeds.set(agent.id, hashString(agent.id) % 1000);
      }
    }
  }

  setFloor(floor) {
    this.floor = Math.max(0, floor | 0);
  }

  setSelected(agentId) {
    this.selectedAgentId = agentId ?? null;
    this.selected = this.selectedAgentId;
  }

  /** View-space (640x340) anchor for the agent's name tag. */
  anchorFor(agentId) {
    const agents = this.agentsOnFloor();
    const slot = agents.findIndex((a) => a.id === agentId);
    if (slot < 0) return null;
    const station = STATIONS[slot % STATIONS.length];
    return {
      x: station.cx,
      y: station.baseY - 38,
      station,
    };
  }

  agentsOnFloor() {
    const start = this.floor * STATIONS.length;
    return (this.data?.agents ?? []).slice(start, start + STATIONS.length);
  }

  /** Spawn a sparkle pulse at an agent's station. */
  pulse(agentId, color = '#39e0c0') {
    const match = this.findAgentAnyFloor(agentId);
    if (!match) return;
    const station = STATIONS[match.slot % STATIONS.length];
    this.pulses.push({
      agentId,
      floor: match.floor,
      x: station.cx,
      y: station.baseY - 20,
      t0: performance.now(),
      color,
    });
    if (this.pulses.length > 32) this.pulses.shift();
  }

  findAgentAnyFloor(agentId) {
    const agents = this.data?.agents ?? [];
    const idx = agents.findIndex((a) => a.id === agentId);
    if (idx < 0) return null;
    return { floor: Math.floor(idx / STATIONS.length), slot: idx % STATIONS.length };
  }

  /**
   * Detect snapshot changes since last frame and emit pulses for the agent.
   * Returns the list of agents whose timelines grew (used for inspector flash).
   */
  syncFreshness(run) {
    const fresh = new Set();
    const agents = run?.agents ?? [];
    const seen = new Set();
    for (const agent of agents) {
      seen.add(agent.id);
      const count = agent.snapshots?.length ?? 0;
      const prev = this.lastSnapCounts.get(agent.id);
      if (prev !== undefined && count > prev) {
        fresh.add(agent.id);
        this.pulse(agent.id, agent.look?.accent ?? '#39e0c0');
      }
      this.lastSnapCounts.set(agent.id, count);
    }
    for (const key of [...this.lastSnapCounts.keys()]) {
      if (!seen.has(key)) this.lastSnapCounts.delete(key);
    }
    return fresh;
  }

  render(now = performance.now()) {
    const ctx = this.ctx;
    const time = now;
    ctx.imageSmoothingEnabled = false;

    // 1. static room layer
    ctx.drawImage(this.staticLayer, 0, 0);

    // 2. wall life
    drawSkyLife(ctx, time, this.sky);
    drawStringLights(ctx, time);
    drawNeon(ctx, time);
    drawClock(ctx);

    // 3. floor props behind everything (vacuum, plant shadows on floor)
    drawVacuum(ctx, time);

    // 4. depth-sorted world: props, agents, desks
    const drawables = [];
    for (const p of PROPS) {
      drawables.push({ depth: p.depth, draw: () => this.drawProp(ctx, p, time) });
    }
    const agents = this.agentsOnFloor();
    for (let i = 0; i < STATIONS.length; i++) {
      const station = STATIONS[i];
      const agent = agents[i] ?? null;
      if (agent) {
        const seed = this.seeds.get(agent.id) ?? i * 17;
        const selected = agent.id === this.selectedAgentId;
        drawables.push({
          depth: station.seatGx + station.seatGy + 0.05,
          draw: () => this.drawChair(ctx, station, agent, selected),
        });
        drawables.push({
          depth: station.seatGx + station.seatGy + 0.16,
          draw: () => {
            drawAgent(ctx, agent.look, station.cx, station.baseY, {
              status: agent.status,
              time,
              seed,
              typing: true,
            });
            if (selected) this.drawSelection(ctx, station, time);
          },
        });
      }
      drawables.push({
        depth: station.gx + station.gy + station.d + 0.02,
        draw: () => this.drawDesk(ctx, station, agent, time),
      });
    }
    drawables.sort((a, b) => a.depth - b.depth);
    for (const item of drawables) item.draw();

    // 5. monitor light spill + neon/lamp glow (pixel-stippled, never blurred)
    this.drawLighting(ctx, time, agents);

    // 6. dust motes
    this.drawDust(ctx, time);

    // 7. pulses
    this.drawPulses(ctx, time);

    // 8. vignette
    ctx.drawImage(this.vignette, 0, 0);

    this.lastTime = time;
  }

  /* ---------------------------------------------------------------- */

  drawProp(ctx, p, time) {
    switch (p.kind) {
      case 'rack':
        drawServerRack(ctx, time, p.gx, p.gy);
        break;
      case 'plant':
        drawPlant(ctx, p.gx, p.gy, p.seed, time);
        break;
      case 'cooler':
        drawWaterCooler(ctx, p.gx, p.gy, time);
        break;
      case 'beanbag':
        drawBeanbag(ctx, p.gx, p.gy, p.color, p.dark, time, p.seed);
        break;
      case 'lamp':
        drawFloorLamp(ctx, p.gx, p.gy, time);
        break;
      default:
        break;
    }
  }

  drawChair(ctx, station, agent, selected) {
    const cx = station.cx;
    const by = station.baseY;

    // contact shadow under the chair base
    ditherEllipse(ctx, cx, by + 1, 11, 3.4, (x, y, r) => {
      return r < 1 - bayer(x, y) * 0.45 ? 'rgba(5,8,18,0.45)' : null;
    });

    // backrest: rounded top corners via stepped rows
    const rect = (x, y, w, h, col) => {
      ctx.fillStyle = col;
      ctx.fillRect(cx + x, by + y, w, h);
    };
    rect(-8, -31, 16, 2, CHAIR.backHi);
    rect(-9, -29, 18, 16, CHAIR.backSh);
    rect(-8, -30, 16, 17, CHAIR.back);
    rect(-8, -30, 16, 1, CHAIR.backHi);
    rect(-8, -29, 1, 15, CHAIR.backSh);
    rect(-7, -27, 14, 3, CHAIR.backHi);
    rect(-7, -26, 14, 1, '#5a76a8');
    if (agent?.look) {
      const accent = selected ? '#39e0c0' : agent.look.accent;
      const accentLo = mix(accent, '#0f162c', 0.3);
      rect(-8, -15, 16, 1, accentLo);
      rect(-8, -14, 16, 1, accent);
    }
    // armrest nubs
    rect(-11, -19, 3, 2, CHAIR.backHi);
    rect(8, -19, 3, 2, CHAIR.backSh);

    // post + star base
    rect(-2, -12, 4, 10, CHAIR.post);
    rect(-1, -12, 1, 10, '#2c3b5c');
    rect(-8, -3, 16, 2, CHAIR.base);
    rect(-8, -3, 16, 1, '#33456b');
    rect(-9, -1, 3, 2, CHAIR.foot);
    rect(6, -1, 3, 2, CHAIR.foot);
  }

  drawSelection(ctx, station, time) {
    const t = time * 0.001;
    const pulse = 0.5 + 0.5 * Math.sin(t * 4);
    // floor ring around the workstation: two palette levels, no alpha ramp
    const pts = [
      iso(station.gx - 0.08, station.gy - 0.08),
      iso(station.gx + station.w + 0.08, station.gy - 0.08),
      iso(station.gx + station.w + 0.08, station.gy + station.d + 0.08),
      iso(station.gx - 0.08, station.gy + station.d + 0.08),
    ];
    const ringCol = pulse > 0.5 ? '#7ff5e1' : '#2fbfa8';
    for (let i = 0; i < 4; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % 4];
      pixelLine(ctx, a[0], a[1], b[0], b[1], ringCol, 2);
    }

    // bouncing chevron over the agent's head
    const cx = station.cx;
    const top = station.baseY - 46 - Math.round(pulse * 2);
    fillPoly(
      ctx,
      [
        [cx - 5, top],
        [cx + 5, top],
        [cx, top + 6],
      ],
      '#eafffb',
    );
    fillPoly(
      ctx,
      [
        [cx - 3, top + 1],
        [cx + 3, top + 1],
        [cx, top + 4],
      ],
      '#39e0c0',
    );
  }

  drawDesk(ctx, station, agent, time) {
    const { gx, gy, w, d } = station;
    const z = 12;
    const t = time * 0.001;

    // dithered contact shadow under the desk footprint
    const shadowPts = [
      iso(gx + 0.02, gy + 0.22),
      iso(gx + w + 0.12, gy + 0.22),
      iso(gx + w + 0.12, gy + d + 0.16),
      iso(gx + 0.02, gy + d + 0.16),
    ];
    ditherPoly(ctx, shadowPts, (x, y, pt) => {
      void pt;
      return bayer(x, y) < 0.7 ? 'rgba(6,10,22,0.4)' : null;
    });

    // desk carcass (legs + modesty panel shadow)
    isoBox(ctx, gx + 0.06, gy + 0.06, w - 0.12, d - 0.12, 0, z - 2, {
      top: DESK_EDGE,
      left: '#3b2416',
      right: '#2a1a10',
    });

    // drawer seams + handles on the +gy face of the carcass
    const frontY = gy + d - 0.06;
    const du0 = 0.18;
    const du1 = w - 0.3;
    gyRect(ctx, gx + 0.06, frontY, du0, du1, 6.3, 6.8, '#2a1810');
    gyRect(ctx, gx + 0.06, frontY, du0, du1, 3.2, 3.7, '#2a1810');
    gyRect(ctx, gx + 0.06, frontY, w * 0.42, w * 0.42 + 0.16, 7.9, 8.7, '#c98f5a');
    gyRect(ctx, gx + 0.06, frontY, w * 0.42, w * 0.42 + 0.16, 4.8, 5.6, '#c98f5a');

    // desk top slab
    isoBox(ctx, gx, gy, w, d, z - 2, z, DESK_WOOD);

    // top edge highlights + wood grain on the slab
    const a = iso(gx, gy, z);
    const b = iso(gx + w, gy, z);
    const c = iso(gx + w, gy + d, z);
    const dd = iso(gx, gy + d, z);
    pixelLine(ctx, dd[0], dd[1], a[0], a[1], DESK_TOP_HI, 1);
    pixelLine(ctx, a[0], a[1], b[0], b[1], DESK_TOP_HI, 1);
    pixelLine(ctx, b[0], b[1], c[0], c[1], '#a86c40', 1);
    pixelLine(ctx, dd[0], dd[1], c[0], c[1], '#8f5a37', 1);

    for (const [u0, u1, v] of [
      [0.2, 0.85, 0.32],
      [1.15, 1.75, 0.42],
      [0.35, 1.05, 1.0],
    ]) {
      const p0 = iso(gx + u0, gy + v, z);
      const p1 = iso(gx + u1, gy + v, z);
      pixelLine(ctx, p0[0], p0[1], p1[0], p1[1], u0 > 0.3 && u1 < 1 ? DESK_GRAIN_DARK : DESK_GRAIN_LIGHT, 1);
    }

    // mousepad
    isoQuad(ctx, gx + w - 0.62, gy + 0.5, 0.4, 0.3, z + 0.02, '#2a3550');

    // monitor stand first, then the monitor box so the panel overlaps it
    const mx = gx + w / 2;
    const my = gy + 0.28;
    const scr = screenFor(agent?.status ?? 'idle');
    const selected = agent?.id === this.selectedAgentId;
    const monHalf = 0.44;
    const monTop = z + 11.5;

    isoBox(ctx, mx - 0.12, my + 0.04, 0.24, 0.1, z, z + 0.6, {
      top: '#3b4b6d',
      left: '#232f49',
      right: '#1a243b',
    });

    isoBox(ctx, mx - monHalf, my, monHalf * 2, 0.16, z, monTop, {
      top: '#3a4d6e',
      left: '#0c1322',
      right: '#111a2c',
    });
    // bezel top highlight
    const bz = iso(mx - monHalf, my + 0.16, monTop);
    const bz2 = iso(mx + monHalf, my + 0.16, monTop);
    pixelLine(ctx, bz[0], bz[1], bz2[0], bz2[1], '#3e567c', 1);

    // screen face on the +gy face of the monitor
    const pad = 0.08;
    const sx0 = mx - monHalf + pad;
    const sx1 = mx + monHalf - pad;
    const sz0 = z + 1.1;
    const sz1 = monTop - 1.1;
    const faceY = my + 0.16;
    const sw = sx1 - sx0;
    const sh = sz1 - sz0;
    const idle = !agent;
    const screenFill = idle ? '#141e33' : scr.dark;
    gyRect(ctx, sx0, faceY, 0, sw, sz0, sz1, screenFill);

    const srect = (u0, u1, z0, z1, col) => gyRect(ctx, sx0, faceY, u0, u1, z0, z1, col);

    if (!idle) {
      if (agent.status === 'working' || agent.status === 'retrying') {
        // scrolling code lines: one-pixel bars in screen face space
        const speed = agent.status === 'working' ? 2 : 0.8;
        for (let row = 0; row < 6; row++) {
          const zRow = sz1 - 1.2 - row * 1.42;
          const indent = row % 3 === 0 ? 0.05 : 0.16;
          const len = 0.2 + ((hashString(`${agent.id}:${row}${Math.floor(t * speed + row * 0.5)}`) % 100) / 100) * 0.46;
          const du1 = Math.min(sw - 0.05, indent + len);
          const col = row === 0 ? scr.main : row % 3 === 1 ? scr.text : rgba('#ffffff', 0.42);
          srect(indent, du1, zRow, zRow + 0.8, col);
        }
        // blinking cursor block at the bottom
        if (Math.floor(t * 3) % 2 === 0) srect(0.08, 0.22, sz0 + 0.5, sz0 + 1.3, scr.main);
      } else if (agent.status === 'ok') {
        // chunky pixel tick
        const pts = [
          [1, 3],
          [2, 4],
          [3, 5],
          [4, 4],
          [5, 3],
          [6, 2],
          [7, 1],
        ];
        for (let i = 0; i < pts.length; i++) {
          const [col, row] = pts[i];
          const u0 = 0.05 + col * 0.062;
          const zz = sz0 + 0.7 + (4 - row) * 1.25;
          srect(u0, u0 + 0.075, zz, zz + 1.0, i === 4 ? '#c9f5d0' : scr.main);
        }
        srect(0.06, sw * 0.5, sz0 + 0.5, sz0 + 1.0, rgba('#7be08a', 0.4));
      } else if (agent.status === 'failed' || agent.status === 'aborted') {
        const blink = Math.sin(t * 5) > 0;
        const col = blink ? scr.main : '#7a2030';
        const u0 = sw * 0.3;
        const u1 = sw * 0.42;
        srect(u0, u1, sz0 + 3.4, sz1 - 0.9, col);
        srect(u0, u1, sz0 + 1.0, sz0 + 2.2, col);
        srect(0.06, sw * 0.35, sz0 + 0.5, sz0 + 1.0, rgba('#ff5d73', 0.35));
      } else {
        const col = rgba(scr.main, 0.65);
        srect(0.08, sw - 0.1, sz1 - 2.6, sz1 - 1.9, col);
        srect(0.08, sw - 0.3, sz1 - 4.3, sz1 - 3.6, col);
        srect(0.08, sw - 0.2, sz1 - 6.0, sz1 - 5.3, col);
      }
    } else {
      // dim idle bars
      const col = 'rgba(110,140,200,0.24)';
      srect(0.08, sw - 0.2, sz1 - 2.6, sz1 - 2.0, col);
      srect(0.08, sw - 0.35, sz1 - 4.3, sz1 - 3.7, col);
      srect(0.08, sw - 0.25, sz1 - 6.0, sz1 - 5.4, col);
    }

    // screen glass glint: a short pixel diagonal in the top-left corner
    const g0 = iso(sx0 + 0.05, faceY, sz1 - 0.6);
    const g1 = iso(sx0 + 0.16, faceY, sz1 - 3.2);
    pixelLine(ctx, g0[0], g0[1], g1[0], g1[1], 'rgba(255,255,255,0.22)', 1);

    // keyboard
    isoBox(ctx, mx - 0.38, gy + 0.82, 0.76, 0.26, z, z + 0.9, {
      top: '#e9eef7',
      left: '#9ca8bd',
      right: '#7c889e',
    });
    for (let r = 0; r < 2; r++) {
      for (let k = 0; k < 4; k++) {
        isoQuad(ctx, mx - 0.3 + k * 0.15, gy + 0.87 + r * 0.08, 0.1, 0.05, z + 0.95, '#8d99b0');
      }
    }

    // desk candy: mug + paper stack
    const mugPos = iso(gx + 0.22, gy + 0.62, z);
    const mugX = Math.round(mugPos[0]);
    const mugY = Math.round(mugPos[1]);
    ctx.fillStyle = '#ffd166';
    ctx.fillRect(mugX, mugY - 5, 4, 4);
    ctx.fillStyle = '#fff0c2';
    ctx.fillRect(mugX, mugY - 5, 1, 4);
    ctx.fillStyle = '#c99a3c';
    ctx.fillRect(mugX + 3, mugY - 4, 1, 3);
    ctx.fillRect(mugX + 4, mugY - 4, 1, 2);
    ctx.fillStyle = '#0a1122';
    ctx.fillRect(mugX + 1, mugY - 5, 2, 1);

    // papers
    const paper = iso(gx + 1.62, gy + 0.48, z + 0.03);
    const px = Math.round(paper[0]);
    const py = Math.round(paper[1]);
    ctx.fillStyle = '#e3e9f5';
    ctx.fillRect(px - 4, py - 4, 9, 5);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(px - 4, py - 4, 9, 1);
    ctx.fillStyle = '#9fb0cc';
    ctx.fillRect(px - 2, py - 3, 5, 1);
    ctx.fillRect(px - 2, py - 1, 4, 1);

    // sleeping cat on empty stations
    if (!agent) {
      const cat = iso(mx + 0.05, my + 0.62, z + 0.5);
      drawCat(ctx, cat[0] - 2, cat[1] + 5, time, station.index * 1.7);
      // pixel "zzz": quantised alpha, three brightness steps
      const zz = (t * 0.5 + station.index * 0.2) % 1;
      const zx = Math.round(cat[0]) + 7;
      const zy = Math.round(cat[1]) - 12 - Math.round(zz * 6);
      const alpha = zz < 0.45 ? 0.62 : zz < 0.75 ? 0.36 : 0.2;
      ctx.fillStyle = `rgba(210,225,255,${alpha})`;
      ctx.fillRect(zx, zy, 3, 1);
      ctx.fillRect(zx, zy + 1, 2, 1);
      ctx.fillRect(zx + 1, zy + 2, 1, 1);
      ctx.fillRect(zx, zy + 3, 3, 1);
    }

    // selected desk nameplate highlight
    if (selected) {
      const plate = iso(mx - 0.32, gy + d - 0.06, z + 1);
      const plx = Math.round(plate[0]);
      const ply = Math.round(plate[1]);
      ctx.fillStyle = '#39e0c0';
      ctx.fillRect(plx - 2, ply - 3, 26, 2);
      ctx.fillStyle = '#b6fff2';
      ctx.fillRect(plx - 2, ply - 3, 26, 1);
    }
  }

  drawLighting(ctx, time, agents) {
    const t = time * 0.001;
    // monitor spill onto desktops: stippled pixel halos, never gradients
    for (let i = 0; i < STATIONS.length; i++) {
      const station = STATIONS[i];
      const agent = agents[i];
      const scr = screenFor(agent?.status ?? 'idle');
      const alphaBase = !agent ? 0.08 : agent.status === 'working' ? 0.26 : 0.16;
      const flicker = agent?.status === 'working' ? 0.85 + 0.15 * Math.sin(t * 7 + i) : 1;
      pixelGlow(ctx, station.mx, station.my + 2, 13, scr.main, alphaBase * flicker);
    }

    // neon spill on the right wall/floor lip
    pixelGlow(ctx, NEON_LIGHT.x, NEON_LIGHT.y, 22, '#39e0c0', 0.16 + 0.04 * Math.sin(t * 2.4));

    // warm lamp reflection near lounge
    const lampGround = iso(2.25, 9.55);
    pixelGlow(ctx, lampGround[0], lampGround[1] + 2, 16, '#ffc878', 0.12);
  }

  drawDust(ctx, time) {
    const t = time * 0.001;
    const w = VIEW_W;
    const h = VIEW_H;
    for (const mote of this.dust) {
      const x = ((mote.x + t * mote.vx * 3 + Math.sin(t * 0.4 + mote.phase) * 6) % w + w) % w;
      const y = ((mote.y + t * mote.vy * 3) % (h - 60) + (h - 60)) % (h - 60) + 40;
      const twinkle = 0.5 + 0.5 * Math.sin(t * 1.7 + mote.phase);
      // snap to two brightness levels so motes stay crisp single pixels
      if (twinkle < 0.35) continue;
      const bright = twinkle > 0.75;
      const a = (mote.gold ? 0.42 : 0.3) * mote.depth * (bright ? 1.4 : 1);
      ctx.fillStyle = mote.gold ? `rgba(255,224,160,${Math.min(0.55, a)})` : `rgba(190,220,255,${Math.min(0.45, a)})`;
      ctx.fillRect(Math.round(x), Math.round(y), 1, 1);
    }
    // slow drifting light streaks in the uppermost air
    for (let i = 0; i < 3; i++) {
      const f = (t * 0.018 + i * 0.33) % 1;
      const x = Math.round(80 + f * 480);
      const y = Math.round(48 + Math.sin(f * TAU + i) * 10 + i * 14);
      ctx.fillStyle = 'rgba(180,220,255,0.10)';
      ctx.fillRect(x, y, 8 + i * 4, 1);
    }
  }

  drawPulses(ctx, time) {
    void time;
    const now = performance.now();
    this.pulses = this.pulses.filter((p) => now - p.t0 < 950);
    for (const p of this.pulses) {
      if (p.floor !== this.floor) continue;
      const age = (now - p.t0) / 950;
      const x = p.x;
      const y = p.y;
      // expanding pixel ellipse ring
      const rr = 6 + age * 26;
      const a = 1 - age;
      ditherEllipse(ctx, x, y + 14, rr * 0.9, rr * 0.45, (sx, sy, nd) => {
        if (nd < 0.8) return null;
        return bayer(sx, sy) < 0.5 + a * 0.4 ? rgba(p.color, a * 0.75) : null;
      });
      // sparkles
      const seed = Math.floor(p.t0);
      for (let i = 0; i < 8; i++) {
        const ang = (i / 8) * TAU + seed * 0.3;
        const dist = 6 + age * (18 + (i % 3) * 9);
        const sx = Math.round(x + Math.cos(ang) * dist);
        const sy = Math.round(y - 6 + Math.sin(ang) * dist * 0.6 - age * 12);
        const sa = a * (0.9 - (i % 2) * 0.3);
        const size = i % 3 === 0 ? 2 : 1;
        ctx.fillStyle = rgba(p.color, sa);
        ctx.fillRect(sx, sy, size, 1);
        ctx.fillRect(sx, sy - (size - 1), 1, size);
        ctx.fillStyle = `rgba(255,255,255,${sa * 0.55})`;
        ctx.fillRect(sx, sy, 1, 1);
      }
    }
  }
}

/**
 * Pixel-stepped corner vignette: four fixed alpha levels chosen per pixel
 * with the 4x4 Bayer matrix. Built once as ImageData, so it is fast and
 * every darkening step lands on crisp square pixels.
 */
function buildVignette() {
  const canvas = document.createElement('canvas');
  canvas.width = VIEW_W;
  canvas.height = VIEW_H;
  const g = canvas.getContext('2d');
  const img = g.createImageData(VIEW_W, VIEW_H);
  const data = img.data;
  const cx = VIEW_W / 2;
  const cy = VIEW_H * 0.52;
  const rx = VIEW_W * 0.5;
  const ry = VIEW_H * 0.62;
  const levels = [0, 0.16, 0.32, 0.5, 0.62];

  for (let y = 0; y < VIEW_H; y++) {
    for (let x = 0; x < VIEW_W; x++) {
      const nx = (x - cx) / rx;
      const ny = (y - cy) / ry;
      const d = Math.sqrt(nx * nx + ny * ny);
      const t = clamp((d - 0.78) / 0.72, 0, 1);
      const scaled = t * (levels.length - 1);
      const idx = Math.floor(scaled);
      const f = scaled - idx;
      const th = bayer(x, y);
      const pick = Math.min(levels.length - 1, idx + (f > th ? 1 : 0));
      const a = levels[pick];
      if (a <= 0) continue;
      const o = (y * VIEW_W + x) * 4;
      data[o] = 4;
      data[o + 1] = 8;
      data[o + 2] = 18;
      data[o + 3] = Math.round(a * 255);
    }
  }
  g.putImageData(img, 0, 0);
  return canvas;
}

export { screenFor, STATIONS };
