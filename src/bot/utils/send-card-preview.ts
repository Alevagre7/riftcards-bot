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

const IMAGE_FALLBACK_TIMEOUT_MS = 10_000;
const MAX_IMAGE_FALLBACK_BYTES = 10 * 1024 * 1024;

function isTelegramMediaFetchError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const resp = (error as { response?: { description?: string } }).response;
  const message = `${resp?.description ?? ''} ${(error as { message?: string }).message ?? ''}`;
  return (
    message.includes('WEBPAGE_CURL_FAILED') ||
    message.includes('WEBPAGE_MEDIA_EMPTY') ||
    message.includes('WRONG_FILE_TYPE') ||
    message.includes('failed to get HTTP URL content') ||
    message.includes('wrong type of the web page content')
  );
}

async function fetchImageBuffer(url: string): Promise<Buffer | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), IMAGE_FALLBACK_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0 || buf.length > MAX_IMAGE_FALLBACK_BYTES) return null;
    return buf;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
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

  const extra = {
    caption: escapeHtml(card.name),
    parse_mode: 'HTML' as const,
    ...(replyMarkup ?? {}),
  };

  if (card.imageUrl) {
    const url = toTelegramCardImageUrl(card.imageUrl);
    try {
      await ctx.replyWithPhoto(url, extra);
      return;
    } catch (err) {
      if (!isTelegramMediaFetchError(err)) throw err;
    }
    const buf = await fetchImageBuffer(url);
    if (buf) {
      try {
        await ctx.replyWithPhoto({ source: buf }, extra);
        return;
      } catch (err) {
        if (!isTelegramMediaFetchError(err)) throw err;
      }
    }
  }

  await ctx.reply(escapeHtml(card.name), {
    parse_mode: 'HTML',
    ...(replyMarkup ?? {}),
  });
}
