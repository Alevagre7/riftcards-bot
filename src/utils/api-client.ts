interface FetchOptions extends RequestInit {
  timeout?: number;
  retries?: number;
  maxRetryAfterMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const DEFAULT_MAX_RETRY_AFTER_MS = 10_000;

function isRetryableStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599);
}

function parseRetryAfterMs(headerValue: string | null, maxMs: number): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(Math.round(seconds * 1000), maxMs);
    }
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.min(Math.max(0, dateMs - Date.now()), maxMs);
  }
  return null;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function fetchWithRetry(url: string, options: FetchOptions = {}): Promise<Response> {
  const {
    timeout = 10000,
    retries = 3,
    maxRetryAfterMs = DEFAULT_MAX_RETRY_AFTER_MS,
    sleep = defaultSleep,
    ...fetchOptions
  } = options;

  for (let attempt = 1; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeout);

    try {
      const response = await fetch(url, { ...fetchOptions, signal: controller.signal });
      clearTimeout(timeoutId);

      if (!isRetryableStatus(response.status) || attempt === retries) {
        return response;
      }

      const retryAfterMs = parseRetryAfterMs(response.headers.get('Retry-After'), maxRetryAfterMs);
      const backoffMs = retryAfterMs ?? Math.min(Math.pow(2, attempt - 1) * 1000, maxRetryAfterMs);
      await response.body?.cancel().catch(() => undefined);
      await sleep(backoffMs);
    } catch (error) {
      clearTimeout(timeoutId);
      if (attempt === retries) throw error;

      const backoffMs = Math.min(Math.pow(2, attempt - 1) * 1000, maxRetryAfterMs);
      await sleep(backoffMs);
    }
  }

  throw new Error('Unreachable');
}
