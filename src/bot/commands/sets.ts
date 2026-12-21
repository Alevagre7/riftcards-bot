import { Context } from 'telegraf';
import type { ICardRepository } from '../../core/ports/card-repository.js';
import { escapeHtml } from '../formatters/card-formatter.js';
import { joinTelegramLines } from '../utils/telegram-text.js';

export interface SetsCommandDeps {
  cardRepository: ICardRepository;
}

export function createSetsCommand(deps: SetsCommandDeps) {
  return async (ctx: Context) => {
    await ctx.sendChatAction('typing');
    const sets = await deps.cardRepository.getSets();
    if (sets.length === 0) {
      await ctx.reply('No sets available right now.');
      return;
    }

    const lines = ['<b>Riftbound Sets</b>', ''];
    for (const set of sets) {
      const parts = [`<b>${escapeHtml(set.name)}</b> (${escapeHtml(set.code.toUpperCase())})`];
      if (set.cardCount != null) parts.push(`${set.cardCount} cards`);
      if (set.releaseDate) parts.push(escapeHtml(set.releaseDate.slice(0, 10)));
      lines.push(`\u2022 ${parts.join(' \u00B7 ')}`);
    }

    await ctx.reply(joinTelegramLines(lines), { parse_mode: 'HTML' });
  };
}
