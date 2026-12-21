// Admin command — lists active watches with Stop buttons.

import { Context } from 'telegraf';
import { IEventWatchManager } from '../services/event-watch-manager.js';
import { formatAdminWatchList } from '../formatters/admin-watch-formatter.js';

export interface AdminCommandDeps {
  watchManager: IEventWatchManager;
  adminTelegramIds: number[];
}

export function createAdminCommand(deps: AdminCommandDeps) {
  return async (ctx: Context) => {
    const userId = ctx.from?.id;
    if (userId == null || !deps.adminTelegramIds.includes(userId)) {
      await ctx.reply('This command is restricted.');
      return;
    }

    const watches = await deps.watchManager.list();
    const { body, buttons } = formatAdminWatchList(watches);
    if (buttons.length === 0) {
      await ctx.reply(body);
      return;
    }

    await ctx.reply(body, {
      reply_markup: { inline_keyboard: buttons },
    });
  };
}
