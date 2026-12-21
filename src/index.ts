import 'dotenv/config';
import { Telegraf, Context } from 'telegraf';
import { loadConfig } from './config.js';
import { logger, setLogLevel } from './utils/logger.js';
import { startHealthHeartbeat } from './utils/health-heartbeat.js';
import { RiftapiAdapter } from './infrastructure/apis/riftapi.adapter.js';
import { RiftcodexAdapter } from './infrastructure/apis/riftcodex.adapter.js';
import { RiftboundV2Adapter } from './infrastructure/apis/riftbound-v2.adapter.js';
import { PlayRiftboundAdapter } from './infrastructure/apis/playriftbound.adapter.js';
import { ProviderEventRepository } from './infrastructure/apis/provider-event-repository.js';
import { PlayRiftboundTableAdapter } from './infrastructure/apis/playriftbound-table.adapter.js';
import type { EventId } from './core/entities/event-id.js';
import { encodeEventId } from './bot/utils/event-callback-codec.js';
import { INexusTableRepository } from './core/ports/nexus-table-repository.js';
import { ICardRepository } from './core/ports/card-repository.js';
import { IUserSettingsRepository } from './core/ports/user-settings-repository.js';
import { EventLocation, IEventRepository } from './core/ports/event-repository.js';
import { IEventListingRepository } from './core/ports/event-listing-repository.js';
import { IEventWatchRepository } from './core/ports/event-watch-repository.js';
import { errorHandler } from './bot/middleware/error-handler.js';
import { createStartCommand } from './bot/commands/start.js';
import { createHelpCommand } from './bot/commands/help.js';
import { createCardCommand } from './bot/commands/card.js';
import { createRandomCommand } from './bot/commands/random.js';
import { createSearchCommand } from './bot/commands/search.js';
import { createSetsCommand } from './bot/commands/sets.js';
import { createEventsCommand } from './bot/commands/events.js';
import { createMytableCommand } from './bot/commands/mytable.js';
import { createNewCommand } from './bot/commands/new.js';
import { createAdminCommand } from './bot/commands/admin.js';
import { createWatchingCommand } from './bot/commands/watching.js';
import { createEventWatcher } from './bot/services/event-watcher.js';
import { createEventWatchManager } from './bot/services/event-watch-manager.js';
import { createInlineQueryHandler } from './bot/inline-query.js';
import { createCardActionHandler } from './bot/actions/callbacks.js';
import { createNewActionHandler } from './bot/actions/new-callback.js';
import { createEventActionHandler } from './bot/actions/event-callback.js';
import { createEventNavigationContext } from './bot/state/event-navigation-context.js';
import { createSetupFlow } from './bot/state/setup-flow.js';
import { createSetupPickupRouter } from './bot/handlers/location-pickup.js';
import { openDatabase } from './infrastructure/persistence/open-database.js';
import { SqliteUserSettingsRepository } from './infrastructure/persistence/sqlite-user-settings-repository.js';
import { SqliteEventWatchRepository } from './infrastructure/persistence/sqlite-event-watch-repository.js';
import { KM_PER_MILE } from './utils/units.js';

function userId(ctx: Context): string {
  return ctx.from?.id?.toString() ?? 'unknown';
}

function buildCardRepository(config: ReturnType<typeof loadConfig>): ICardRepository {
  const common = {
    timeoutMs: config.apiTimeoutMs,
    retryAttempts: config.apiRetryAttempts,
  };
  switch (config.cardSource) {
    case 'riftapi':
      return new RiftapiAdapter({ baseUrl: config.riftapiBaseUrl!, ...common });
    case 'riftcodex':
      return new RiftcodexAdapter({ baseUrl: config.riftcodexBaseUrl!, ...common });
  }
}

async function main() {
  const config = loadConfig();
  setLogLevel(config.logLevel);
  const cardRepository = buildCardRepository(config);

  // New events and live data are read directly from Riot. Numeric UVS
  // references retain their original provider; Riot failures never fall back.
  const riotEvents = new PlayRiftboundAdapter({
    baseUrl: config.playriftboundBaseUrl,
    timeoutMs: config.apiTimeoutMs,
    retryAttempts: config.apiRetryAttempts,
  });
  const legacyEvents = new RiftboundV2Adapter({
    baseUrl: config.riftboundV2BaseUrl,
    timeoutMs: config.apiTimeoutMs,
    retryAttempts: config.apiRetryAttempts,
  });
  const eventListingRepository: IEventListingRepository = riotEvents;
  const eventRepository: IEventRepository = new ProviderEventRepository(riotEvents, legacyEvents);
  const defaultLocation: EventLocation = {
    latitude: config.eventsLatitude,
    longitude: config.eventsLongitude,
    numMiles: config.eventsRadiusKm * KM_PER_MILE,
  };
  const eventNavigationContext = createEventNavigationContext();
  const setupFlow = createSetupFlow();

  const bot = new Telegraf(config.telegramBotToken);

  // Open the SQLite store
  const db = openDatabase(config.userSettingsDbPath);
  const userSettingsRepository: IUserSettingsRepository =
    new SqliteUserSettingsRepository(db);
  const stopHeartbeat = startHealthHeartbeat(db);

  // Event watch repository
  const eventWatchRepository: IEventWatchRepository =
    new SqliteEventWatchRepository(db);

  // /mytable uses a separately selected store and public Riot rosters.
  const nexusTableRepository: INexusTableRepository = new PlayRiftboundTableAdapter({
    eventRepository: riotEvents,
    eventListingRepository: riotEvents,
  });

  // Build the event watcher service (background polling)
  const notify = async (
    telegramId: number,
    notification: { body: string; eventId: EventId; revision: string; canStop: boolean },
  ): Promise<void> => {
    const buttons = [[
      { text: '\uD83D\uDCC5 View event', callback_data: `event:${encodeEventId(notification.eventId)}` },
    ]];
    if (notification.canStop) {
      buttons.push([
        { text: '\uD83D\uDED1 Stop watching', callback_data: `watch:stop:${notification.revision}` },
      ]);
    }
    await bot.telegram.sendMessage(telegramId, notification.body, {
      reply_markup: { inline_keyboard: buttons },
    });
  };
  const notifyAdmin = config.adminTelegramIds.length > 0
    ? async (message: string): Promise<void> => {
        await Promise.allSettled(
          config.adminTelegramIds.map((adminId) => bot.telegram.sendMessage(adminId, message)),
        );
      }
    : undefined;
  const eventWatcher = createEventWatcher({
    watchRepository: eventWatchRepository,
    eventRepository,
    defaultLocation,
    notify,
    ...(notifyAdmin ? { notifyAdmin } : {}),
    intervalMs: config.nexusWatcherIntervalMs,
  });
  const watchManager = createEventWatchManager({
    watchRepository: eventWatchRepository,
    eventRepository,
    defaultLocation,
    ...(config.nexusWatcherEnabled ? {
      onWatchChanged: () => {
        eventWatcher.tick().catch((error) => {
          logger.error('[event-watcher] immediate watch poll failed', { error: String(error) });
        });
      },
    } : {}),
  });

  bot.use((ctx, next) => {
    const ts = new Date().toISOString();
    const user = userId(ctx);

    if (ctx.message && 'text' in ctx.message && typeof ctx.message.text === 'string') {
      logger.info(`[${ts}] user=${user} text="${ctx.message.text.slice(0, 120)}"`);
    } else if (ctx.callbackQuery && 'data' in ctx.callbackQuery) {
      logger.info(`[${ts}] user=${user} callback=${ctx.callbackQuery.data}`);
    } else if (ctx.inlineQuery) {
      logger.info(`[${ts}] user=${user} inline="${ctx.inlineQuery.query.slice(0, 120)}"`);
    }

    return next();
  });

  bot.use(errorHandler());

  await bot.telegram.setMyCommands([
    { command: 'start', description: 'Welcome and quick intro' },
    { command: 'help', description: 'Full command list and examples' },
    { command: 'card', description: 'Look up a card by name or ID' },
    { command: 'search', description: 'Search cards with filters' },
    { command: 'random', description: 'Get a random card' },
    { command: 'sets', description: 'List available card sets' },
    { command: 'events', description: 'Upcoming events near your saved location' },
    { command: 'watching', description: 'See and manage your active event watches' },
    { command: 'mytable', description: 'See your current Riot event pairing' },
    { command: 'new', description: 'Cards spoiled today or last N days (UTC)' },
    { command: 'admin', description: 'Live health and active event watches' },
  ]);

  bot.command('start', createStartCommand());
  bot.command('help', createHelpCommand());
  bot.command('card', createCardCommand({ cardRepository }));
  bot.command('search', createSearchCommand({ cardRepository }));
  bot.command('random', createRandomCommand({ cardRepository }));
  bot.command('sets', createSetsCommand({ cardRepository }));
  bot.command(
    'events',
    createEventsCommand({
      eventNavigationContext,
      setupFlow,
      eventRepository,
      eventListingRepository,
      userSettingsRepository,
      defaultLocation,
      defaultRadiusKm: config.eventsRadiusKm,
      daysAhead: config.eventsDaysAhead,
      watchManager,
    }),
  );
  bot.command(
    'mytable',
    createMytableCommand({
      nexusTableRepository,
      userSettingsRepository,
      eventRepository: riotEvents,
      eventListingRepository: riotEvents,
      defaultLocation,
      setupFlow,
    }),
  );
  bot.command('new', createNewCommand({ cardRepository }));
  bot.command(
    'watching',
    createWatchingCommand({
      watchManager,
      daysAhead: config.eventsDaysAhead,
    }),
  );
  bot.command(
    'admin',
    createAdminCommand({
      watchManager,
      adminTelegramIds: config.adminTelegramIds,
      cardRepository,
      cardSource: config.cardSource,
      getWatcherHealth: () => eventWatcher.getHealthSummary(),
    }),
  );

  bot.on('inline_query', createInlineQueryHandler({ cardRepository }));

  // Single injected setup-pickup router that always calls next() when unhandled.
  bot.use(
    createSetupPickupRouter({
      setupFlow,
      userSettingsRepository,
      defaultRadiusKm: config.eventsRadiusKm,
    }),
  );

  bot.action(/^card:(.+)$/, createCardActionHandler({ cardRepository }));
  bot.action(/^new:show-all(?::\d+)?$/, createNewActionHandler({ cardRepository }));
  bot.action(
    /^(event:.+|watch:.+|wps:.+|wpr:.+|mst:.+|admin:stop:\d+:.+)$/,
    createEventActionHandler({
      eventNavigationContext,
      eventRepository,
      watchManager,
      userSettingsRepository,
      eventListingRepository,
      defaultLocation,
      daysAhead: config.eventsDaysAhead,
      adminTelegramIds: config.adminTelegramIds,
    }),
  );

  // Start the background watcher BEFORE launch: telegraf's launch()
  // awaits the long-polling loop, which never resolves.
  if (config.nexusWatcherEnabled) {
    eventWatcher.start();
  }

  const shutdown = (signal: NodeJS.Signals): void => {
    logger.info(`Received ${signal}; shutting down`);
    stopHeartbeat();
    eventWatcher.stop();
    bot.stop(signal);
    if (db.open) db.close();
  };

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  if (config.webhookUrl) {
    await bot.launch({
      webhook: {
        domain: config.webhookUrl,
        port: config.port,
      },
    });
    logger.info(`Bot running in webhook mode on port ${config.port}`);
  } else {
    await bot.launch();
    logger.info('Bot running in polling mode');
  }
}

main().catch((error) => {
  logger.error('Failed to start bot:', { error: String(error) });
  process.exit(1);
});
