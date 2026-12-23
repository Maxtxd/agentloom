import { formatDuration } from './trace.js';

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildTree(spans) {
  const byId = new Map(spans.map((span) => [span.id, span]));
  const children = new Map();
  for (const span of spans) {
    const parentId = span.parentId && byId.has(span.parentId) ? span.parentId : null;
    if (!children.has(parentId)) children.set(parentId, []);
    children.get(parentId).push(span);
  }
  for (const list of children.values()) {
    list.sort((a, b) => a.start - b.start || String(a.id).localeCompare(String(b.id)));
  }
  const rows = [];
  const walk = (parentId, depth) => {
    for (const span of children.get(parentId) ?? []) {
      rows.push({ span, depth });
      walk(span.id, depth + 1);
    }
  };
  walk(null, 0);
  return rows;
}

function statusClass(status) {
  if (status === 'ok') return 'ok';
  if (status === 'error' || status === 'failed') return 'err';
  if (status === 'running') return 'run';
  return 'skip';
}

function renderAttrs(attrs, error) {
  const parts = [];
  if (error) {
    parts.push(
      `<div class="error"><strong>${escapeHtml(error.name ?? 'Error')}</strong>` +
        `${error.code ? ` <span class="code">${escapeHtml(error.code)}</span>` : ''}` +
        `: ${escapeHtml(error.message ?? '')}</div>`,
    );
  }
  const keys = Object.keys(attrs ?? {}).filter((key) => attrs[key] !== null && attrs[key] !== undefined && attrs[key] !== '');
  if (keys.length > 0) {
    parts.push(
      `<div class="attrs">${keys
        .map((key) => `<span class="attr"><b>${escapeHtml(key)}</b> ${escapeHtml(attrs[key])}</span>`)
        .join('')}</div>`,
    );
  }
  return parts.join('');
}

/**
 * Render a self-contained HTML trace report from a span array (Tracer#toJSON
 * or spansFromRecords). No scripts, no external assets, safe to open offline.
 */
export function renderHtmlReport(spans, meta = {}) {
  const list = Array.isArray(spans) ? spans : [];
  const rows = buildTree(list);
  const total = rows.length;
  const okCount = list.filter((span) => span.status === 'ok').length;
  const errorCount = list.filter((span) => span.status === 'error' || span.status === 'failed').length;
  const maxDuration = Math.max(1, ...list.map((span) => span.durationMs ?? 0));
  const runStart = Math.min(...list.map((span) => span.start ?? 0), meta.start ?? 0);
  const runEnd = Math.max(...list.map((span) => span.end ?? span.start ?? 0), runStart + (meta.durationMs ?? 0));
  const totalWall = Math.max(1, runEnd - runStart);
  const title = meta.flow || meta.title || 'run';
  const status = meta.status || (errorCount > 0 ? 'failed' : 'ok');

  const treeRows = rows
    .map(({ span, depth }) => {
      const duration = span.durationMs ?? (span.end != null && span.start != null ? span.end - span.start : 0);
      const pct = Math.max(0.5, Math.min(100, (duration / maxDuration) * 100));
      const offset = Math.max(0, Math.min(100, ((span.start ?? runStart) - runStart) / totalWall * 100));
      const width = Math.max(0.5, Math.min(100 - offset, ((span.end ?? (span.start ?? runStart) + duration) - (span.start ?? runStart)) / totalWall * 100));
      const cls = statusClass(span.status);
      const kind = span.kind ? `<span class="kind">${escapeHtml(span.kind)}</span>` : '';
      return (
        `<div class="row" style="--depth:${depth}">` +
        `<div class="label">` +
        `<span class="dot ${cls}"></span>` +
        `<span class="name">${escapeHtml(span.name)}</span>${kind}` +
        `<span class="dur">${escapeHtml(formatDuration(duration))}</span>` +
        `</div>` +
        `<div class="bars">` +
        `<div class="track"><div class="fill ${cls}" style="margin-left:${offset.toFixed(2)}%;width:${width.toFixed(2)}%"></div></div>` +
        `<div class="inner" style="width:${pct.toFixed(2)}%"></div>` +
        `</div>` +
        renderAttrs(span.attrs, span.error) +
        `</div>`
      );
    })
    .join('\n');

  const usage = meta.usage ?? {};
  const cards = [
    ['status', escapeHtml(status), status === 'ok' ? 'ok' : 'err'],
    ['spans', `${okCount}/${total} ok`, ''],
    ['duration', escapeHtml(formatDuration(meta.durationMs ?? (runEnd - runStart))), ''],
    ['tokens', `${usage.totalTokens ?? 0} (in ${usage.inputTokens ?? 0} / out ${usage.outputTokens ?? 0})`, ''],
  ];
  if (meta.costUSD !== undefined && meta.costUSD !== null) {
    cards.push(['cost', `$${Number(meta.costUSD).toFixed(4)}`, '']);
  }

  const header = [
    ['flow', meta.flow],
    ['run', meta.runId],
    ['status', status],
    ['duration', formatDuration(meta.durationMs ?? (runEnd - runStart))],
    ['tokens', usage.totalTokens],
    ['journal', meta.journalPath],
  ].filter(([, value]) => value !== undefined && value !== null && value !== '');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Agentloom trace - ${escapeHtml(title)}</title>
<style>
  :root { color-scheme: dark; --bg:#0d1117; --panel:#161b22; --line:#30363d; --text:#e6edf3; --muted:#8b949e; --ok:#3fb950; --err:#f85149; --run:#d29922; --accent:#58a6ff; --skip:#6e7681; }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--text); font: 14px/1.5 ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", monospace; }
  header { padding: 28px 32px 20px; border-bottom: 1px solid var(--line); background: linear-gradient(180deg, #121a24 0%, var(--bg) 100%); }
  h1 { margin: 0 0 4px; font-size: 22px; letter-spacing: .2px; }
  h1 span { color: var(--accent); }
  .sub { color: var(--muted); font-size: 12px; margin-bottom: 18px; }
  .cards { display: flex; flex-wrap: wrap; gap: 10px; }
  .card { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 10px 14px; min-width: 130px; }
  .card .k { color: var(--muted); font-size: 11px; text-transform: uppercase; letter-spacing: .8px; }
  .card .v { font-size: 16px; font-weight: 600; margin-top: 2px; }
  .card .v.ok { color: var(--ok); } .card .v.err { color: var(--err); }
  .meta { margin-top: 14px; display: flex; flex-wrap: wrap; gap: 6px 18px; color: var(--muted); font-size: 12px; }
  .meta b { color: var(--text); font-weight: 500; }
  main { padding: 18px 32px 40px; max-width: 1400px; margin: 0 auto; }
  .legend { color: var(--muted); font-size: 11px; margin-bottom: 10px; display: flex; gap: 16px; flex-wrap: wrap; }
  .legend i { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 5px; }
  .row { padding: 7px 0 7px calc(var(--depth) * 22px); border-bottom: 1px solid #1b222c; }
  .label { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
  .dot { width: 8px; height: 8px; border-radius: 50%; flex: none; align-self: center; }
  .dot.ok, .fill.ok { background: var(--ok); }
  .dot.err, .fill.err { background: var(--err); }
  .dot.run, .fill.run { background: var(--run); }
  .dot.skip, .fill.skip { background: var(--skip); }
  .name { color: var(--text); }
  .kind { color: var(--muted); font-size: 11px; border: 1px solid var(--line); border-radius: 4px; padding: 0 5px; }
  .dur { color: var(--muted); font-size: 12px; margin-left: auto; white-space: nowrap; }
  .bars { display: flex; align-items: center; gap: 10px; margin-top: 5px; }
  .track { flex: 1; height: 6px; background: #1c2430; border-radius: 3px; overflow: hidden; }
  .fill { height: 100%; border-radius: 3px; opacity: .9; }
  .inner { display: none; }
  .attrs { margin-top: 6px; display: flex; flex-wrap: wrap; gap: 4px 12px; font-size: 11px; color: var(--muted); }
  .attr b { color: #a5b4c8; font-weight: 500; }
  .error { margin-top: 6px; padding: 6px 9px; border-left: 3px solid var(--err); background: #2a1416; color: #ffb4ad; border-radius: 4px; font-size: 12px; word-break: break-word; }
  .code { color: var(--muted); }
  footer { color: var(--muted); font-size: 11px; padding: 0 32px 30px; }
</style>
</head>
<body>
<header>
  <h1><span>agentloom</span> trace</h1>
  <div class="sub">${escapeHtml(title)}</div>
  <div class="cards">
    ${cards.map(([k, v, cls]) => `<div class="card"><div class="k">${escapeHtml(k)}</div><div class="v ${cls}">${escapeHtml(v)}</div></div>`).join('\n    ')}
  </div>
  <div class="meta">
    ${header.map(([k, v]) => `<span><b>${escapeHtml(k)}</b> ${escapeHtml(v)}</span>`).join(' ')}
  </div>
</header>
<main>
  <div class="legend">
    <span><i style="background:var(--ok)"></i>ok</span>
    <span><i style="background:var(--err)"></i>error</span>
    <span><i style="background:var(--run)"></i>running</span>
    <span><i style="background:var(--skip)"></i>skipped</span>
  </div>
  ${treeRows || '<div class="sub">No spans recorded.</div>'}
</main>
<footer>Generated by Agentloom ${escapeHtml(meta.version ?? '')} - self-contained report, no external assets.</footer>
</body>
</html>
`;
}
