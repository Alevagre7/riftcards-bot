import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Context } from 'telegraf';
import { createAdminCommand } from './admin.js';
import { IEventWatchManager } from '../services/event-watch-manager.js';

function mockWatchManager(): IEventWatchManager {
  return {
    list: vi.fn().mockResolvedValue([]),
    getStatus: vi.fn(),
    listStatuses: vi.fn().mockResolvedValue([]),
    refreshStatus: vi.fn(),
    refreshAllStatuses: vi.fn().mockResolvedValue([]),
    requestSubscription: vi.fn(),
    replaceSubscription: vi.fn(),
    stop: vi.fn(),
    stopAll: vi.fn().mockResolvedValue(0),
  };
}

function makeCtx(overrides?: Partial<Context>): Context {
  return {
    from: { id: 123, is_bot: false, first_name: 'Test' },
    reply: vi.fn(),
    ...overrides,
  } as unknown as Context;
}

describe('createAdminCommand', () => {
  it('rejects non-admin users', async () => {
    const ctx = makeCtx({ from: { id: 999, is_bot: false, first_name: 'Hacker' } });
    const watchManager = mockWatchManager();
    const cmd = createAdminCommand({
      watchManager,
      adminTelegramIds: [123],
    });

    await cmd(ctx);

    expect(ctx.reply).toHaveBeenCalledWith('This command is restricted.');
    expect(watchManager.list).not.toHaveBeenCalled();
  });

  it('shows "No active watches" when list is empty', async () => {
    const ctx = makeCtx();
    const watchManager = mockWatchManager();
    const cmd = createAdminCommand({
      watchManager,
      adminTelegramIds: [123],
    });

    await cmd(ctx);

    expect(ctx.reply).toHaveBeenCalledWith('No active watches.');
  });

  it('lists active watches with Stop buttons', async () => {
    const ctx = makeCtx();
    const watchManager = mockWatchManager();
    watchManager.list = vi.fn().mockResolvedValue([
      {
        telegramId: 1,
        revision: 'revision-1',
        eventId: 735205,
        eventName: 'Test Event',
        eventUsername: 'Alice',
        hasObservedPairing: true,
        lastSeenRound: 2,
        lastSeenTable: 3,
        lastSeenOpponent: 'Bob',
        lastSeenResult: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        lastCheckedAt: new Date().toISOString(),
        consecutiveFailures: 0,
        consecutiveMissing: 0,
      },
    ]);

    const cmd = createAdminCommand({
      watchManager,
      adminTelegramIds: [123],
    });

    await cmd(ctx);

    expect(ctx.reply).toHaveBeenCalled();
    const callArgs = (ctx.reply as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(callArgs[0]).toContain('Alice');
    expect(callArgs[0]).toContain('Test Event');
    expect(callArgs[1]?.reply_markup?.inline_keyboard[0]?.[0]?.text).toBe('Stop');
  });

  it('renders live health dashboard for riftapi including snapshot age and watcher backoff', async () => {
    const ctx = makeCtx();
    const watchManager = mockWatchManager();
    watchManager.list = vi.fn().mockResolvedValue([
      {
        telegramId: 1,
        revision: 'rev-1',
        eventId: 735205,
        eventName: 'Local',
        eventUsername: 'Alice',
        hasObservedPairing: false,
        lastSeenRound: null,
        lastSeenTable: null,
        lastSeenOpponent: null,
        lastSeenResult: null,
        createdAt: '2026-12-21T00:00:00.000Z',
        updatedAt: '2026-12-21T00:00:00.000Z',
        lastCheckedAt: null,
        consecutiveFailures: 0,
        consecutiveMissing: 0,
      },
    ]);
    const cardRepository = {
      getHealth: vi.fn().mockResolvedValue({
        status: 'ok',
        degraded: false,
        snapshot: {
          publishedAt: '2026-12-21T00:50:00.000Z',
          cardCount: 1234,
          buildId: 'b1',
        },
        lastAttempt: {
          attemptedAt: '2026-12-21T00:50:00.000Z',
          status: 'ok',
          error: null,
        },
      }),
    };
    const cmd = createAdminCommand({
      watchManager,
      adminTelegramIds: [123],
      cardRepository: cardRepository as never,
      cardSource: 'riftapi',
      getWatcherHealth: () => ({
        activeBackoffCount: 1,
        failingEvents: [
          {
            eventId: 735205,
            consecutiveFailures: 3,
            nextRetryAt: '2026-12-21T01:05:00.000Z',
            inBackoff: true,
          },
        ],
      }),
      now: () => new Date('2026-12-21T01:00:00.000Z'),
    });

    await cmd(ctx);

    const text = (ctx.reply as ReturnType<typeof vi.fn>).mock.calls[0]![0] as string;
    expect(text).toContain('Health');
    expect(text).toContain('riftapi — ok (degraded: no)');
    expect(text).toContain('1234 cards');
    expect(text).toContain('10m ago');
    expect(text).toContain('Active watches: 1');
    expect(text).toContain('1 failing event(s) (1 in backoff)');
    expect(text).toContain('event 735205: 3 failures (backoff)');
  });

  it('degrades gracefully when riftapi /health fails or CARD_SOURCE=riftcodex', async () => {
    const watchManager = mockWatchManager();

    const riftapiCtx = makeCtx();
    await createAdminCommand({
      watchManager,
      adminTelegramIds: [123],
      cardSource: 'riftapi',
      cardRepository: { getHealth: vi.fn().mockRejectedValue(new Error('down')) } as never,
    })(riftapiCtx);
    expect((riftapiCtx.reply as ReturnType<typeof vi.fn>).mock.calls[0]![0]).toContain('unreachable');

    const codexCtx = makeCtx();
    await createAdminCommand({
      watchManager,
      adminTelegramIds: [123],
      cardSource: 'riftcodex',
    })(codexCtx);
    expect((codexCtx.reply as ReturnType<typeof vi.fn>).mock.calls[0]![0]).toContain('riftcodex (no /health endpoint)');
  });
});
