import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchWithRetry } from './api-client.js';

describe('fetchWithRetry', () => {
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns 2xx and non-retryable 4xx responses immediately', async () => {
    fetchSpy.mockResolvedValueOnce(new Response('not found', { status: 404 }));
    const sleep = vi.fn().mockResolvedValue(undefined);

    const response = await fetchWithRetry('https://example.test/item', { retries: 3, sleep });

    expect(response.status).toBe(404);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('retries HTTP 5xx responses with exponential backoff', async () => {
    fetchSpy
      .mockResolvedValueOnce(new Response('bad gateway', { status: 502 }))
      .mockResolvedValueOnce(new Response('unavailable', { status: 503 }))
      .mockResolvedValueOnce(new Response('ok', { status: 200 }));
    const sleep = vi.fn().mockResolvedValue(undefined);

    const response = await fetchWithRetry('https://example.test/item', { retries: 3, sleep });

    expect(response.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([1000, 2000]);
  });

  it('returns the final 5xx response when retries are exhausted', async () => {
    fetchSpy
      .mockResolvedValueOnce(new Response('fail', { status: 502 }))
      .mockResolvedValueOnce(new Response('fail', { status: 502 }));
    const sleep = vi.fn().mockResolvedValue(undefined);

    const response = await fetchWithRetry('https://example.test/item', { retries: 2, sleep });

    expect(response.status).toBe(502);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it('retries HTTP 429 respecting Retry-After capped at maxRetryAfterMs', async () => {
    fetchSpy
      .mockResolvedValueOnce(new Response('rate limited', { status: 429, headers: { 'Retry-After': '3' } }))
      .mockResolvedValueOnce(new Response('rate limited', { status: 429, headers: { 'Retry-After': '999' } }))
      .mockResolvedValueOnce(new Response('ok', { status: 200 }));
    const sleep = vi.fn().mockResolvedValue(undefined);

    const response = await fetchWithRetry('https://example.test/item', {
      retries: 3,
      maxRetryAfterMs: 5_000,
      sleep,
    });

    expect(response.status).toBe(200);
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([3000, 5000]);
  });

  it('retries thrown network errors', async () => {
    fetchSpy
      .mockRejectedValueOnce(new Error('ECONNRESET'))
      .mockResolvedValueOnce(new Response('ok', { status: 200 }));
    const sleep = vi.fn().mockResolvedValue(undefined);

    const response = await fetchWithRetry('https://example.test/item', { retries: 2, sleep });

    expect(response.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([1000]);
  });
});
