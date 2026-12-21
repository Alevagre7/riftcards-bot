import { afterEach, describe, expect, it, vi } from 'vitest';
import { Context } from 'telegraf';
import { DomainError } from '../../core/errors/base-error.js';
import { errorHandler } from './error-handler.js';

class UserFacingError extends DomainError {
  readonly code = 'USER_FACING';
  readonly isUserFacing = true;
}

describe('errorHandler', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('passes through when next() resolves', async () => {
    const reply = vi.fn();
    const ctx = { from: { id: 1 }, updateType: 'message', reply } as unknown as Context;
    const next = vi.fn().mockResolvedValue(undefined);

    await errorHandler()(ctx, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(reply).not.toHaveBeenCalled();
  });

  it('replies with the message for user-facing DomainError', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const reply = vi.fn().mockResolvedValue(undefined);
    const ctx = { from: { username: 'alice', id: 1 }, updateType: 'message', reply } as unknown as Context;

    await errorHandler()(ctx, async () => {
      throw new UserFacingError('Rate limit reached.');
    });

    expect(reply).toHaveBeenCalledWith('⚠️ Rate limit reached.');
  });

  it('replies with generic message for unexpected errors and swallows reply failures', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const reply = vi.fn().mockRejectedValue(new Error('chat blocked'));
    const ctx = { from: { id: 42 }, updateType: 'callback_query', reply } as unknown as Context;

    await expect(
      errorHandler()(ctx, async () => {
        throw new Error('boom');
      }),
    ).resolves.toBeUndefined();

    expect(reply).toHaveBeenCalledWith('⚠️ Something went wrong. Please try again later.');
  });
});
