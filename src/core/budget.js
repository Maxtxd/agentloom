import { BudgetExceededError } from './errors.js';

/**
 * Tracks token, cost, and wall-clock spend across an entire run, including
 * nested subagents. Every model call checks the budget before and after.
 *
 * `pricing` maps model name -> USD per million tokens: { input, output }.
 */
export class Budget {
  constructor({
    maxTokens = Infinity,
    maxCostUSD = Infinity,
    maxWallMs = Infinity,
    pricing = {},
    now = () => Date.now(),
  } = {}) {
    this.limits = { maxTokens, maxCostUSD, maxWallMs };
    this.pricing = pricing;
    this.now = now;
    this.startedAt = now();
    this.inputTokens = 0;
    this.outputTokens = 0;
    this.totalTokens = 0;
    this.costUSD = 0;
  }

  addUsage(usage = {}, model = null) {
    const input = Number(usage.inputTokens ?? 0);
    const output = Number(usage.outputTokens ?? 0);
    this.inputTokens += input;
    this.outputTokens += output;
    this.totalTokens += input + output;
    const price = model ? this.pricing[model] : undefined;
    if (price) {
      this.costUSD += (input * (price.input ?? 0) + output * (price.output ?? 0)) / 1_000_000;
    }
    this.check();
    return this.snapshot();
  }

  // Throws before work starts or as soon as a limit is crossed.
  check() {
    const elapsedMs = this.now() - this.startedAt;
    if (this.totalTokens > this.limits.maxTokens) {
      throw new BudgetExceededError(
        `Token budget exceeded: ${this.totalTokens} > ${this.limits.maxTokens}`,
      );
    }
    if (this.costUSD > this.limits.maxCostUSD) {
      throw new BudgetExceededError(
        `Cost budget exceeded: $${this.costUSD.toFixed(6)} > $${this.limits.maxCostUSD}`,
      );
    }
    if (elapsedMs > this.limits.maxWallMs) {
      throw new BudgetExceededError(
        `Wall-clock budget exceeded: ${elapsedMs}ms > ${this.limits.maxWallMs}ms`,
      );
    }
  }

  snapshot() {
    return {
      inputTokens: this.inputTokens,
      outputTokens: this.outputTokens,
      totalTokens: this.totalTokens,
      costUSD: this.costUSD,
      elapsedMs: this.now() - this.startedAt,
      limits: { ...this.limits },
    };
  }
}
