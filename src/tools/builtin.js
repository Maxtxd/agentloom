import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ToolError, TimeoutError } from '../core/errors.js';
import { defineTool } from './tool.js';

/**
 * Resolve a model-supplied path inside the workspace root. Any path that
 * escapes the root (../, absolute, symlink-free lexical check) is refused.
 */
export function resolveInside(root, target) {
  const base = path.resolve(root);
  const resolved = path.resolve(base, String(target ?? '.'));
  const relative = path.relative(base, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new ToolError(`Path "${target}" escapes the workspace root`);
  }
  return resolved;
}

export function fsTools({ root = process.cwd(), readLimit = 100_000, listLimit = 500 } = {}) {
  return [
    defineTool({
      name: 'read_file',
      description: 'Read a UTF-8 text file. Paths are relative to the workspace root.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', minLength: 1 },
          maxBytes: { type: 'integer', minimum: 1, maximum: 1_000_000 },
        },
        required: ['path'],
        additionalProperties: false,
      },
      async execute({ path: target, maxBytes = readLimit }) {
        const full = resolveInside(root, target);
        let data;
        try {
          data = await fs.readFile(full, 'utf8');
        } catch (error) {
          throw new ToolError(`read_file "${target}": ${error.code ?? error.message}`);
        }
        return data.length > maxBytes ? `${data.slice(0, maxBytes)}\n[truncated at ${maxBytes} chars]` : data;
      },
    }),
    defineTool({
      name: 'write_file',
      description: 'Write a UTF-8 text file, creating parent directories. Paths are relative to the workspace root.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', minLength: 1 },
          content: { type: 'string' },
        },
        required: ['path', 'content'],
        additionalProperties: false,
      },
      async execute({ path: target, content }) {
        const full = resolveInside(root, target);
        await fs.mkdir(path.dirname(full), { recursive: true });
        await fs.writeFile(full, content, 'utf8');
        return { path: target, bytes: Buffer.byteLength(content, 'utf8') };
      },
    }),
    defineTool({
      name: 'list_dir',
      description: 'List entries in a directory relative to the workspace root.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' } },
        additionalProperties: false,
      },
      async execute({ path: target = '.' }) {
        const full = resolveInside(root, target);
        let entries;
        try {
          entries = await fs.readdir(full, { withFileTypes: true });
        } catch (error) {
          throw new ToolError(`list_dir "${target}": ${error.code ?? error.message}`);
        }
        return entries
          .map((entry) => ({ name: entry.name, type: entry.isDirectory() ? 'dir' : 'file' }))
          .sort((a, b) => a.name.localeCompare(b.name))
          .slice(0, listLimit);
      },
    }),
  ];
}

export function shellTool({ root = process.cwd(), timeoutMs = 30_000, maxOutputBytes = 256 * 1024 } = {}) {
  return defineTool({
    name: 'shell',
    description: 'Run a shell command in the workspace root and capture stdout/stderr.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', minLength: 1 },
        timeoutMs: { type: 'integer', minimum: 100, maximum: 120_000 },
      },
      required: ['command'],
      additionalProperties: false,
    },
    execute({ command, timeoutMs: override }, ctx = {}) {
      const limit = Math.min(override ?? timeoutMs, 120_000);
      return new Promise((resolve) => {
        const child = spawn(command, {
          cwd: root,
          shell: true,
          windowsHide: true,
          // POSIX: own process group so a timeout can kill the whole tree.
          detached: process.platform !== 'win32',
          env: process.env,
        });
        let stdout = '';
        let stderr = '';
        let truncated = false;
        let timedOut = false;
        let settled = false;

        const collect = (chunk, which) => {
          const text = chunk.toString('utf8');
          if (which === 'stdout') {
            stdout += text;
            if (stdout.length > maxOutputBytes) {
              stdout = stdout.slice(0, maxOutputBytes);
              truncated = true;
            }
          } else {
            stderr += text;
            if (stderr.length > maxOutputBytes) {
              stderr = stderr.slice(0, maxOutputBytes);
              truncated = true;
            }
          }
        };

        const finish = (payload) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          ctx.signal?.removeEventListener('abort', onAbort);
          resolve({ stdout, stderr, truncated, timedOut, ...payload });
        };

        const killer = () => {
          if (!child.pid) return;
          if (process.platform === 'win32') {
            spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
          } else {
            try {
              process.kill(-child.pid, 'SIGKILL');
            } catch {
              child.kill('SIGKILL');
            }
          }
        };
        const onAbort = () => {
          timedOut = true;
          killer();
        };
        const timer = setTimeout(() => {
          timedOut = true;
          killer();
        }, limit);
        if (ctx.signal) {
          if (ctx.signal.aborted) onAbort();
          else ctx.signal.addEventListener('abort', onAbort, { once: true });
        }

        child.stdout?.on('data', (chunk) => collect(chunk, 'stdout'));
        child.stderr?.on('data', (chunk) => collect(chunk, 'stderr'));
        child.on('error', (error) => finish({ exitCode: null, error: error.message }));
        child.on('close', (code, signal) => finish({ exitCode: code, signal: signal ?? null }));
      });
    },
  });
}

export function httpTool({ timeoutMs = 15_000, maxBytes = 200_000, fetchImpl = globalThis.fetch } = {}) {
  return defineTool({
    name: 'http_get',
    description: 'Fetch an http(s) URL and return status, content type, and a text body excerpt (GET only).',
    parameters: {
      type: 'object',
      properties: { url: { type: 'string', minLength: 1 } },
      required: ['url'],
      additionalProperties: false,
    },
    async execute({ url }, ctx = {}) {
      let parsed;
      try {
        parsed = new URL(url);
      } catch {
        throw new ToolError(`Invalid URL "${url}"`);
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new ToolError(`Only http(s) URLs are allowed, got "${parsed.protocol}"`);
      }
      const signals = [AbortSignal.timeout(timeoutMs)];
      if (ctx.signal) signals.push(ctx.signal);
      let response;
      try {
        response = await fetchImpl(parsed, { method: 'GET', signal: AbortSignal.any(signals) });
      } catch (error) {
        if (error?.name === 'TimeoutError') {
          throw new TimeoutError(`http_get timed out after ${timeoutMs}ms`);
        }
        throw new ToolError(`http_get failed: ${error.message}`);
      }
      const text = await response.text();
      return {
        status: response.status,
        contentType: response.headers.get('content-type') ?? '',
        truncated: text.length > maxBytes,
        body: text.slice(0, maxBytes),
      };
    },
  });
}
