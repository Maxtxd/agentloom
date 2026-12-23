import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  validateArgs,
  defineTool,
  ToolRegistry,
  fsTools,
  shellTool,
  httpTool,
  resolveInside,
  ToolError,
} from '../src/index.js';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agentloom-tools-'));
}

test('validateArgs covers the supported JSON-schema subset', () => {
  const schema = {
    type: 'object',
    properties: {
      name: { type: 'string', minLength: 2, maxLength: 5 },
      count: { type: 'integer', minimum: 1, maximum: 3 },
      mode: { type: 'string', enum: ['fast', 'safe'] },
      tags: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 2 },
      nested: { type: 'object', properties: { on: { type: 'boolean' } }, required: ['on'] },
    },
    required: ['name'],
    additionalProperties: false,
  };
  assert.equal(validateArgs(schema, { name: 'abc' }), null);
  assert.equal(validateArgs(schema, { name: 'ab', count: 2, mode: 'safe', tags: ['x'], nested: { on: true } }), null);
  assert.match(validateArgs(schema, {}), /missing required property "name"/);
  assert.match(validateArgs(schema, { name: 'a' }), /shorter than 2/);
  assert.match(validateArgs(schema, { name: 'abcdef' }), /longer than 5/);
  assert.match(validateArgs(schema, { name: 'ab', count: 1.5 }), /expected integer/);
  assert.match(validateArgs(schema, { name: 'ab', count: 0 }), /must be >= 1/);
  assert.match(validateArgs(schema, { name: 'ab', count: 9 }), /must be <= 3/);
  assert.match(validateArgs(schema, { name: 'ab', count: 2, mode: 'x' }), /must be one of/);
  assert.match(validateArgs(schema, { name: 'ab', tags: [] }), /needs at least 1 items/);
  assert.match(validateArgs(schema, { name: 'ab', tags: ['a', 'b', 'c'] }), /allows at most 2 items/);
  assert.match(validateArgs(schema, { name: 'ab', tags: [1] }), /\$\.tags\[0\]: expected string/);
  assert.match(validateArgs(schema, { name: 'ab', nested: {} }), /missing required property "on"/);
  assert.match(validateArgs(schema, { name: 'ab', extra: 1 }), /unexpected property "extra"/);
  assert.match(validateArgs(schema, { name: 'ab', count: '2' }), /expected integer/);
  assert.match(validateArgs({ type: 'object', properties: {}, additionalProperties: false }, { a: 1 }), /unexpected property/);
  assert.equal(validateArgs({ type: ['string', 'null'] }, null), null);
  assert.match(validateArgs({ type: ['string', 'null'] }, 5), /expected string \| null/);
});

test('defineTool validates the definition', () => {
  assert.throws(() => defineTool(null), ToolError);
  assert.throws(() => defineTool({ name: 'bad name', execute: () => 1 }), /name/);
  assert.throws(() => defineTool({ name: 'ok' }), /execute function/);
  const tool = defineTool({ name: 'ping', execute: () => 'pong' });
  assert.deepEqual(tool.parameters, { type: 'object', properties: {} });
  assert.equal(tool.description, '');
});

test('ToolRegistry registers, validates, and executes tools', async () => {
  const echo = defineTool({
    name: 'echo',
    parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false },
    execute: ({ text }) => `echo:${text}`,
  });
  const registry = new ToolRegistry([echo]);
  assert.deepEqual(registry.names(), ['echo']);
  assert.equal(registry.definitions()[0].name, 'echo');
  assert.equal(await registry.execute('echo', { text: 'hi' }), 'echo:hi');
  await assert.rejects(registry.execute('missing', {}), /Unknown tool "missing"/);
  await assert.rejects(registry.execute('echo', {}), /Invalid arguments for tool "echo": \$: missing required property "text"/);
  await assert.rejects(registry.execute('echo', { text: 'a', x: 1 }), /unexpected property "x"/);
  assert.throws(() => new ToolRegistry([echo, echo]), /Duplicate tool "echo"/);
});

test('fs tools read, write, and list inside the workspace root', async () => {
  const root = tempDir();
  const [readFile, writeFile, listDir] = fsTools({ root });
  const written = await writeFile.execute({ path: 'sub/note.txt', content: 'hello world' }, {});
  assert.deepEqual(written, { path: 'sub/note.txt', bytes: 11 });
  assert.equal(await readFile.execute({ path: 'sub/note.txt' }, {}), 'hello world');
  assert.equal(await readFile.execute({ path: 'sub/note.txt', maxBytes: 5 }, {}), 'hello\n[truncated at 5 chars]');
  const listing = await listDir.execute({ path: 'sub' }, {});
  assert.deepEqual(listing, [{ name: 'note.txt', type: 'file' }]);
  const top = await listDir.execute({}, {});
  assert.deepEqual(top, [{ name: 'sub', type: 'dir' }]);
});

test('fs tools refuse path traversal and missing files', async () => {
  const root = tempDir();
  const [readFile, writeFile] = fsTools({ root });
  assert.throws(() => resolveInside(root, '../escape.txt'), /escapes the workspace root/);
  assert.throws(() => resolveInside(root, 'a/../../escape.txt'), /escapes the workspace root/);
  assert.throws(() => resolveInside(root, path.parse(root).root), /escapes the workspace root/);
  await assert.rejects(writeFile.execute({ path: '../escape.txt', content: 'x' }, {}), /escapes the workspace root/);
  await assert.rejects(readFile.execute({ path: 'missing.txt' }, {}), ToolError);
  assert.equal(fs.existsSync(path.join(root, '..', 'escape.txt')), false);
});

test('shell tool runs commands and reports exit codes', async () => {
  const root = tempDir();
  const shell = shellTool({ root, timeoutMs: 10_000 });
  const ok = await shell.execute({ command: 'echo hello-agentloom' }, {});
  assert.equal(ok.exitCode, 0);
  assert.match(ok.stdout, /hello-agentloom/);
  assert.equal(ok.timedOut, false);
  assert.equal(ok.truncated, false);

  const failing = await shell.execute({ command: 'node -e "process.exit(3)"' }, {});
  assert.equal(failing.exitCode, 3);
});

test('shell tool kills a hung command on timeout', async () => {
  const root = tempDir();
  const shell = shellTool({ root, timeoutMs: 10_000 });
  const started = Date.now();
  const result = await shell.execute({ command: 'node -e "setTimeout(() => {}, 30000)"', timeoutMs: 300 }, {});
  assert.equal(result.timedOut, true);
  assert.ok(Date.now() - started < 5000, 'command should be killed promptly');
  assert.notEqual(result.exitCode, 0);
});

test('shell tool aborts when the context signal fires', async () => {
  const root = tempDir();
  const shell = shellTool({ root, timeoutMs: 30_000 });
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 200);
  const result = await shell.execute({ command: 'node -e "setTimeout(() => {}, 30000)"' }, { signal: controller.signal });
  assert.equal(result.timedOut, true);
});

test('http tool validates URLs and fetches through an injected fetch', async () => {
  let requested;
  const fakeFetch = async (url, init) => {
    requested = { url: String(url), method: init.method };
    return {
      status: 200,
      headers: new Headers({ 'content-type': 'text/plain' }),
      text: async () => 'x'.repeat(50),
    };
  };
  const tool = httpTool({ maxBytes: 10, fetchImpl: fakeFetch });
  const result = await tool.execute({ url: 'https://example.com/a' }, {});
  assert.equal(requested.method, 'GET');
  assert.equal(result.status, 200);
  assert.equal(result.truncated, true);
  assert.equal(result.body.length, 10);
  await assert.rejects(tool.execute({ url: 'file:///etc/passwd' }, {}), /Only http\(s\) URLs/);
  await assert.rejects(tool.execute({ url: 'not a url' }, {}), /Invalid URL/);
});
