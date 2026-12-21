import { describe, expect, it, vi } from 'vitest';
import { Telegraf, Context } from 'telegraf';
import { createSetupPickupRouter } from './location-pickup.js';
import { createSetupFlow } from '../state/setup-flow.js';

const USER_ID = 987;

function context(message: Record<string, unknown>): Context {
  return {
    from: { id: USER_ID, is_bot: false, first_name: 'Test' },
    message,
    reply: vi.fn().mockResolvedValue(undefined),
  } as unknown as Context;
}

function settings() {
  return {
    getLocation: vi.fn(),
    setLocation: vi.fn().mockResolvedValue(undefined),
    clearLocation: vi.fn(),
    getNexusUsername: vi.fn(),
    setNexusUsername: vi.fn().mockResolvedValue(undefined),
    clearNexusUsername: vi.fn(),
    getMytableStore: vi.fn(),
    setMytableStore: vi.fn(),
    clearMytableStore: vi.fn(),
  };
}

describe('setup-pickup router', () => {
  it('keeps the Riot player name setup flow alive after invalid input', async () => {
    const setupFlow = createSetupFlow();
    const repo = settings();
    const router = createSetupPickupRouter({
      setupFlow,
      userSettingsRepository: repo,
      defaultRadiusKm: 25,
    });
    setupFlow.start(USER_ID, 'mytable-set-username');

    const next = vi.fn().mockResolvedValue(undefined);
    await router(context({ text: 'invalid<>username' }), next);

    expect(repo.setNexusUsername).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
    expect(setupFlow.consume(USER_ID)).toBe('mytable-set-username');
  });

  it('passes through another command and supports /cancel', async () => {
    const setupFlow = createSetupFlow();
    const repo = settings();
    const router = createSetupPickupRouter({
      setupFlow,
      userSettingsRepository: repo,
      defaultRadiusKm: 25,
    });
    setupFlow.start(USER_ID, 'mytable-set-username');

    const next = vi.fn().mockResolvedValue(undefined);
    await router(context({ text: '/help' }), next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(setupFlow.consume(USER_ID)).toBe('mytable-set-username');

    setupFlow.start(USER_ID, 'mytable-set-username');
    const cancelNext = vi.fn().mockResolvedValue(undefined);
    const cancelContext = context({ text: '/cancel' });
    await router(cancelContext, cancelNext);
    expect(cancelNext).not.toHaveBeenCalled();
    expect(setupFlow.consume(USER_ID)).toBeNull();
    expect(cancelContext.reply).toHaveBeenCalled();
  });

  it('saves a valid location with the configured radius', async () => {
    const setupFlow = createSetupFlow();
    const repo = settings();
    const router = createSetupPickupRouter({
      setupFlow,
      userSettingsRepository: repo,
      defaultRadiusKm: 25,
    });
    setupFlow.start(USER_ID, 'events-set-location');

    const next = vi.fn().mockResolvedValue(undefined);
    await router(context({ location: { latitude: 40, longitude: -3 } }), next);

    expect(next).not.toHaveBeenCalled();
    expect(repo.setLocation).toHaveBeenCalledWith(USER_ID, {
      latitude: 40,
      longitude: -3,
      radiusKm: 25,
    });
    expect(setupFlow.consume(USER_ID)).toBeNull();
  });

  it('works end-to-end through Telegraf handleUpdate without swallowing unrelated updates', async () => {
    const setupFlow = createSetupFlow();
    const repo = settings();
    const bot = new Telegraf('123456:TEST-TOKEN');
    bot.botInfo = {
      id: 123456,
      is_bot: true,
      first_name: 'TestBot',
      username: 'test_bot',
      can_join_groups: true,
      can_read_all_group_messages: false,
      supports_inline_queries: true,
    };
    const sentMessages: string[] = [];
    const downstreamTexts: string[] = [];

    bot.use((ctx, next) => {
      ctx.reply = vi.fn(async (text: string) => {
        sentMessages.push(text);
        return {} as never;
      }) as typeof ctx.reply;
      return next();
    });
    bot.use(createSetupPickupRouter({
      setupFlow,
      userSettingsRepository: repo,
      defaultRadiusKm: 50,
    }));
    bot.on('text', (ctx) => {
      downstreamTexts.push(ctx.message.text);
    });
    bot.on('message', (ctx) => {
      if ('location' in ctx.message) downstreamTexts.push('location');
    });

    // 1. /mytable set text pickup works through Telegraf middleware
    setupFlow.start(USER_ID, 'mytable-set-username');
    await bot.handleUpdate({
      update_id: 1,
      message: {
        message_id: 1,
        date: 1700000000,
        chat: { id: USER_ID, type: 'private', first_name: 'Test' },
        from: { id: USER_ID, is_bot: false, first_name: 'Test' },
        text: 'Alice#EUW',
      },
    });
    expect(repo.setNexusUsername).toHaveBeenCalledWith(USER_ID, 'Alice#EUW');
    expect(downstreamTexts).toEqual([]);

    // 2. /events set location pickup works through Telegraf middleware
    setupFlow.start(USER_ID, 'events-set-location');
    await bot.handleUpdate({
      update_id: 2,
      message: {
        message_id: 2,
        date: 1700000001,
        chat: { id: USER_ID, type: 'private', first_name: 'Test' },
        from: { id: USER_ID, is_bot: false, first_name: 'Test' },
        location: { latitude: 37.39, longitude: -5.99 },
      },
    });
    expect(repo.setLocation).toHaveBeenCalledWith(USER_ID, {
      latitude: 37.39,
      longitude: -5.99,
      radiusKm: 50,
    });
    expect(downstreamTexts).toEqual([]);

    // 3. Unrelated text and location updates fall through via next()
    await bot.handleUpdate({
      update_id: 3,
      message: {
        message_id: 3,
        date: 1700000002,
        chat: { id: USER_ID, type: 'private', first_name: 'Test' },
        from: { id: USER_ID, is_bot: false, first_name: 'Test' },
        text: 'hello world',
      },
    });
    await bot.handleUpdate({
      update_id: 4,
      message: {
        message_id: 4,
        date: 1700000003,
        chat: { id: USER_ID, type: 'private', first_name: 'Test' },
        from: { id: USER_ID, is_bot: false, first_name: 'Test' },
        location: { latitude: 10, longitude: 20 },
      },
    });
    expect(downstreamTexts).toEqual(['hello world', 'location']);
    expect(sentMessages.some((m) => m.includes('Alice#EUW'))).toBe(true);
    expect(sentMessages.some((m) => m.includes('Location saved'))).toBe(true);
  });
});
