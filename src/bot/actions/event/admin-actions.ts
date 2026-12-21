import { Context } from 'telegraf';
import { formatAdminWatchList } from '../../formatters/admin-watch-formatter.js';
import type { EventActionDeps } from './types.js';

export async function handleAdminStop(
  ctx: Context,
  deps: EventActionDeps,
  targetTelegramId: number,
  revision: string,
): Promise<void> {
  const adminId = ctx.from?.id;
  if (adminId == null || !deps.adminTelegramIds.includes(adminId)) {
    await ctx.reply('This command is restricted.');
    return;
  }

  await deps.watchManager.stop(targetTelegramId, revision);

  const watches = await deps.watchManager.list();
  const { body, buttons } = formatAdminWatchList(watches);
  if (buttons.length === 0) {
    await ctx.editMessageText(body);
    return;
  }

  await ctx.editMessageText(body, {
    reply_markup: { inline_keyboard: buttons },
  });
}
