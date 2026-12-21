// /new — the spoiled-cards command. Surfaces every Card whose
// upstream `metadata.updated_on` falls in the selected UTC window:
//   - /new       → today (UTC)
//   - /new <N>   → last N UTC days (1–30, inclusive of today)
//
// Prefers server-side `cardRepository.getUpdatedCards(since, ...)`
// (supported by riftapi via GET /cards?updated_since=...). Falls
// back cleanly to a bounded Set scan when the repository does not
// implement `getUpdatedCards`.
//
// Presentation:
//   - 0 cards:    empty-state message naming the 03:00 UTC sync.
//   - 1–10 cards: single MediaGroup of all cards.
//   - >10 cards:  first 5 photos + a "Show all" inline button. The
//                 callback re-fetches fresh data and groups the full
//                 list in MediaGroups of up to 10 (Telegram's limit).

import { Context, Markup } from 'telegraf';
import { ICardRepository } from '../../core/ports/card-repository.js';
import { Card } from '../../core/entities/card.js';
import { stripCommand } from '../utils/strip-command.js';
import { toTelegramCardImageUrl } from '../utils/telegram-card-image-url.js';

interface NewCommandDeps {
  cardRepository: ICardRepository;
  now?: () => Date;
}

const ALBUM_LIMIT = 10;
const PREVIEW_COUNT = 5;
const SET_FETCH_CONCURRENCY = 4;
const UPDATED_PAGE_SIZE = 100;
const MAX_UPDATED_PAGES = 5;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
export const MAX_NEW_DAYS = 30;

export function startOfUtcDay(now: Date): Date {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0),
  );
}

export function windowStartUtc(now: Date, days: number): Date {
  const today = startOfUtcDay(now);
  return new Date(today.getTime() - (days - 1) * MS_PER_DAY);
}

export function parseNewDays(rawArgs: string): number | null {
  const trimmed = rawArgs.trim();
  if (!trimmed) return 1;
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_NEW_DAYS) return null;
  return parsed;
}

export function isToday(card: Card, todayUtcMidnight: Date): boolean {
  if (!card.updatedOn) return false;
  const updatedAt = Date.parse(card.updatedOn);
  if (!Number.isFinite(updatedAt)) return false;

  const nextUtcMidnight = new Date(todayUtcMidnight.getTime());
  nextUtcMidnight.setUTCDate(nextUtcMidnight.getUTCDate() + 1);
  return updatedAt >= todayUtcMidnight.getTime() && updatedAt < nextUtcMidnight.getTime();
}

function isSince(card: Card, since: Date, endExclusive: Date): boolean {
  if (!card.updatedOn) return false;
  const updatedAt = Date.parse(card.updatedOn);
  if (!Number.isFinite(updatedAt)) return false;
  return updatedAt >= since.getTime() && updatedAt < endExclusive.getTime();
}

async function fetchUpdatedViaServer(
  cardRepository: ICardRepository,
  since: Date,
  endExclusive: Date,
): Promise<Card[]> {
  const matched: Card[] = [];
  for (let page = 1; page <= MAX_UPDATED_PAGES; page += 1) {
    const result = await cardRepository.getUpdatedCards!(since, {
      limit: UPDATED_PAGE_SIZE,
      page,
    });
    for (const c of result.cards) {
      if (isSince(c, since, endExclusive)) matched.push(c);
    }
    if (!result.hasMore || result.cards.length === 0) break;
  }
  matched.sort((a, b) => (b.updatedOn ?? '').localeCompare(a.updatedOn ?? ''));
  return matched;
}

async function fetchSetCardsUpdatedSince(
  cardRepository: ICardRepository,
  setCode: string,
  since: Date,
  endExclusive: Date,
): Promise<Card[]> {
  const matched: Card[] = [];
  let page = 1;
  let pagesFetched = 0;
  while (pagesFetched < 1000) {
    const result = await cardRepository.getCardsBySet(setCode, page, 100);
    pagesFetched += 1;
    for (const c of result.cards) {
      if (isSince(c, since, endExclusive)) matched.push(c);
    }
    if (!result.hasMore || result.cards.length === 0) break;
    page += 1;
  }
  return matched;
}

async function fetchUpdatedInWindow(
  cardRepository: ICardRepository,
  now: Date,
  days: number,
): Promise<Card[]> {
  const since = windowStartUtc(now, days);
  const endExclusive = new Date(startOfUtcDay(now).getTime() + MS_PER_DAY);

  if (cardRepository.getUpdatedCards) {
    return fetchUpdatedViaServer(cardRepository, since, endExclusive);
  }

  const sets = await cardRepository.getSets();
  const out: Card[] = [];
  for (let offset = 0; offset < sets.length; offset += SET_FETCH_CONCURRENCY) {
    const batch = sets.slice(offset, offset + SET_FETCH_CONCURRENCY);
    const batchResults = await Promise.all(
      batch.map((set) => fetchSetCardsUpdatedSince(cardRepository, set.code, since, endExclusive)),
    );
    for (const cards of batchResults) out.push(...cards);
  }
  out.sort((a, b) => (b.updatedOn ?? '').localeCompare(a.updatedOn ?? ''));
  return out;
}

function withImages(cards: Card[]): Card[] {
  return cards.filter((c): c is Card & { imageUrl: string } => Boolean(c.imageUrl));
}

function windowLabel(days: number): string {
  return days === 1 ? 'today' : `in the last ${days} days`;
}

async function sendAlbum(ctx: Context, cards: Card[]): Promise<void> {
  const media = cards
    .filter((c) => c.imageUrl)
    .map((c) => ({
      type: 'photo' as const,
      media: toTelegramCardImageUrl(c.imageUrl as string),
      caption: c.name,
    }));
  if (media.length === 0) return;
  await ctx.replyWithMediaGroup(media);
}

export function createNewCommand(deps: NewCommandDeps) {
  const nowFn = deps.now ?? (() => new Date());
  return async (ctx: Context) => {
    const text =
      ctx.message && 'text' in ctx.message && typeof ctx.message.text === 'string'
        ? ctx.message.text
        : '';
    const args = stripCommand(text, 'new');
    const days = parseNewDays(args);
    if (days === null) {
      await ctx.reply(`Usage: /new [days]\n\nExamples: /new (today UTC), /new 7 (1–${MAX_NEW_DAYS} days).`);
      return;
    }

    await ctx.sendChatAction('typing');

    const allCards = await fetchUpdatedInWindow(deps.cardRepository, nowFn(), days);
    const cards = withImages(allCards);

    if (cards.length === 0) {
      await ctx.reply(`No new cards ${windowLabel(days)}. Try again after the 03:00 UTC sync.`);
      return;
    }

    if (cards.length <= ALBUM_LIMIT) {
      await sendAlbum(ctx, cards);
      return;
    }

    const callbackData = days === 1 ? 'new:show-all' : `new:show-all:${days}`;
    await sendAlbum(ctx, cards.slice(0, PREVIEW_COUNT));
    await ctx.reply(
      `Showing ${PREVIEW_COUNT} of ${cards.length} new cards ${windowLabel(days)}.`,
      Markup.inlineKeyboard([
        [Markup.button.callback('Show all', callbackData)],
      ]),
    );
  };
}

export async function reRenderAll(
  ctx: Context,
  cardRepository: ICardRepository,
  days = 1,
  now: Date = new Date(),
): Promise<void> {
  await ctx.sendChatAction('typing');
  const allCards = await fetchUpdatedInWindow(cardRepository, now, days);
  const cards = withImages(allCards);

  if (cards.length === 0) {
    await ctx.reply(`No new cards ${windowLabel(days)}. Try again after the 03:00 UTC sync.`);
    return;
  }

  for (let i = 0; i < cards.length; i += ALBUM_LIMIT) {
    const chunk = cards.slice(i, i + ALBUM_LIMIT);
    await sendAlbum(ctx, chunk);
  }
}
