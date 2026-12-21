// Single injected setup-pickup middleware router for interactive bot setup flows.
// Always calls `next()` when an incoming update is not handled by a pending flow,
// preventing one listener from swallowing updates meant for downstream handlers.

import { Context, Markup, MiddlewareFn } from 'telegraf';
import { IUserSettingsRepository } from '../../core/ports/user-settings-repository.js';
import type { SetupFlow } from '../state/setup-flow.js';
import { NEXUS_USERNAME_RE } from '../utils/nexus-username.js';

export interface SetupPickupRouterDeps {
  readonly setupFlow: SetupFlow;
  readonly userSettingsRepository: IUserSettingsRepository;
  readonly defaultRadiusKm: number;
}

async function handleLocationMessage(
  ctx: Context,
  location: { latitude: number; longitude: number },
  userId: number,
  deps: SetupPickupRouterDeps,
): Promise<boolean> {
  const flow = deps.setupFlow.peek(userId);
  if (flow !== 'events-set-location') return false;

  const { latitude, longitude } = location;
  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    latitude < -90 ||
    latitude > 90 ||
    longitude < -180 ||
    longitude > 180
  ) {
    deps.setupFlow.start(userId, flow);
    await ctx.reply('That location pin is invalid. Please send another one.');
    return true;
  }

  deps.setupFlow.consume(userId);
  await deps.userSettingsRepository.setLocation(userId, {
    latitude,
    longitude,
    radiusKm: deps.defaultRadiusKm,
  });
  await ctx.reply(
    'Location saved! Use /events to find upcoming events near you.',
    Markup.removeKeyboard(),
  );
  return true;
}

async function handleTextMessage(
  ctx: Context,
  text: string,
  userId: number,
  deps: SetupPickupRouterDeps,
): Promise<boolean> {
  const flow = deps.setupFlow.peek(userId);
  if (flow !== 'mytable-set-username') return false;

  const username = text.trim();
  if (/^\/cancel(?:@\w+)?$/i.test(username)) {
    deps.setupFlow.cancel(userId);
    await ctx.reply('Setup cancelled.', Markup.removeKeyboard());
    return true;
  }
  // Do not let another command consume the pending setup flow. Let it pass through.
  if (username.startsWith('/')) return false;

  if (!NEXUS_USERNAME_RE.test(username)) {
    deps.setupFlow.start(userId, flow);
    await ctx.reply(
      'Invalid player name or Riot ID. Use a name or name#tag (letters, numbers, spaces, _, -, and .; up to 64 characters).',
    );
    return true;
  }

  deps.setupFlow.consume(userId);
  await deps.userSettingsRepository.setNexusUsername(userId, username);
  await ctx.reply(
    `Player name saved as "${username}". Use /mytable to see the pairing at your selected store.`,
    Markup.removeKeyboard(),
  );
  return true;
}

export function createSetupPickupRouter(deps: SetupPickupRouterDeps): MiddlewareFn<Context> {
  return async (ctx, next) => {
    const userId = ctx.from?.id;
    const message = ctx.message as
      | { location?: { latitude: number; longitude: number }; text?: string }
      | undefined;

    if (userId != null && message) {
      if (message.location) {
        const handled = await handleLocationMessage(ctx, message.location, userId, deps);
        if (handled) return;
      } else if (typeof message.text === 'string') {
        const handled = await handleTextMessage(ctx, message.text, userId, deps);
        if (handled) return;
      }
    }

    return next();
  };
}
