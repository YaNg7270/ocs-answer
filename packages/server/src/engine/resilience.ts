import type { CircuitBreakerSnapshot } from '@ocs-answer/shared';

export interface CircuitBreakerConfig {
  failureThreshold: number;
  cooldownMs: number;
}

interface BreakerEntry {
  consecutiveFailures: number;
  totalFailures: number;
  totalSuccesses: number;
  openedAt: number | null;
  lastError: string | null;
  lastFailureAt: string | null;
  lastSuccessAt: string | null;
}

export class CircuitBreakerRegistry {
  private readonly entries = new Map<string, BreakerEntry>();

  private getOrCreate(providerId: string): BreakerEntry {
    let entry = this.entries.get(providerId);
    if (!entry) {
      entry = {
        consecutiveFailures: 0,
        totalFailures: 0,
        totalSuccesses: 0,
        openedAt: null,
        lastError: null,
        lastFailureAt: null,
        lastSuccessAt: null
      };
      this.entries.set(providerId, entry);
    }
    return entry;
  }

  canExecute(providerId: string, config: CircuitBreakerConfig): boolean {
    const entry = this.entries.get(providerId);
    if (!entry || entry.openedAt === null) {
      return true;
    }
    const elapsed = Date.now() - entry.openedAt;
    return elapsed >= config.cooldownMs;
  }

  recordSuccess(providerId: string): void {
    const entry = this.getOrCreate(providerId);
    entry.consecutiveFailures = 0;
    entry.totalSuccesses += 1;
    entry.openedAt = null;
    entry.lastError = null;
    entry.lastSuccessAt = new Date().toISOString();
  }

  recordFailure(providerId: string, errorMessage: string, config: CircuitBreakerConfig): void {
    const entry = this.getOrCreate(providerId);
    entry.consecutiveFailures += 1;
    entry.totalFailures += 1;
    entry.lastError = errorMessage;
    entry.lastFailureAt = new Date().toISOString();
    if (entry.consecutiveFailures >= Math.max(1, config.failureThreshold)) {
      entry.openedAt = Date.now();
    }
  }

  reset(providerId: string): void {
    this.entries.delete(providerId);
  }

  getSnapshot(providerId: string, config: CircuitBreakerConfig): CircuitBreakerSnapshot {
    const entry = this.entries.get(providerId);
    if (!entry) {
      return {
        state: 'closed',
        consecutiveFailures: 0,
        totalFailures: 0,
        totalSuccesses: 0,
        nextRetryAt: null,
        lastError: null
      };
    }

    let state: CircuitBreakerSnapshot['state'] = 'closed';
    let nextRetryAt: string | null = null;

    if (entry.openedAt !== null) {
      const retryTs = entry.openedAt + config.cooldownMs;
      if (Date.now() >= retryTs) {
        state = 'half-open';
      } else {
        state = 'open';
        nextRetryAt = new Date(retryTs).toISOString();
      }
    }

    return {
      state,
      consecutiveFailures: entry.consecutiveFailures,
      totalFailures: entry.totalFailures,
      totalSuccesses: entry.totalSuccesses,
      nextRetryAt,
      lastError: entry.lastError
    };
  }
}

export class ConcurrencyLimiter {
  private active = 0;
  private maxConcurrency: number;
  private readonly queue: Array<() => void> = [];

  constructor(maxConcurrency = 5) {
    this.maxConcurrency = Math.max(1, maxConcurrency);
  }

  setLimit(limit: number): void {
    this.maxConcurrency = Math.max(1, limit);
    this.drain();
  }

  getStats(): { active: number; queued: number; maxConcurrency: number } {
    return {
      active: this.active,
      queued: this.queue.length,
      maxConcurrency: this.maxConcurrency
    };
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrency) {
      await new Promise<void>((resolve) => {
        this.queue.push(resolve);
      });
    } else {
      this.active += 1;
    }
    try {
      return await fn();
    } finally {
      this.active -= 1;
      this.drain();
    }
  }

  private drain(): void {
    while (this.active < this.maxConcurrency && this.queue.length > 0) {
      const next = this.queue.shift();
      if (next) {
        this.active += 1;
        next();
      }
    }
  }
}

export class RetryableHttpError extends Error {
  readonly status: number;
  readonly retryAfterMs?: number;

  constructor(message: string, status: number, retryAfterMs?: number) {
    super(message);
    this.name = 'RetryableHttpError';
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export function isRetryableError(err: unknown): boolean {
  if (err instanceof RetryableHttpError) {
    return err.status === 429 || err.status >= 500;
  }
  if (err instanceof Error) {
    if (err.name === 'AbortError' || err.name === 'TimeoutError') {
      return false;
    }
    const msg = err.message.toLowerCase();
    return (
      msg.includes('fetch failed') ||
      msg.includes('econnreset') ||
      msg.includes('etimedout') ||
      msg.includes('socket hang up')
    );
  }
  return false;
}

export async function retryWithBackoff<T>(
  operation: (attempt: number, signal: AbortSignal) => Promise<T>,
  options: {
    maxRetries: number;
    baseDelayMs: number;
    timeoutMs: number;
    parentSignal?: AbortSignal;
  }
): Promise<T> {
  let lastError: unknown;
  const totalAttempts = Math.max(1, options.maxRetries + 1);

  for (let attempt = 1; attempt <= totalAttempts; attempt++) {
    if (options.parentSignal?.aborted) {
      throw new Error('Request aborted');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(new Error(`Timeout after ${options.timeoutMs}ms`));
    }, options.timeoutMs);

    const onParentAbort = () => controller.abort(options.parentSignal?.reason);
    options.parentSignal?.addEventListener('abort', onParentAbort, { once: true });

    try {
      const result = await operation(attempt, controller.signal);
      clearTimeout(timer);
      options.parentSignal?.removeEventListener('abort', onParentAbort);
      return result;
    } catch (err) {
      clearTimeout(timer);
      options.parentSignal?.removeEventListener('abort', onParentAbort);
      lastError = err;

      const canRetry =
        attempt < totalAttempts &&
        !options.parentSignal?.aborted &&
        isRetryableError(err);

      if (!canRetry) {
        throw err;
      }

      const retryAfter = err instanceof RetryableHttpError ? err.retryAfterMs : undefined;
      const jitter = Math.floor(Math.random() * 120);
      const delayMs =
        retryAfter !== undefined
          ? Math.min(retryAfter, 5000)
          : Math.min(options.baseDelayMs * 2 ** (attempt - 1) + jitter, 4000);

      await new Promise<void>((resolve, reject) => {
        const delayTimer = setTimeout(() => {
          options.parentSignal?.removeEventListener('abort', abortWait);
          resolve();
        }, delayMs);
        const abortWait = () => {
          clearTimeout(delayTimer);
          reject(new Error('Request aborted'));
        };
        options.parentSignal?.addEventListener('abort', abortWait, { once: true });
      });
    }
  }

  throw lastError ?? new Error('Operation failed');
}
