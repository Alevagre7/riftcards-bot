import { Context } from 'telegraf';
import type { InlineKeyboardButton } from '@telegraf/types/markup.js';
import { Card } from '../../core/entities/card.js';
import { ICardRepository } from '../../core/ports/card-repository.js';
import { escapeHtml } from '../formatters/card-formatter.js';
import { toTelegramCardImageUrl } from './telegram-card-image-url.js';

export function cardDetailsCallback(cardId: string): string | null {
  const data = `card:details:${cardId}`;
  return Buffer.byteLength(data) <= 64 ? data : null;
}

export function cardVariantsCallback(riftboundId: string): string | null {
  const data = `card:variants:${riftboundId}`;
  return Buffer.byteLength(data) <= 64 ? data : null;
}

export async function resolveHasVariants(
  cardRepository: Pick<ICardRepository, 'getCardVariants'>,
  card: Card,
): Promise<boolean> {
  if (!card.riftboundId || !cardRepository.getCardVariants) return false;
  if (!cardVariantsCallback(card.riftboundId)) return false;
  try {
    const variants = await cardRepository.getCardVariants(card.riftboundId);
    return variants.length > 1;
  } catch {
    return false;
  }
}

export interface SendCardPreviewOptions {
  readonly showVariants?: boolean;
}

export async function sendCardPreview(
  ctx: Context,
  card: Card,
  options?: SendCardPreviewOptions,
): Promise<void> {
  const row: InlineKeyboardButton[] = [];
  const detailsData = cardDetailsCallback(card.id);
  if (detailsData) {
    row.push({ text: 'Details', callback_data: detailsData });
  }
  if (options?.showVariants && card.riftboundId) {
    const variantsData = cardVariantsCallback(card.riftboundId);
    if (variantsData) {
      row.push({ text: 'Variants', callback_data: variantsData });
    }
  }
  const replyMarkup = row.length > 0
    ? { reply_markup: { inline_keyboard: [row] } }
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
