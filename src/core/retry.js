import { abortReasonToError } from './errors.js';

/**
 * Exponential backoff with bounded jitter.
 * `attempt` starts at 1 for the delay after the first failure.
 */
export function backoffDelay(attempt, { baseMs = 200, maxMs = 5000, jitter = 0.2, rng = Math.random } = {}) {
  const exp = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt - 1));
  const spread = exp * jitter;
  return Math.max(0, Math.round(exp - spread + rng() * spread * 2));
}

export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortReasonToError(signal));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortReasonToError(signal));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
