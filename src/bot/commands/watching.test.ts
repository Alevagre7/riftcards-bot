import { describe, expect, it, vi } from 'vitest';
import { Context } from 'telegraf';
import { createWatchingCommand } from './watching.js';
import { IEventWatchManager } from '../services/event-watch-manager.js';

function manager(): IEventWatchManager {
  return {
    getStatus: vi.fn().mockResolvedValue(null),
    listStatuses: vi.fn().mockResolvedValue([]),
    refreshStatus: vi.fn(),
    refreshAllStatuses: vi.fn().mockResolvedValue([]),
    requestSubscription: vi.fn(),
    replaceSubscription: vi.fn(),
    stop: vi.fn(),
    stopAll: vi.fn().mockResolvedValue(0),
    list: vi.fn(),
  };
}

function ctx(text: string, type: 'private' | 'group' = 'private'): Context {
  return {
    from: { id: 7, is_bot: false, first_name: 'Test' },
    chat: { id: 7, type },
    message: { text },
    reply: vi.fn(),
  } as unknown as Context;
}

describe('createWatchingCommand', () => {
  it('shows an empty state with a browse button', async () => {
    const watchManager = manager();
    const command = createWatchingCommand({ watchManager, daysAhead: 7 });
    const context = ctx('/watching');

    await command(context);

    expect(context.reply).toHaveBeenCalledWith(
      'You are not watching anyone.',
      { reply_markup: { inline_keyboard: [[{ text: '📅 Browse events', callback_data: 'event:range:7' }]] } },
    );
  });

  it('stops the active watch through the canonical command', async () => {
    const watchManager = manager();
    watchManager.stop = vi.fn().mockResolvedValue({ kind: 'stopped' });
    const command = createWatchingCommand({ watchManager, daysAhead: 7 });
    const context = ctx('/watching stop');

    await command(context);

    expect(watchManager.stop).toHaveBeenCalledWith(7);
    expect(context.reply).toHaveBeenCalledWith('Watch stopped.');
  });

  it('rejects management commands in group chats', async () => {
    const watchManager = manager();
    const command = createWatchingCommand({ watchManager, daysAhead: 7 });
    const context = ctx('/watching', 'group');

    await command(context);

    expect(context.reply).toHaveBeenCalledWith('Watch management is available in a private chat with me.');
    expect(watchManager.listStatuses).not.toHaveBeenCalled();
  });

  it('supports stopping all watches via /watching stop all', async () => {
    const watchManager = manager();
    watchManager.stopAll = vi.fn().mockResolvedValue(3);
    const command = createWatchingCommand({ watchManager, daysAhead: 7 });
    const context = ctx('/watching stop all');

    await command(context);

    expect(watchManager.stopAll).toHaveBeenCalledWith(7);
    expect(context.reply).toHaveBeenCalledWith('Stopped 3 watches.');
  });

  it('prompts user to pick a watch when multiple are active on /watching stop', async () => {
    const now = new Date().toISOString();
    const watchManager = manager();
    const watchA = {
      telegramId: 7, revision: 'rev-1', eventId: 1, eventName: 'Event A', eventUsername: 'Alice',
      hasObservedPairing: false, lastSeenRound: null, lastSeenTable: null, lastSeenOpponent: null,
      lastSeenResult: null, createdAt: now, updatedAt: now, lastCheckedAt: null,
      consecutiveFailures: 0, consecutiveMissing: 0,
    };
    const watchB = { ...watchA, revision: 'rev-2', eventId: 2, eventName: 'Event B', eventUsername: 'Bob' };
    watchManager.stop = vi.fn().mockResolvedValue({ kind: 'multiple-active', watches: [watchA, watchB] });
    watchManager.listStatuses = vi.fn().mockResolvedValue([
      { watch: watchA, kind: 'waiting', live: null, refreshed: false, refreshError: false },
      { watch: watchB, kind: 'waiting', live: null, refreshed: false, refreshError: false },
    ]);
    const command = createWatchingCommand({ watchManager, daysAhead: 7 });
    const context = ctx('/watching stop');

    await command(context);

    expect(context.reply).toHaveBeenCalled();
    const [text, extra] = (context.reply as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(text).toContain('2 active watches');
    expect(text).toContain('Event A');
    expect(text).toContain('Event B');
    expect(extra.reply_markup.inline_keyboard.flat().some((b: { callback_data: string }) => b.callback_data === 'watch:stop:rev-1')).toBe(true);
    expect(extra.reply_markup.inline_keyboard.flat().some((b: { callback_data: string }) => b.callback_data === 'watch:stop:rev-2')).toBe(true);
  });
});
