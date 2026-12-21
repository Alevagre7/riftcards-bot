import { Context } from 'telegraf';
import { Card } from '../../core/entities/card.js';
import { escapeHtml } from '../formatters/card-formatter.js';
import { toTelegramCardImageUrl } from './telegram-card-image-url.js';

export function cardDetailsCallback(cardId: string): string | null {
  const data = `card:details:${cardId}`;
  return Buffer.byteLength(data) <= 64 ? data : null;
}

export async function sendCardPreview(ctx: Context, card: Card): Promise<void> {
  const detailsData = cardDetailsCallback(card.id);
  const replyMarkup = detailsData
    ? { reply_markup: { inline_keyboard: [[{ text: 'Details', callback_data: detailsData }]] } }
    : undefined;

  if (card.imageUrl) {
    await ctx.replyWithPhoto(toTelegramCardImageUrl(card.imageUrl), {
      caption: escapeHtml(card.name),
      parse_mode: 'HTML',
      ...(replyMarkup ?? {}),
    });
  } else {
    await ctx.reply(escapeHtml(card.name), {
      parse_mode: 'HTML',
      ...(replyMarkup ?? {}),
    });
  }
}
