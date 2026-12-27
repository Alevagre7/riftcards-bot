// /new — the spoiled-cards command. Surfaces every Card newly added
// to the gallery in the selected UTC window:
//   - /new       → today (UTC)
//   - /new <N>   → last N UTC days (1–30, inclusive of today)
//
// Prefers server-side `cardRepository.getNewCards(since, ...)`
// (supported by riftapi via GET /cards?first_seen_since=..., tracking
// true first-seen additions without resurfacing edited or transiently
// dropped cards). Falls back cleanly to `getUpdatedCards` or a bounded
// Set scan for legacy repositories.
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
const DEFAULT_INTER_ALBUM_DELAY_MS = 500;
const DEFAULT_MEDIA_RETRY_DELAY_MS = 1000;
const MAX_RETRY_AFTER_MS = 15_000;
const IMAGE_FALLBACK_TIMEOUT_MS = 10_000;
const MAX_IMAGE_FALLBACK_BYTES = 10 * 1024 * 1024;
export const MAX_NEW_DAYS = 30;

export interface RenderOptions {
  readonly interAlbumDelayMs?: number;
  readonly mediaRetryDelayMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractRetryAfterMs(error: unknown): number | null {
  if (!error || typeof error !== 'object') return null;
  const resp = (error as { response?: { error_code?: number; parameters?: { retry_after?: number } } }).response;
  if (resp?.error_code === 429 && typeof resp.parameters?.retry_after === 'number' && resp.parameters.retry_after > 0) {
    return Math.min(resp.parameters.retry_after * 1000, MAX_RETRY_AFTER_MS);
  }
  return null;
}

function isTelegramMediaFetchError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const resp = (error as { response?: { error_code?: number; description?: string } }).response;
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
    const contentLength = Number(res.headers.get('content-length') ?? '0');
    if (Number.isFinite(contentLength) && contentLength > MAX_IMAGE_FALLBACK_BYTES) {
      return null;
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0 || buf.length > MAX_IMAGE_FALLBACK_BYTES) return null;
    return buf;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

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

function cardSpoilerTimestamp(card: Card, requireFirstSeen = false): string | undefined {
  return requireFirstSeen ? card.firstSeenOn : (card.firstSeenOn ?? card.updatedOn);
}

export function isToday(card: Card, todayUtcMidnight: Date): boolean {
  const ts = cardSpoilerTimestamp(card);
  if (!ts) return false;
  const parsedTs = Date.parse(ts);
  if (!Number.isFinite(parsedTs)) return false;

  const nextUtcMidnight = new Date(todayUtcMidnight.getTime());
  nextUtcMidnight.setUTCDate(nextUtcMidnight.getUTCDate() + 1);
  return parsedTs >= todayUtcMidnight.getTime() && parsedTs < nextUtcMidnight.getTime();
}

function isSince(card: Card, since: Date, endExclusive: Date, requireFirstSeen = false): boolean {
  const ts = cardSpoilerTimestamp(card, requireFirstSeen);
  if (!ts) return false;
  const parsedTs = Date.parse(ts);
  if (!Number.isFinite(parsedTs)) return false;
  return parsedTs >= since.getTime() && parsedTs < endExclusive.getTime();
}

async function fetchViaServer(
  fetcher: (since: Date, options?: { limit?: number; page?: number }) => Promise<{ cards: Card[]; hasMore: boolean }>,
  since: Date,
  endExclusive: Date,
  requireFirstSeen: boolean,
): Promise<Card[]> {
  const matched: Card[] = [];
  for (let page = 1; page <= MAX_UPDATED_PAGES; page += 1) {
    const result = await fetcher(since, {
      limit: UPDATED_PAGE_SIZE,
      page,
    });
    for (const c of result.cards) {
      if (isSince(c, since, endExclusive, requireFirstSeen)) matched.push(c);
    }
    if (!result.hasMore || result.cards.length === 0) break;
  }
  matched.sort((a, b) =>
    (cardSpoilerTimestamp(b, requireFirstSeen) ?? '').localeCompare(
      cardSpoilerTimestamp(a, requireFirstSeen) ?? '',
    ),
  );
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

  if (cardRepository.getNewCards) {
    return fetchViaServer(
      (s, opts) => cardRepository.getNewCards!(s, opts),
      since,
      endExclusive,
      true,
    );
  }
  if (cardRepository.getUpdatedCards) {
    return fetchViaServer(
      (s, opts) => cardRepository.getUpdatedCards!(s, opts),
      since,
      endExclusive,
      false,
    );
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
  out.sort((a, b) => (cardSpoilerTimestamp(b) ?? '').localeCompare(cardSpoilerTimestamp(a) ?? ''));
  return out;
}

function withImages(cards: Card[]): Array<Card & { readonly imageUrl: string }> {
  return cards.filter((c): c is Card & { readonly imageUrl: string } => Boolean(c.imageUrl));
}

function windowLabel(days: number): string {
  return days === 1 ? 'today' : `in the last ${days} days`;
}

async function sendSingleCardFallback(ctx: Context, card: Card): Promise<void> {
  const url = card.imageUrl ? toTelegramCardImageUrl(card.imageUrl) : null;
  if (url) {
    try {
      await ctx.replyWithPhoto(url, { caption: card.name });
      return;
    } catch (err) {
      if (!isTelegramMediaFetchError(err)) throw err;
    }
    const buf = await fetchImageBuffer(url);
    if (buf) {
      try {
        await ctx.replyWithPhoto({ source: buf }, { caption: card.name });
        return;
      } catch (err) {
        if (!isTelegramMediaFetchError(err)) throw err;
      }
    }
  }
  await ctx.reply(card.name);
}

async function sendAlbum(
  ctx: Context,
  cards: Card[],
  options?: RenderOptions,
): Promise<void> {
  const withImg = withImages(cards);
  const media = withImg.map((c) => ({
    type: 'photo' as const,
    media: toTelegramCardImageUrl(c.imageUrl),
    caption: c.name,
  }));
  if (media.length === 0) return;

  const sleep = options?.sleep ?? defaultSleep;
  const retryDelayMs = options?.mediaRetryDelayMs ?? DEFAULT_MEDIA_RETRY_DELAY_MS;

  try {
    await ctx.replyWithMediaGroup(media);
    return;
  } catch (err) {
    const retryAfterMs = extractRetryAfterMs(err);
    if (retryAfterMs !== null) {
      await sleep(retryAfterMs);
      await ctx.replyWithMediaGroup(media);
      return;
    }
    if (!isTelegramMediaFetchError(err)) {
      throw err;
    }
    console.warn('[new] sendMediaGroup media fetch failed; retrying once', {
      count: withImg.length,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  if (retryDelayMs > 0) {
    await sleep(retryDelayMs);
  }
  try {
    await ctx.replyWithMediaGroup(media);
    return;
  } catch (retryErr) {
    if (!isTelegramMediaFetchError(retryErr)) {
      throw retryErr;
    }
    console.warn('[new] sendMediaGroup retry failed; falling back to individual cards', {
      count: withImg.length,
      error: retryErr instanceof Error ? retryErr.message : String(retryErr),
    });
  }

  for (const card of withImg) {
    await sendSingleCardFallback(ctx, card);
  }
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
  options?: RenderOptions,
): Promise<void> {
  await ctx.sendChatAction('typing');
  const allCards = await fetchUpdatedInWindow(cardRepository, now, days);
  const cards = withImages(allCards);

  if (cards.length === 0) {
    await ctx.reply(`No new cards ${windowLabel(days)}. Try again after the 03:00 UTC sync.`);
    return;
  }

  const sleep = options?.sleep ?? defaultSleep;
  const interAlbumDelayMs = options?.interAlbumDelayMs ?? DEFAULT_INTER_ALBUM_DELAY_MS;

  for (let i = 0; i < cards.length; i += ALBUM_LIMIT) {
    if (i > 0 && interAlbumDelayMs > 0) {
      await sleep(interAlbumDelayMs);
    }
    const chunk = cards.slice(i, i + ALBUM_LIMIT);
    await sendAlbum(ctx, chunk, options);
  }
}
