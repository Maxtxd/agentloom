/**
 * Dashboard front-end controller: pulls state from /api/state and the SSE
 * stream, drives the OfficeScene renderer, the HTML name-tag overlay, the
 * inspector panel, the run picker and the top stats.
 */
import { OfficeScene, drawAvatar, drawLogo, VIEW_W, VIEW_H, STATIONS } from './office.js';

const $ = (id) => document.getElementById(id);

const canvas = $('office');
const scene = new OfficeScene(canvas);
drawLogo($('logo'));

const el = {
  liveChip: $('liveChip'),
  liveText: $('liveText'),
  runSelect: $('runSelect'),
  statAgents: $('statAgents'),
  statWorking: $('statWorking'),
  statTokens: $('statTokens'),
  statDuration: $('statDuration'),
  labels: $('labels'),
  emptyState: $('emptyState'),
  floorNav: $('floorNav'),
  inspector: $('inspector'),
  stage: $('stage'),
};

let currentState = null;
let pinnedRun = null;
let selectedId = null;
let floor = 0;
let eventSource = null;
let lastSseAt = 0;
let portrait = null;
let labelsSig = '';
let inspectorSig = '';
let toastTimer = null;

/* ------------------------------------------------------------------ */
/* Formatting helpers                                                  */
/* ------------------------------------------------------------------ */

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtClock(ts) {
  if (!ts) return '--:--:--';
  const d = new Date(ts);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
}

function fmtDuration(ms) {
  if (ms === null || ms === undefined || Number.isNaN(ms)) return '—';
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(s < 10 ? 2 : 1)}s`;
  const m = Math.floor(s / 60);
  const rem = Math.round(s % 60);
  if (m < 60) return `${m}m ${String(rem).padStart(2, '0')}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${String(m % 60).padStart(2, '0')}m`;
}

function fmtTokens(n) {
  const v = Number(n) || 0;
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 10_000) return `${(v / 1000).toFixed(0)}k`;
  if (v >= 1000) return `${(v / 1000).toFixed(1)}k`;
  return String(v);
}

function fmtAgo(ts) {
  if (!ts) return '';
  const diff = Date.now() - ts;
  if (diff < 0 || diff < 5000) return 'just now';
  if (diff < 60_000) return `${Math.round(diff / 1000)}s ago`;
  if (diff < 3_600_000) return `${Math.round(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.round(diff / 3_600_000)}h ago`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function fmtDate(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${fmtClock(ts)}`;
}

function statusDot(status) {
  const cls = status === 'working' ? 'working' : status === 'retrying' ? 'retrying' : status === 'ok' ? 'ok' : status === 'failed' ? 'failed' : status === 'aborted' ? 'aborted' : status === 'skipped' ? 'skipped' : 'queued';
  return `<i class="dot ${cls}"></i>`;
}

function liveInfo(run) {
  if (!run) return { status: 'idle', text: 'Waiting' };
  switch (run.status) {
    case 'working':
      return { status: 'running', text: 'Live' };
    case 'ok':
      return { status: 'ok', text: 'Complete' };
    case 'failed':
      return { status: 'failed', text: 'Failed' };
    case 'aborted':
      return { status: 'aborted', text: 'Aborted' };
    default:
      return { status: 'idle', text: run.status || 'Idle' };
  }
}

function runDuration(run) {
  if (!run) return null;
  if (run.durationMs !== null && run.durationMs !== undefined) return run.durationMs;
  if (run.status === 'working' && run.startedAt) return Date.now() - run.startedAt;
  return null;
}

/* ------------------------------------------------------------------ */
/* State application                                                   */
/* ------------------------------------------------------------------ */

function applyState(state) {
  if (!state) return;
  const prevRun = currentState?.run ?? null;
  const prevCounts = new Map();
  if (prevRun?.agents) for (const a of prevRun.agents) prevCounts.set(a.id, a.snapshots?.length ?? 0);

  currentState = state;
  const run = state.run;
  const fresh = new Set();
  if (run?.agents) {
    for (const a of run.agents) {
      const count = a.snapshots?.length ?? 0;
      const prev = prevCounts.get(a.id);
      if (prev !== undefined && count > prev) fresh.add(a.id);
    }
  }

  const fileChanged = (prevRun?.file ?? null) !== (run?.file ?? null);
  if (fileChanged) {
    selectedId = null;
    floor = 0;
  }
  if (selectedId && !(run?.agents ?? []).some((a) => a.id === selectedId)) {
    selectedId = null;
  }
  if (!selectedId && run?.agents?.length) {
    selectedId = run.agents[0].id;
  }
  if (run) {
    const maxFloor = Math.max(1, run.floorCount ?? 1);
    if (floor >= maxFloor) floor = maxFloor - 1;
  }

  scene.setData(run);
  scene.setFloor(floor);
  scene.setSelected(selectedId);
  if (run?.agents) {
    for (const id of fresh) {
      const agent = run.agents.find((a) => a.id === id);
      scene.pulse(id, agent?.look?.accent ?? '#39e0c0');
    }
  }

  renderTopbar();
  renderLabels();
  renderInspector(fresh);
  renderFloorNav();
  renderRunPicker();
}

function renderTopbar() {
  const state = currentState;
  const run = state?.run ?? null;
  const live = liveInfo(run);
  el.liveChip.dataset.status = live.status;
  el.liveText.textContent = live.text;
  const agents = run?.agents ?? [];
  el.statAgents.textContent = String(agents.length);
  el.statWorking.textContent = String(agents.filter((a) => a.status === 'working' || a.status === 'retrying').length);
  el.statTokens.textContent = fmtTokens(run?.usage?.totalTokens ?? 0);
  el.statDuration.textContent = fmtDuration(runDuration(run));
}

function renderRunPicker() {
  const runs = currentState?.runs ?? [];
  const active = currentState?.run?.file ?? '';
  const select = el.runSelect;
  if (runs.length === 0) {
    select.innerHTML = '<option value="">No runs yet</option>';
    select.disabled = true;
    return;
  }
  select.disabled = false;
  const options = runs.map((r) => {
    const label = `${r.flow}  ·  ${r.file}  ·  ${r.status}${r.working ? ` (${r.working} working)` : ''}`;
    return `<option value="${esc(r.file)}"${r.file === active ? ' selected' : ''}>${esc(label)}</option>`;
  });
  select.innerHTML = options.join('');
  select.value = active;
}

function renderFloorNav() {
  const run = currentState?.run ?? null;
  const count = run?.floorCount ?? 1;
  if (!run || count <= 1) {
    el.floorNav.hidden = true;
    el.floorNav.innerHTML = '';
    return;
  }
  el.floorNav.hidden = false;
  let html = '';
  for (let i = 0; i < count; i++) {
    html += `<button type="button" class="floor-btn${i === floor ? ' is-active' : ''}" data-floor="${i}">Floor ${i + 1}</button>`;
  }
  el.floorNav.innerHTML = html;
  for (const btn of el.floorNav.querySelectorAll('.floor-btn')) {
    btn.addEventListener('click', () => {
      floor = Number(btn.dataset.floor);
      scene.setFloor(floor);
      // If the selected agent is on another floor, drop the selection.
      const runNow = currentState?.run;
      if (selectedId && runNow?.agents) {
        const idx = runNow.agents.findIndex((a) => a.id === selectedId);
        if (idx >= 0 && Math.floor(idx / STATIONS.length) !== floor) {
          selectedId = null;
          scene.setSelected(null);
        }
      }
      renderLabels();
      renderInspector(new Set());
      renderFloorNav();
    });
  }
}

/* ------------------------------------------------------------------ */
/* Overlay name tags                                                   */
/* ------------------------------------------------------------------ */

function renderLabels() {
  const run = currentState?.run ?? null;
  if (!run) {
    el.labels.innerHTML = '';
    labelsSig = '';
    return;
  }
  const start = floor * STATIONS.length;
  const agents = run.agents.slice(start, start + STATIONS.length);
  const sig = JSON.stringify([
    run.file,
    floor,
    selectedId,
    agents.map((a) => [a.id, a.name, a.status, a.look?.accent]),
  ]);
  if (sig === labelsSig) return;
  labelsSig = sig;

  const html = agents
    .map((agent, i) => {
      const anchor = scene.anchorFor(agent.id) ?? {
        x: STATIONS[i].cx,
        y: STATIONS[i].baseY - 38,
      };
      const left = (anchor.x / VIEW_W) * 100;
      const top = (anchor.y / VIEW_H) * 100;
      const cls = ['agent-tag'];
      if (agent.id === selectedId) cls.push('is-selected');
      return `<button type="button" class="${cls.join(' ')}" data-id="${esc(agent.id)}" style="left:${left.toFixed(2)}%;top:${top.toFixed(2)}%" title="Desk ${agent.desk} · ${esc(agent.statusLabel)}">
        ${statusDot(agent.status)}
        <span class="tag-name">${esc(agent.name)}</span>
        <span class="tag-role">#${agent.desk}</span>
      </button>`;
    })
    .join('');
  el.labels.innerHTML = html;
  for (const btn of el.labels.querySelectorAll('.agent-tag')) {
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      selectAgent(btn.dataset.id);
    });
  }
}

/* ------------------------------------------------------------------ */
/* Selection                                                           */
/* ------------------------------------------------------------------ */

function selectAgent(id) {
  const run = currentState?.run;
  if (!run) return;
  const idx = run.agents.findIndex((a) => a.id === id);
  if (idx < 0) return;
  selectedId = id;
  const targetFloor = Math.floor(idx / STATIONS.length);
  if (targetFloor !== floor) {
    floor = targetFloor;
    scene.setFloor(floor);
  }
  scene.setSelected(id);
  renderLabels();
  renderInspector(new Set());
  renderFloorNav();
}

/* ------------------------------------------------------------------ */
/* Inspector                                                           */
/* ------------------------------------------------------------------ */

function renderInspector(fresh = new Set()) {
  const state = currentState;
  const run = state?.run ?? null;
  el.emptyState.hidden = Boolean(run);

  if (!state) {
    el.inspector.innerHTML = '<div class="card section"><div class="section-title">Connecting…</div></div>';
    inspectorSig = '';
    portrait = null;
    return;
  }
  if (!run) {
    el.inspector.innerHTML = `
      <div class="card overview">
        <div class="overview-title">Office is quiet</div>
        <p class="overview-hint">No runs in <code class="inline">${esc(state.dirName)}</code> yet. Start one in a terminal and the office lights up on its own.</p>
      </div>`;
    inspectorSig = `empty:${state.dirName}:${state.runs.length}`;
    portrait = null;
    return;
  }

  const agent = run.agents.find((a) => a.id === selectedId) ?? null;
  if (!agent) {
    renderOverview(run);
    return;
  }
  renderAgentInspector(agent, run, fresh);
}

function renderOverview(run) {
  const sig = JSON.stringify(['overview', run.file, run.status, run.agents.map((a) => [a.id, a.status])]);
  if (sig === inspectorSig) return;
  inspectorSig = sig;
  portrait = null;

  const crew = run.agents.length
    ? run.agents
        .map(
          (a) => `<button type="button" class="crew-btn" data-id="${esc(a.id)}">
            ${statusDot(a.status)}
            <span class="crew-name">${esc(a.name)}</span>
            <span class="crew-role">desk ${a.desk} · ${esc(a.statusLabel)}</span>
          </button>`,
        )
        .join('')
    : '<div class="timeline-empty">No workers recorded in this run yet.</div>';

  el.inspector.innerHTML = `
    <div class="card overview">
      <div class="overview-title">Run overview</div>
      <div class="overview-flow">${esc(run.flow)}</div>
      <div class="overview-id">${esc(run.file)}${run.runId ? ` · ${esc(run.runId)}` : ''}</div>
      <div class="meta-grid">
        <dt>Status</dt><dd>${statusDot(run.status)} ${esc(liveInfo(run).text)}</dd>
        <dt>Started</dt><dd>${esc(fmtDate(run.startedAt))}</dd>
        <dt>Duration</dt><dd>${esc(fmtDuration(runDuration(run)))}</dd>
        <dt>Tokens</dt><dd>${fmtTokens(run.usage?.totalTokens ?? 0)}</dd>
        <dt>Workers</dt><dd>${run.agents.length}</dd>
      </div>
      <div class="section-head" style="margin-top:14px">
        <span class="section-title">Crew</span>
        <span class="section-count">${run.agents.length}</span>
      </div>
      <div class="crew">${crew}</div>
      <p class="overview-hint">Click a worker in the office or the crew list to open their desk.</p>
    </div>`;

  for (const btn of el.inspector.querySelectorAll('.crew-btn')) {
    btn.addEventListener('click', () => selectAgent(btn.dataset.id));
  }
}

function renderAgentInspector(agent, run, fresh) {
  const snaps = agent.snapshots ?? [];
  const sig = JSON.stringify([
    'agent',
    run.file,
    agent.id,
    agent.status,
    agent.output,
    agent.error,
    agent.tools,
    agent.usage,
    agent.steps,
    snaps.length,
    snaps.length ? snaps[snaps.length - 1].ts : 0,
    fresh.has(agent.id),
  ]);
  if (sig === inspectorSig) return;
  inspectorSig = sig;

  const isFresh = fresh.has(agent.id);
  const toolChips = agent.tools?.length
    ? agent.tools.map((t) => `<span class="chip tool">${esc(t)}</span>`).join('')
    : '<span class="chip">no tools yet</span>';

  const timeline = snaps.length
    ? [...snaps]
        .slice(-80)
        .map((s, i, arr) => {
          const isLast = i === arr.length - 1;
          const cls = `snap${isFresh && isLast ? ' is-fresh' : ''}`;
          return `<li class="${cls}" data-kind="${esc(s.kind)}">
            <span class="snap-time">${esc(fmtClock(s.ts))}</span>
            <span class="snap-rail"><span class="snap-dot"></span></span>
            <div class="snap-body">
              <span class="snap-label">${esc(s.label)}</span>
              <p class="snap-text">${esc(s.text)}</p>
            </div>
          </li>`;
        })
        .join('')
    : '<li class="timeline-empty">Waiting for the first event…</li>';

  const duration = agent.durationMs ?? (agent.status === 'working' && agent.startedAt ? Date.now() - agent.startedAt : null);
  const tokenSub = `${fmtTokens(agent.usage?.inputTokens ?? 0)} in / ${fmtTokens(agent.usage?.outputTokens ?? 0)} out`;

  el.inspector.innerHTML = `
    <div class="card identity">
      <div class="portrait" data-status="${esc(agent.status)}">
        <canvas id="portraitCanvas" width="88" height="88" aria-hidden="true"></canvas>
      </div>
      <div class="identity-text">
        <div class="identity-kicker">Desk #${agent.desk} <span class="status-pill" data-status="${esc(agent.status)}">${statusDot(agent.status)}${esc(agent.statusLabel)}</span></div>
        <h2 class="agent-name">${esc(agent.name)}</h2>
        <div class="agent-role">${esc(agent.role)} · ${esc(agent.model ?? 'awaiting model')}</div>
      </div>
    </div>

    <div class="tiles">
      <div class="tile">
        <div class="tile-label">Tokens</div>
        <div class="tile-value teal">${fmtTokens(agent.usage?.totalTokens ?? 0)}</div>
        <div class="tile-sub">${esc(tokenSub)}</div>
      </div>
      <div class="tile">
        <div class="tile-label">Time</div>
        <div class="tile-value">${esc(fmtDuration(duration))}</div>
        <div class="tile-sub">${agent.startedAt ? `from ${esc(fmtClock(agent.startedAt))}` : 'not started'}</div>
      </div>
      <div class="tile">
        <div class="tile-label">Steps</div>
        <div class="tile-value">${agent.steps}</div>
        <div class="tile-sub">attempt ${agent.attempt}</div>
      </div>
      <div class="tile">
        <div class="tile-label">Tools</div>
        <div class="tile-value">${agent.tools?.length ?? 0}</div>
        <div class="tile-sub">${esc((agent.tools ?? []).join(', ') || 'none')}</div>
      </div>
    </div>

    <div class="card section">
      <div class="section-head">
        <span class="section-title">Assignment</span>
      </div>
      <p class="assignment">${esc(agent.assignment)}</p>
      <dl class="meta-grid" style="margin-top:10px">
        <dt>Node</dt><dd>${esc(agent.nodeId)}</dd>
        <dt>Agent</dt><dd>${esc(agent.role)}</dd>
        <dt>Model</dt><dd>${esc(agent.model ?? '—')}</dd>
        <dt>Started</dt><dd>${esc(fmtDate(agent.startedAt))}</dd>
      </dl>
      <div class="chips">${toolChips}</div>
      ${agent.error ? `<div class="error-box">${esc(agent.error.name)}: ${esc(agent.error.message)}</div>` : ''}
    </div>

    ${
      agent.output
        ? `<div class="card section">
            <div class="section-head">
              <span class="section-title">Output</span>
              <span class="section-count">${agent.output.length} chars</span>
            </div>
            <pre class="output">${esc(agent.output)}</pre>
          </div>`
        : ''
    }

    <div class="card section timeline-card">
      <div class="section-head">
        <span class="section-title">Work snapshots</span>
        <span class="section-count">${snaps.length}</span>
      </div>
      <ol class="timeline" id="timeline">${timeline}</ol>
    </div>`;

  const avatarCanvas = $('portraitCanvas');
  portrait = avatarCanvas ? { canvas: avatarCanvas, look: agent.look, status: agent.status } : null;

  const timelineEl = $('timeline');
  if (timelineEl) timelineEl.scrollTop = timelineEl.scrollHeight;
}

/* ------------------------------------------------------------------ */
/* Data transport                                                      */
/* ------------------------------------------------------------------ */

function query() {
  return pinnedRun ? `?run=${encodeURIComponent(pinnedRun)}` : '';
}

async function fetchState() {
  try {
    const res = await fetch(`/api/state${query()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const state = await res.json();
    applyState(state);
  } catch {
    // Server may be restarting; SSE reconnect or next poll picks it up.
  }
}

function connectEvents() {
  if (eventSource) {
    try {
      eventSource.close();
    } catch {
      // already closed
    }
  }
  const es = new EventSource(`/api/events${query()}`);
  eventSource = es;
  es.addEventListener('state', (ev) => {
    lastSseAt = Date.now();
    try {
      applyState(JSON.parse(ev.data));
    } catch {
      // malformed frame — ignore and wait for the next one
    }
  });
  es.onerror = () => {
    // EventSource retries on its own; polling keeps the UI fresh meanwhile.
  };
}

/* ------------------------------------------------------------------ */
/* Wiring                                                              */
/* ------------------------------------------------------------------ */

el.runSelect.addEventListener('change', () => {
  const value = el.runSelect.value;
  pinnedRun = value || null;
  selectedId = null;
  floor = 0;
  labelsSig = '';
  inspectorSig = '';
  fetchState();
  connectEvents();
});

canvas.addEventListener('click', (ev) => {
  const run = currentState?.run;
  if (!run) return;
  const rect = canvas.getBoundingClientRect();
  const x = ((ev.clientX - rect.left) / rect.width) * VIEW_W;
  const y = ((ev.clientY - rect.top) / rect.height) * VIEW_H;
  const start = floor * STATIONS.length;
  let best = null;
  let bestDist = Infinity;
  for (let i = 0; i < STATIONS.length; i++) {
    const agent = run.agents[start + i];
    if (!agent) continue;
    const st = STATIONS[i];
    const dx = Math.abs(x - st.cx);
    const dy = y - (st.baseY - 20);
    const dist = dx + Math.abs(dy) * 0.8;
    if (dx < 20 && dy > -32 && dy < 16 && dist < bestDist) {
      best = agent;
      bestDist = dist;
    }
  }
  if (best) selectAgent(best.id);
});

el.labels.addEventListener('click', (ev) => {
  if (ev.target === el.labels) {
    selectedId = null;
    scene.setSelected(null);
    renderLabels();
    renderInspector(new Set());
  }
});

document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && selectedId) {
    selectedId = null;
    scene.setSelected(null);
    renderLabels();
    renderInspector(new Set());
  }
});

/* ------------------------------------------------------------------ */
/* Frame loop + boot                                                   */
/* ------------------------------------------------------------------ */

function frame(now) {
  scene.render(now);
  if (portrait) {
    drawAvatar(portrait.canvas, portrait.look, portrait.status);
  }
  requestAnimationFrame(frame);
}

setInterval(() => {
  // Refresh the elapsed duration for live runs once a second.
  const run = currentState?.run;
  if (run?.status === 'working') el.statDuration.textContent = fmtDuration(runDuration(run));
}, 1000);

setInterval(() => {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
  if (Date.now() - lastSseAt > 6000) fetchState();
}, 5000);

fetchState().finally(() => connectEvents());
requestAnimationFrame(frame);
