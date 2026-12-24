import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dashboardState } from './state.js';
import { VERSION } from '../version.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(HERE, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

function directorySignature(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return '';
  }
  const parts = [];
  for (const entry of entries) {
    if (!entry.endsWith('.jsonl')) continue;
    try {
      const stat = fs.statSync(path.join(dir, entry));
      parts.push(`${entry}:${stat.size}:${Math.trunc(stat.mtimeMs)}`);
    } catch {
      // File vanished between readdir and stat; the next tick will settle it.
    }
  }
  parts.sort();
  return parts.join('|');
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': MIME['.json'],
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(text),
  });
  res.end(text);
}

/**
 * Local dashboard server for Agentloom journals.
 *
 * Routes:
 *   GET /                    the single-page office UI
 *   GET /app.js, /office.js  static front-end modules
 *   GET /api/state?run=file  current dashboard state (newest run by default)
 *   GET /api/events?run=file Server-Sent Events stream of state snapshots
 *   GET /api/health          liveness probe
 */
export function createDashboardServer({
  dir,
  publicDir = PUBLIC_DIR,
  version = VERSION,
  pollMs = 350,
  keepAliveMs = 15000,
} = {}) {
  if (!dir) throw new Error('createDashboardServer requires a dir');
  const runsDir = path.resolve(dir);
  fs.mkdirSync(runsDir, { recursive: true });

  const clients = new Map(); // res -> { run }
  let lastSignature = directorySignature(runsDir);
  let dirWatcher = null;
  let pollTimer = null;
  let pingTimer = null;
  let debounce = null;

  function stateFor(run) {
    return dashboardState({ dir: runsDir, run });
  }

  function broadcast() {
    if (clients.size === 0) return;
    lastSignature = directorySignature(runsDir);
    for (const [res, client] of clients) {
      try {
        const payload = JSON.stringify(stateFor(client.run));
        res.write(`event: state\ndata: ${payload}\n\n`);
      } catch {
        clients.delete(res);
      }
    }
  }

  function scheduleBroadcast() {
    if (debounce) return;
    debounce = setTimeout(() => {
      debounce = null;
      const next = directorySignature(runsDir);
      if (next !== lastSignature) broadcast();
    }, 60);
  }

  function startWatching() {
    try {
      dirWatcher = fs.watch(runsDir, () => scheduleBroadcast());
      dirWatcher.on('error', () => {});
    } catch {
      // fs.watch is best-effort; polling covers platforms where it fails.
    }
    pollTimer = setInterval(() => {
      const next = directorySignature(runsDir);
      if (next !== lastSignature) broadcast();
    }, pollMs);
    pingTimer = setInterval(() => {
      for (const res of clients.keys()) {
        try {
          res.write(': ping\n\n');
        } catch {
          clients.delete(res);
        }
      }
    }, keepAliveMs);
    pollTimer.unref?.();
    pingTimer.unref?.();
  }

  function stopWatching() {
    try {
      dirWatcher?.close();
    } catch {
      // already closed
    }
    dirWatcher = null;
    if (pollTimer) clearInterval(pollTimer);
    if (pingTimer) clearInterval(pingTimer);
    if (debounce) clearTimeout(debounce);
    pollTimer = null;
    pingTimer = null;
    debounce = null;
  }

  function serveStatic(req, res, pathname) {
    let rel;
    try {
      rel = decodeURIComponent(pathname);
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('bad request');
      return;
    }
    if (rel === '/') rel = '/index.html';
    const resolved = path.resolve(publicDir, `.${rel}`);
    const inside = resolved === publicDir || resolved.startsWith(publicDir + path.sep);
    if (!inside) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('forbidden');
      return;
    }
    fs.readFile(resolved, (error, data) => {
      if (error) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('not found');
        return;
      }
      const type = MIME[path.extname(resolved).toLowerCase()] ?? 'application/octet-stream';
      res.writeHead(200, {
        'Content-Type': type,
        'Cache-Control': rel === '/index.html' ? 'no-store' : 'no-cache',
        'Content-Length': data.length,
      });
      res.end(req.method === 'HEAD' ? undefined : data);
    });
  }

  function handleEvents(req, res, url) {
    const run = url.searchParams.get('run') || null;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 1500\n\n');
    clients.set(res, { run });
    try {
      const payload = JSON.stringify(stateFor(run));
      res.write(`event: state\ndata: ${payload}\n\n`);
    } catch {
      // Client vanished mid-handshake; cleanup happens on close.
    }
    const cleanup = () => clients.delete(res);
    req.on('close', cleanup);
    req.on('error', cleanup);
    res.on('error', cleanup);
  }

  const server = http.createServer((req, res) => {
    let url;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      sendJson(res, 400, { error: 'bad url' });
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' });
      res.end('method not allowed');
      return;
    }
    if (url.pathname === '/api/health') {
      sendJson(res, 200, { ok: true, version, dir: runsDir });
      return;
    }
    if (url.pathname === '/api/state') {
      const run = url.searchParams.get('run') || null;
      sendJson(res, 200, stateFor(run));
      return;
    }
    if (url.pathname === '/api/events') {
      handleEvents(req, res, url);
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      sendJson(res, 404, { error: 'unknown endpoint' });
      return;
    }
    serveStatic(req, res, url.pathname);
  });

  function listen(port = 0, host = '127.0.0.1', { retries = 10 } = {}) {
    return new Promise((resolve, reject) => {
      let attempt = 0;
      const tryListen = (candidate) => {
        const onError = (error) => {
          server.off('listening', onListening);
          if (error.code === 'EADDRINUSE' && port !== 0 && attempt < retries) {
            attempt += 1;
            tryListen(candidate + 1);
            return;
          }
          reject(error);
        };
        const onListening = () => {
          server.off('error', onError);
          const address = server.address();
          const actualPort = typeof address === 'object' && address ? address.port : candidate;
          resolve({ port: actualPort, host, url: `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${actualPort}/` });
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(candidate, host);
      };
      tryListen(port);
    });
  }

  function close() {
    stopWatching();
    for (const res of clients.keys()) {
      try {
        res.end();
      } catch {
        // already gone
      }
    }
    clients.clear();
    return new Promise((resolve) => {
      if (!server.listening) {
        resolve();
        return;
      }
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  }

  return {
    server,
    dir: runsDir,
    startWatching,
    stopWatching,
    broadcast,
    listen,
    close,
  };
}
