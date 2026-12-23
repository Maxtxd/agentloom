/**
 * Span tracer. Every run, node, model step, and tool call becomes a span with
 * a parent, duration, status, and attributes. The tracer works in-memory and
 * optionally streams snapshots to a hook (the journal uses this).
 */
export class Tracer {
  constructor({ hook = null, now = () => Date.now() } = {}) {
    this.hook = hook;
    this.now = now;
    this.spans = new Map();
    this.order = [];
  }

  start({ name, kind = 'span', parentId = null, attrs = {} }) {
    const id = `s${this.order.length + 1}`;
    const span = {
      id,
      parentId,
      name,
      kind,
      start: this.now(),
      end: null,
      durationMs: null,
      status: 'running',
      attrs: { ...attrs },
      error: null,
    };
    this.spans.set(id, span);
    this.order.push(id);
    this.hook?.({ type: 'span_start', span: snapshotSpan(span) });
    return span;
  }

  end(span, { status = 'ok', attrs = {}, error = null } = {}) {
    if (!span || span.end !== null) return span;
    span.end = this.now();
    span.durationMs = span.end - span.start;
    span.status = status;
    Object.assign(span.attrs, attrs);
    if (error) {
      span.error = {
        name: error.name ?? 'Error',
        message: error.message ?? String(error),
        code: error.code ?? 'E_UNKNOWN',
      };
    }
    this.hook?.({ type: 'span_end', span: snapshotSpan(span) });
    return span;
  }

  toJSON() {
    return this.order.map((id) => snapshotSpan(this.spans.get(id)));
  }
}

function snapshotSpan(span) {
  return { ...span, attrs: { ...span.attrs }, error: span.error ? { ...span.error } : null };
}

export function formatDuration(ms) {
  if (ms === null || ms === undefined) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(2)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m${String(seconds).padStart(2, '0')}s`;
}

/**
 * Render a set of spans (from Tracer#toJSON or a journal) as an indented
 * ASCII tree. Ordering is by start time, then span id.
 */
export function renderSpans(spans) {
  if (!Array.isArray(spans) || spans.length === 0) return '';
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

  const lines = [];
  const walk = (parentId, depth) => {
    for (const span of children.get(parentId) ?? []) {
      const duration = span.durationMs ?? (span.end !== null && span.end !== undefined ? span.end - span.start : null);
      const suffix = duration !== null ? ` ${formatDuration(duration)}` : '';
      const failure = span.error ? ` - ${span.error.name}: ${span.error.message}` : '';
      lines.push(`${'  '.repeat(depth)}${span.name} [${span.status}]${suffix}${failure}`);
      walk(span.id, depth + 1);
    }
  };
  walk(null, 0);
  return lines.join('\n');
}

/**
 * Rebuild a span list from journal records (span_start / span_end pairs).
 * This is what `agentloom trace <journal.jsonl>` uses.
 */
export function spansFromRecords(records) {
  const spans = new Map();
  for (const record of records) {
    if (record.type === 'span_start' && record.span) {
      spans.set(record.span.id, { ...record.span });
    } else if (record.type === 'span_end' && record.span) {
      const existing = spans.get(record.span.id) ?? { id: record.span.id, parentId: record.span.parentId, start: record.span.start, attrs: {} };
      spans.set(record.span.id, {
        ...existing,
        ...record.span,
        attrs: { ...(existing.attrs ?? {}), ...(record.span.attrs ?? {}) },
      });
    }
  }
  return [...spans.values()].sort((a, b) => a.start - b.start);
}
