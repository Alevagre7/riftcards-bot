// /new — the daily-spoiled-cards command. Surfaces every Card
// whose upstream `metadata.updated_on` falls in the current UTC
// calendar day. See CONTEXT.md → Spoiler for the precise
// definition.
//
// Presentation (per the design decision in the Round-1 grilling):
//   - 0 cards:   empty-state message that names the 03:00 UTC sync
//                so the user knows when to retry.
//   - 1–10 cards: single MediaGroup of all cards.
//   - >10 cards:  first 5 photos + a "Show all" inline button. The
//                callback re-fetches fresh data (the count is not
//                baked into the button label) and groups the full
//                list in MediaGroups of up to 10 (Telegram's
//                per-message album limit).
//
// All counts in user-facing text refer to image-bearing cards. A
// Card without an image is filtered out of the MediaGroup (there
// is nothing to display) and excluded from the count, so the
// number the user sees matches the number of images they receive.

import { Context, Markup } from 'telegraf';
import { ICardRepository } from '../../core/ports/card-repository.js';
import { Card } from '../../core/entities/card.js';
import { toTelegramCardImageUrl } from '../utils/telegram-card-image-url.js';

interface NewCommandDeps {
  cardRepository: ICardRepository;
}

const ALBUM_LIMIT = 10;
const PREVIEW_COUNT = 5;
const SET_FETCH_CONCURRENCY = 4;

export function startOfUtcDay(now: Date): Date {
  // Build a UTC-anchored midnight for the date that is "today" in
  // UTC, regardless of the host's local timezone. We avoid
  // Date.UTC-and-set because the test environment may be in any
  // zone; the math below is independent of the host clock.
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0),
  );
}

export function isToday(card: Card, todayUtcMidnight: Date): boolean {
  if (!card.updatedOn) return false;
  const updatedAt = Date.parse(card.updatedOn);
  if (!Number.isFinite(updatedAt)) return false;

  const nextUtcMidnight = new Date(todayUtcMidnight.getTime());
  nextUtcMidnight.setUTCDate(nextUtcMidnight.getUTCDate() + 1);
  return updatedAt >= todayUtcMidnight.getTime() && updatedAt < nextUtcMidnight.getTime();
}

async function fetchSetCardsUpdatedToday(
  cardRepository: ICardRepository,
  setCode: string,
  todayUtcMidnight: Date,
): Promise<Card[]> {
  const matched: Card[] = [];
  let page = 1;
  let pagesFetched = 0;
  while (pagesFetched < 1000) {
    const result = await cardRepository.getCardsBySet(setCode, page, 100);
    pagesFetched += 1;
    for (const c of result.cards) {
      if (isToday(c, todayUtcMidnight)) matched.push(c);
    }
    // An empty page with hasMore=true is malformed pagination and would
    // otherwise spin forever against a broken upstream.
    if (!result.hasMore || result.cards.length === 0) break;
    page += 1;
  }
  return matched;
}

async function fetchUpdatedToday(
  cardRepository: ICardRepository,
  todayUtcMidnight: Date,
): Promise<Card[]> {
  const sets = await cardRepository.getSets();
  const out: Card[] = [];
  for (let offset = 0; offset < sets.length; offset += SET_FETCH_CONCURRENCY) {
    const batch = sets.slice(offset, offset + SET_FETCH_CONCURRENCY);
    const batchResults = await Promise.all(
      batch.map((set) => fetchSetCardsUpdatedToday(cardRepository, set.code, todayUtcMidnight)),
    );
    for (const cards of batchResults) out.push(...cards);
  }
  // Newest first. Re-rank within "today" by updatedOn descending.
  out.sort((a, b) => (b.updatedOn ?? '').localeCompare(a.updatedOn ?? ''));
  return out;
}

// withImages: keep only cards that have a renderable image. A
// /new spoiler without an image is not a spoiler; dropping it
// keeps the user's "Showing N" count honest.
function withImages(cards: Card[]): Card[] {
  return cards.filter((c): c is Card & { imageUrl: string } => Boolean(c.imageUrl));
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
  return async (ctx: Context) => {
    await ctx.sendChatAction('typing');

    const todayUtcMidnight = startOfUtcDay(new Date());
    const allToday = await fetchUpdatedToday(deps.cardRepository, todayUtcMidnight);
    const cards = withImages(allToday);

    if (cards.length === 0) {
      await ctx.reply('No new cards today. Try again after the 03:00 UTC sync.');
      return;
    }

    if (cards.length <= ALBUM_LIMIT) {
      await sendAlbum(ctx, cards);
      return;
    }

    // >10 cards: preview the first 5 + offer a "Show all" button.
    // The button label intentionally has no count: the callback
    // re-fetches fresh data, so any number baked into the label
    // could disagree with the albums the user actually receives.
    await sendAlbum(ctx, cards.slice(0, PREVIEW_COUNT));
    await ctx.reply(
      `Showing ${PREVIEW_COUNT} of ${cards.length} new cards today.`,
      Markup.inlineKeyboard([
        [Markup.button.callback('Show all', 'new:show-all')],
      ]),
    );
  };
}

// reRenderAll is invoked from the new-callback handler. It runs
// the same fetch as /new and groups the full list into albums of
// up to ALBUM_LIMIT. Exported so the callback can call it without
// re-walking the search logic.
export async function reRenderAll(
  ctx: Context,
  cardRepository: ICardRepository,
): Promise<void> {
  await ctx.sendChatAction('typing');
  const todayUtcMidnight = startOfUtcDay(new Date());
  const allToday = await fetchUpdatedToday(cardRepository, todayUtcMidnight);
  const cards = withImages(allToday);

  if (cards.length === 0) {
    await ctx.reply('No new cards today. Try again after the 03:00 UTC sync.');
    return;
  }

  for (let i = 0; i < cards.length; i += ALBUM_LIMIT) {
    const chunk = cards.slice(i, i + ALBUM_LIMIT);
    await sendAlbum(ctx, chunk);
  }
}
