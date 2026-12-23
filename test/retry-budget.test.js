import test from 'node:test';
import assert from 'node:assert/strict';
import { backoffDelay, sleep, Budget, BudgetExceededError, AbortError } from '../src/index.js';

test('backoffDelay grows exponentially and is capped', () => {
  const opts = { baseMs: 100, maxMs: 500, jitter: 0.2, rng: () => 0.5 };
  assert.equal(backoffDelay(1, opts), 100);
  assert.equal(backoffDelay(2, opts), 200);
  assert.equal(backoffDelay(3, opts), 400);
  assert.equal(backoffDelay(4, opts), 500);
  assert.equal(backoffDelay(10, opts), 500);
});

test('backoffDelay respects jitter bounds', () => {
  const low = backoffDelay(3, { baseMs: 100, maxMs: 10_000, jitter: 0.2, rng: () => 0 });
  const high = backoffDelay(3, { baseMs: 100, maxMs: 10_000, jitter: 0.2, rng: () => 1 });
  assert.equal(low, 320);
  assert.equal(high, 480);
});

test('sleep resolves after the delay', async () => {
  const started = Date.now();
  await sleep(15);
  assert.ok(Date.now() - started >= 10);
});

test('sleep rejects when the signal aborts', async () => {
  const controller = new AbortController();
  const promise = sleep(10_000, controller.signal);
  controller.abort(new AbortError('stop'));
  await assert.rejects(promise, (error) => error instanceof AbortError && error.code === 'E_ABORT');
  await assert.rejects(sleep(10, controller.signal), AbortError);
});

test('Budget accumulates usage and enforces token limits', () => {
  const budget = new Budget({ maxTokens: 100 });
  budget.addUsage({ inputTokens: 10, outputTokens: 5 }, 'm');
  assert.equal(budget.totalTokens, 15);
  assert.throws(
    () => budget.addUsage({ inputTokens: 90, outputTokens: 1 }),
    (error) => error instanceof BudgetExceededError && error.code === 'E_BUDGET',
  );
  assert.equal(budget.totalTokens, 106);
});

test('Budget computes cost from a pricing table', () => {
  // Pricing is USD per million tokens: $1/M input, $2/M output.
  const budget = new Budget({
    maxCostUSD: 0.001,
    pricing: { model: { input: 1, output: 2 } },
  });
  // 0.5M input * $1/M + 0.1M output * $2/M = $0.5 + $0.2 = $0.7, over the $0.001 cap.
  assert.throws(
    () => budget.addUsage({ inputTokens: 500_000, outputTokens: 100_000 }, 'model'),
    (error) => error instanceof BudgetExceededError && /Cost budget exceeded/.test(error.message),
  );
  assert.ok(budget.costUSD > 0.6 && budget.costUSD < 0.8);

  const under = new Budget({ maxCostUSD: 1, pricing: { model: { input: 1, output: 2 } } });
  under.addUsage({ inputTokens: 100_000, outputTokens: 10_000 }, 'model');
  assert.ok(under.costUSD > 0.1 && under.costUSD < 0.15);
});

test('Budget enforces the wall-clock limit with an injected clock', () => {
  let now = 1000;
  const budget = new Budget({ maxWallMs: 500, now: () => now });
  budget.check();
  now = 1600;
  assert.throws(() => budget.check(), /Wall-clock budget exceeded/);
  assert.equal(budget.snapshot().elapsedMs, 600);
});
