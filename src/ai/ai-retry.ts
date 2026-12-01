import { AiProviderTimeoutError, isRetryableAiError } from './ai-errors';
import { setTimeout as delay } from 'node:timers/promises';

/**
 * Bounded retry helper (Phase 4, spec 28).
 *
 * Retries ONLY transient failures (network / 429 / 5xx). Never retries:
 * - invalid credentials / bad requests (AiProviderError retryable=false)
 * - invalid structured output (AiInvalidResponseError)
 * - timeouts (each attempt is already bounded; re-running a full timeout
 *   would multiply worst-case latency — documented decision)
 *
 * Backoff: exponential (base * 2^n) capped, with the delay function
 * injectable so unit tests run without real sleeping.
 */
export interface RetryOptions {
  /** Additional attempts after the first (0 = single attempt). */
  maxRetries: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Injectable full-jitter source; production samples each retry independently. */
  random?: () => number;
  signal?: AbortSignal;
}

export async function withBoundedRetries<T>(
  fn: (attempt: number) => Promise<T>,
  options: RetryOptions,
): Promise<T> {
  const maxRetries = Math.max(0, Math.floor(options.maxRetries));
  const base = options.baseDelayMs ?? 500;
  const cap = options.maxDelayMs ?? 8000;
  const { signal } = options;
  const sleep = options.sleep ?? ((ms: number) => delay(ms, undefined, { signal }));

  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    signal?.throwIfAborted();
    try {
      return await fn(attempt);
    } catch (err) {
      signal?.throwIfAborted();
      lastError = err;
      const isLast = attempt === maxRetries;
      if (isLast || !isRetryableAiError(err)) throw err;
      const random=(options.random??Math.random)();
      if(!Number.isFinite(random)||random<0||random>1)throw new Error('Invalid retry jitter source.');
      const delay = Math.floor(Math.min(cap, base * 2 ** attempt)*random);
      try {
        await sleep(delay);
      } catch (sleepError) {
        signal?.throwIfAborted();
        throw sleepError;
      }
    }
  }
  /* istanbul ignore next — loop always returns or throws */
  throw lastError;
}

/**
 * Race a promise against a hard deadline. The timer ALWAYS clears so
 * Node is never kept alive by a dangling handle. Rejection of the worked
 * promise is preserved when it settles first.
 */
export async function withTimeout<T>(
  run: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  parent?: AbortSignal,
): Promise<T> {
  const controller = new AbortController();
  const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
  signal.throwIfAborted();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
      timer = setTimeout(() => controller.abort(new AiProviderTimeoutError(timeoutMs)), timeoutMs);
    });
    return await Promise.race([
      deadline,
      Promise.resolve().then(() => run(signal)),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}
