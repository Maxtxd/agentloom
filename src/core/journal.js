import fs from 'node:fs';
import path from 'node:path';
import { AgentloomError } from './errors.js';

/**
 * Append-only JSONL journal. Every record is one line so a crash can at worst
 * tear the final line, which `read` skips. With `resume: true` the journal
 * keeps existing records and appends, allowing a run to continue from
 * completed nodes.
 */
export class Journal {
  constructor({ path: filePath = null, resume = false } = {}) {
    this.path = filePath ? path.resolve(filePath) : null;
    this.records = [];
    this.fd = null;
    this.lastSeq = 0;

    if (this.path) {
      fs.mkdirSync(path.dirname(this.path), { recursive: true });
      const exists = fs.existsSync(this.path);
      if (resume && exists) {
        this.records = Journal.read(this.path);
        this.fd = fs.openSync(this.path, 'a');
      } else {
        this.fd = fs.openSync(this.path, 'w');
      }
      const last = this.records[this.records.length - 1];
      if (last && Number.isInteger(last.seq)) this.lastSeq = last.seq;
    }
  }

  static read(filePath) {
    if (!filePath || !fs.existsSync(filePath)) return [];
    const records = [];
    const text = fs.readFileSync(filePath, 'utf8');
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        records.push(JSON.parse(trimmed));
      } catch {
        // Torn trailing line from an interrupted write: ignore and continue.
      }
    }
    return records;
  }

  append(record) {
    if (this.fd === null && this.path !== null) {
      throw new Error('Journal is closed');
    }
    this.lastSeq += 1;
    const full = { seq: this.lastSeq, ts: Date.now(), ...record };
    this.records.push(full);
    if (this.fd !== null) {
      fs.writeSync(this.fd, `${JSON.stringify(full)}\n`);
    }
    return full;
  }

  close() {
    if (this.fd !== null) {
      fs.closeSync(this.fd);
      this.fd = null;
    }
  }

  /** Hook for Tracer: streams every span start/end to the journal. */
  spanHook() {
    return (event) => {
      if (event.type === 'span_start') {
        this.append({ type: 'span_start', span: event.span });
      } else if (event.type === 'span_end') {
        this.append({ type: 'span_end', span: event.span });
      }
    };
  }

  /** Map of nodeId -> stored result for nodes that completed OK in a prior run. */
  completedNodes() {
    const completed = new Map();
    for (const record of this.records) {
      if (record.type === 'node_end' && record.result !== undefined) {
        completed.set(record.nodeId, record.result);
      }
    }
    return completed;
  }
}

/**
 * JSON round-trip guard. Results stored in the journal and returned from
 * `runFlow` must be serialisable so resume and --json always work.
 */
export function ensureSerializable(value, label = 'value') {
  try {
    const json = JSON.stringify(value);
    if (json === undefined) throw new Error('value serialised to undefined');
    return JSON.parse(json);
  } catch (error) {
    throw new AgentloomError(`${label} is not JSON-serialisable: ${error.message}`, { code: 'E_SERIALIZE' });
  }
}
