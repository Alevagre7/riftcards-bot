import { Context, Markup } from 'telegraf';
import { ICardRepository } from '../../core/ports/card-repository.js';
import { escapeHtml, formatCardDetails } from '../formatters/card-formatter.js';
import { formatVersionLabel, sortByVersion } from '../formatters/card-label.js';
import { resolveHasVariants, sendCardPreview } from '../utils/send-card-preview.js';

interface CardActionDeps {
  cardRepository: ICardRepository;
}

export function createCardActionHandler(deps: CardActionDeps) {
  return async (ctx: Context) => {
    const data = ctx.callbackQuery && 'data' in ctx.callbackQuery ? ctx.callbackQuery.data : undefined;
    if (!data || !data.startsWith('card:')) return;

    await ctx.answerCbQuery();

    if (data.startsWith('card:details:')) {
      const cardId = data.slice('card:details:'.length);
      const card = await deps.cardRepository.getCardById(cardId);
      if (!card) {
        await ctx.reply('Card not found.');
        return;
      }
      await ctx.reply(formatCardDetails(card), { parse_mode: 'HTML' });
      return;
    }

    if (data.startsWith('card:variants:')) {
      const riftboundId = data.slice('card:variants:'.length);
      const variants = deps.cardRepository.getCardVariants
        ? await deps.cardRepository.getCardVariants(riftboundId)
        : [];
      if (variants.length === 0) {
        await ctx.reply('No variants found for this card.');
        return;
      }
      const sorted = sortByVersion(variants);
      const buttons = sorted
        .filter((v) => Buffer.byteLength(`card:${v.id}`) <= 64)
        .map((v) => [
          Markup.button.callback(
            `${v.name} [${formatVersionLabel(v)}]`,
            `card:${v.id}`,
          ),
        ]);
      if (buttons.length === 0) {
        await ctx.reply('No variants available to display.');
        return;
      }
      const title = escapeHtml(sorted[0]!.name);
      await ctx.reply(
        `<b>${title}</b> — Prints (${sorted.length}):`,
        {
          parse_mode: 'HTML',
          ...Markup.inlineKeyboard(buttons),
        },
      );
      return;
    }

    const cardId = data.slice(5);
    const card = await deps.cardRepository.getCardById(cardId);
    if (!card) {
      await ctx.reply('Card not found.');
      return;
    }

    const showVariants = await resolveHasVariants(deps.cardRepository, card);
    await sendCardPreview(ctx, card, { showVariants });
  };
}
