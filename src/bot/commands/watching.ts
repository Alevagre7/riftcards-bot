import { Context } from 'telegraf';
import { IEventWatchManager, MAX_WATCHES_PER_USER } from '../services/event-watch-manager.js';
import {
  formatEventWatchList,
  formatEventWatchStatus,
  formatNoEventWatch,
} from '../formatters/event-watch-formatter.js';
import { stripCommand } from '../utils/strip-command.js';

export interface WatchingCommandDeps {
  readonly watchManager: IEventWatchManager;
  readonly daysAhead: number;
  readonly now?: () => Date;
}

function isPrivateChat(ctx: Context): boolean {
  return ctx.chat?.type === 'private';
}

export async function renderWatching(ctx: Context, deps: WatchingCommandDeps): Promise<void> {
  if (!isPrivateChat(ctx)) {
    await ctx.reply('Watch management is available in a private chat with me.');
    return;
  }
  const userId = ctx.from?.id;
  if (userId == null) {
    await ctx.reply('Could not identify your account. Please try again.');
    return;
  }
  const statuses = await deps.watchManager.listStatuses(userId);
  if (statuses.length === 0) {
    const empty = formatNoEventWatch(deps.daysAhead);
    await ctx.reply(empty.body, { reply_markup: { inline_keyboard: empty.buttons } });
    return;
  }
  const options = {
    now: deps.now?.() ?? new Date(),
    daysAhead: deps.daysAhead,
    maxWatches: deps.watchManager.maxWatchesPerUser ?? MAX_WATCHES_PER_USER,
  };
  const result = statuses.length === 1 && statuses[0]
    ? formatEventWatchStatus(statuses[0], options)
    : formatEventWatchList(statuses, options);
  await ctx.reply(result.body, {
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: result.buttons },
  });
}

export function createWatchingCommand(deps: WatchingCommandDeps) {
  return async (ctx: Context): Promise<void> => {
    const text =
      ctx.message && 'text' in ctx.message && typeof ctx.message.text === 'string'
        ? ctx.message.text
        : '';
    const args = stripCommand(text, 'watching').trim().toLowerCase();
    if (args !== '' && args !== 'stop' && args !== 'stop all') {
      await ctx.reply('Usage: /watching, /watching stop, or /watching stop all');
      return;
    }
    if (args === 'stop' || args === 'stop all') {
      if (!isPrivateChat(ctx)) {
        await ctx.reply('Watch management is available in a private chat with me.');
        return;
      }
      const userId = ctx.from?.id;
      if (userId == null) {
        await ctx.reply('Could not identify your account. Please try again.');
        return;
      }
      if (args === 'stop all') {
        const count = await deps.watchManager.stopAll(userId);
        await ctx.reply(
          count === 0
            ? 'You are not watching anyone.'
            : `Stopped ${count} watch${count === 1 ? '' : 'es'}.`,
        );
        return;
      }
      const result = await deps.watchManager.stop(userId);
      switch (result.kind) {
        case 'stopped':
          await ctx.reply('Watch stopped.');
          return;
        case 'multiple-active': {
          const statuses = await deps.watchManager.listStatuses(userId);
          const list = formatEventWatchList(statuses, {
            now: deps.now?.() ?? new Date(),
            daysAhead: deps.daysAhead,
            maxWatches: deps.watchManager.maxWatchesPerUser ?? MAX_WATCHES_PER_USER,
          });
          await ctx.reply(
            `You have ${result.watches.length} active watches. Tap Stop next to the one to remove, or use /watching stop all.\n\n${list.body}`,
            {
              parse_mode: 'HTML',
              reply_markup: { inline_keyboard: list.buttons },
            },
          );
          return;
        }
        case 'no-active-watch':
          await ctx.reply('You are not watching anyone.');
          return;
        case 'stale':
          await ctx.reply('That watch is no longer active.');
          return;
      }
    }
    await renderWatching(ctx, deps);
  };
}
