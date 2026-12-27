import { describe, expect, it, vi } from 'vitest';
import { Context } from 'telegraf';
import { Card } from '../../core/entities/card.js';
import { ICardRepository } from '../../core/ports/card-repository.js';
import { createNewCommand, isToday, parseNewDays, reRenderAll, startOfUtcDay } from './new.js';

const card = (updatedOn: string): Card => ({
  id: 'ogn-001/1',
  name: 'Test Card',
  setCode: 'ogn',
  collectorNumber: '1',
  rarity: 'Common',
  type: 'Unit',
  keywords: [],
  updatedOn,
});

describe('new command UTC date helpers', () => {
  const day = startOfUtcDay(new Date('2026-08-02T18:30:00Z'));

  it('uses the UTC calendar day regardless of the host timezone', () => {
    expect(day.toISOString()).toBe('2026-08-02T00:00:00.000Z');
  });

  it('accepts timestamps with offsets on the selected UTC day', () => {
    expect(isToday(card('2026-08-02T01:00:00+01:00'), day)).toBe(true);
    expect(isToday(card('2026-08-02T23:59:59.999Z'), day)).toBe(true);
  });

  it('excludes adjacent days, future timestamps, and malformed dates', () => {
    expect(isToday(card('2026-08-01T23:59:59.999Z'), day)).toBe(false);
    expect(isToday(card('2026-08-03T00:00:00.000Z'), day)).toBe(false);
    expect(isToday(card('not-a-date'), day)).toBe(false);
  });
});

const RIOT_VEN_URL =
  'https://cmsassets.rgpub.io/sanity/images/dsfx7636/game_data_live/e49461109a4116c22af9206719f53fb73aee36d0-744x1039.png?accountingTag=RB';
const RIOT_UNL_URL =
  'https://cmsassets.rgpub.io/sanity/images/dsfx7636/game_data_live/05fc9613bd3a3c3c5002ff1d7d665b37fd18dcb7-744x1039.png?accountingTag=RB';

function imageCard(over: Partial<Card> = {}): Card {
  return {
    id: 'ven-137/137',
    name: 'Shady Spectacles',
    setCode: 'ven',
    collectorNumber: '137',
    rarity: 'Common',
    type: 'Equipment',
    keywords: [],
    ...over,
  };
}

function repository(cards: Card[]): ICardRepository {
  return {
    searchCards: vi.fn(),
    getCardById: vi.fn(),
    getCardByRiftboundId: vi.fn(),
    getCardByName: vi.fn(),
    getCardByTcgPlayerId: vi.fn(),
    getSets: vi.fn().mockResolvedValue([{ id: 'ven', code: 'ven', name: 'Beyond the Gates' }]),
    getCardsBySet: vi.fn().mockResolvedValue({
      cards,
      total: cards.length,
      page: 1,
      hasMore: false,
    }),
    getRandomCard: vi.fn(),
  };
}

function mediaContext(): {
  ctx: Context;
  replyWithMediaGroup: ReturnType<typeof vi.fn>;
} {
  const replyWithMediaGroup = vi.fn().mockResolvedValue([]);
  return {
    ctx: {
      sendChatAction: vi.fn().mockResolvedValue(true),
      reply: vi.fn().mockResolvedValue(true),
      replyWithMediaGroup,
    } as unknown as Context,
    replyWithMediaGroup,
  };
}

describe('new command card image payloads', () => {
  it('transforms album URLs in updated-card order and preserves non-Sanity URLs', async () => {
    const today = startOfUtcDay(new Date());
    const cards = [
      imageCard({
        id: 'ven-137/137',
        name: 'Shady Spectacles',
        imageUrl: RIOT_VEN_URL,
        updatedOn: new Date(today.getTime() + 1_000).toISOString(),
      }),
      imageCard({
        id: 'unl-067/67',
        name: 'Ruined Rex',
        imageUrl: RIOT_UNL_URL,
        updatedOn: new Date(today.getTime() + 2_000).toISOString(),
      }),
      imageCard({
        id: 'other-001/1',
        name: 'Other source',
        imageUrl: 'https://example.test/cards/other.png',
        updatedOn: new Date(today.getTime() + 3_000).toISOString(),
      }),
    ];
    const { ctx, replyWithMediaGroup } = mediaContext();

    await createNewCommand({ cardRepository: repository(cards) })(ctx);

    expect(replyWithMediaGroup).toHaveBeenCalledWith([
      {
        type: 'photo',
        media: 'https://example.test/cards/other.png',
        caption: 'Other source',
      },
      {
        type: 'photo',
        media: `${RIOT_UNL_URL}&fm=jpg&q=90&tg_media=jpeg-v2`,
        caption: 'Ruined Rex',
      },
      {
        type: 'photo',
        media: `${RIOT_VEN_URL}&fm=jpg&q=90&tg_media=jpeg-v2`,
        caption: 'Shady Spectacles',
      },
    ]);
  });

  it('transforms every album in the show-all re-render path', async () => {
    const today = startOfUtcDay(new Date());
    const cards = Array.from({ length: 11 }, (_, index) => imageCard({
      id: `ven-${String(index + 1).padStart(3, '0')}/${index + 1}`,
      name: `Card ${index + 1}`,
      imageUrl: RIOT_VEN_URL,
      updatedOn: new Date(today.getTime() + index * 1_000).toISOString(),
    }));
    const { ctx, replyWithMediaGroup } = mediaContext();

    await reRenderAll(ctx, repository(cards), 1, new Date(), { interAlbumDelayMs: 0 });

    expect(replyWithMediaGroup).toHaveBeenCalledTimes(2);
    expect(replyWithMediaGroup.mock.calls[0]![0]).toHaveLength(10);
    expect(replyWithMediaGroup.mock.calls[1]![0]).toHaveLength(1);
    expect(replyWithMediaGroup.mock.calls.flatMap(([media]) => media).every(
      (item: { media: string }) => item.media === `${RIOT_VEN_URL}&fm=jpg&q=90&tg_media=jpeg-v2`,
    )).toBe(true);
  });

  it('retries sendMediaGroup on WEBPAGE_CURL_FAILED and falls back to individual photos when retry also fails', async () => {
    const today = startOfUtcDay(new Date());
    const cards = [
      imageCard({
        id: 'lgc-001/1',
        name: 'Card A',
        imageUrl: 'https://cdn.example/a.png',
        firstSeenOn: new Date(today.getTime() + 2_000).toISOString(),
      }),
      imageCard({
        id: 'lgc-002/2',
        name: 'Card B',
        imageUrl: 'https://cdn.example/b.png',
        firstSeenOn: new Date(today.getTime() + 1_000).toISOString(),
      }),
    ];
    const curlErr = Object.assign(new Error('400: Bad Request: failed to send message #2 with the error message "WEBPAGE_CURL_FAILED"'), {
      response: { error_code: 400, description: 'Bad Request: failed to send message #2 with the error message "WEBPAGE_CURL_FAILED"' },
    });
    const replyWithMediaGroup = vi.fn().mockRejectedValue(curlErr);
    const replyWithPhoto = vi.fn()
      .mockResolvedValueOnce({}) // Card A succeeds by URL
      .mockRejectedValueOnce(curlErr) // Card B fails by URL
      .mockResolvedValueOnce({}); // Card B succeeds via uploaded buffer
    const reply = vi.fn().mockResolvedValue({});
    const fetchSpy = vi.fn().mockResolvedValue(new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);

    const ctx = {
      sendChatAction: vi.fn().mockResolvedValue(true),
      reply,
      replyWithMediaGroup,
      replyWithPhoto,
    } as unknown as Context;

    try {
      await reRenderAll(ctx, repository(cards), 1, new Date(), {
        interAlbumDelayMs: 0,
        mediaRetryDelayMs: 0,
      });
    } finally {
      vi.unstubAllGlobals();
    }

    expect(replyWithMediaGroup).toHaveBeenCalledTimes(2);
    expect(replyWithPhoto).toHaveBeenCalledTimes(3);
    expect(replyWithPhoto).toHaveBeenNthCalledWith(1, 'https://cdn.example/a.png', { caption: 'Card A' });
    expect(replyWithPhoto).toHaveBeenNthCalledWith(3, { source: Buffer.from([1, 2, 3]) }, { caption: 'Card B' });
    expect(reply).not.toHaveBeenCalled();
  });

  it('parses /new <N> window arguments strictly (1-30)', () => {
    expect(parseNewDays('')).toBe(1);
    expect(parseNewDays('7')).toBe(7);
    expect(parseNewDays('30')).toBe(30);
    expect(parseNewDays('0')).toBeNull();
    expect(parseNewDays('31')).toBeNull();
    expect(parseNewDays('abc')).toBeNull();
    expect(parseNewDays('-3')).toBeNull();
  });

  it('uses server-side getUpdatedCards when supported and rejects invalid /new args', async () => {
    const fixedNow = new Date('2026-12-21T12:00:00.000Z');
    const getUpdatedCards = vi.fn().mockResolvedValue({
      cards: [imageCard({ imageUrl: 'https://example.test/c.png', updatedOn: '2026-12-19T12:00:00.000Z' })],
      total: 1,
      page: 1,
      hasMore: false,
    });
    const repo: ICardRepository = { ...repository([]), getUpdatedCards };
    const reply = vi.fn();
    const replyWithMediaGroup = vi.fn();
    const ctx = {
      message: { text: '/new 3' },
      sendChatAction: vi.fn(),
      reply,
      replyWithMediaGroup,
    } as unknown as Context;

    await createNewCommand({ cardRepository: repo, now: () => fixedNow })(ctx);
    expect(getUpdatedCards).toHaveBeenCalledWith(
      new Date('2026-12-19T00:00:00.000Z'),
      { limit: 100, page: 1 },
    );
    expect(repo.getSets).not.toHaveBeenCalled();
    expect(replyWithMediaGroup).toHaveBeenCalledTimes(1);

    const badCtx = {
      message: { text: '/new 99' },
      sendChatAction: vi.fn(),
      reply: vi.fn(),
      replyWithMediaGroup: vi.fn(),
    } as unknown as Context;
    await createNewCommand({ cardRepository: repo, now: () => fixedNow })(badCtx);
    expect(badCtx.reply).toHaveBeenCalledWith(expect.stringContaining('Usage: /new [days]'));
  });

  it('prefers server-side getNewCards and ignores cards without firstSeenOn', async () => {
    const fixedNow = new Date('2026-12-27T12:00:00.000Z');
    const getNewCards = vi.fn().mockResolvedValue({
      cards: [
        imageCard({
          id: 'new-001/1',
          name: 'Fresh Spoiler',
          imageUrl: 'https://example.test/fresh.png',
          firstSeenOn: '2026-12-27T02:00:01Z',
          updatedOn: '2026-12-27T02:00:01Z',
        }),
        imageCard({
          id: 'old-001/1',
          name: 'Edited Old Card',
          imageUrl: 'https://example.test/edited.png',
          updatedOn: '2026-12-27T11:00:00Z',
        }),
      ],
      total: 2,
      page: 1,
      hasMore: false,
    });
    const getUpdatedCards = vi.fn();
    const repo: ICardRepository = { ...repository([]), getNewCards, getUpdatedCards };
    const replyWithMediaGroup = vi.fn().mockResolvedValue([]);
    const ctx = {
      message: { text: '/new' },
      sendChatAction: vi.fn(),
      reply: vi.fn(),
      replyWithMediaGroup,
    } as unknown as Context;

    await createNewCommand({ cardRepository: repo, now: () => fixedNow })(ctx);

    expect(getNewCards).toHaveBeenCalledWith(
      new Date('2026-12-27T00:00:00.000Z'),
      { limit: 100, page: 1 },
    );
    expect(getUpdatedCards).not.toHaveBeenCalled();
    expect(replyWithMediaGroup).toHaveBeenCalledWith([
      {
        type: 'photo',
        media: 'https://example.test/fresh.png',
        caption: 'Fresh Spoiler',
      },
    ]);
  });
});
