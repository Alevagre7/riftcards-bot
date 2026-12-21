import { describe, expect, it, vi } from 'vitest';
import { Context } from 'telegraf';
import type { Card } from '../../core/entities/card.js';
import type { ICardRepository } from '../../core/ports/card-repository.js';
import { createSearchCommand, parseSearchInput } from './search.js';

const dragon: Card = {
  id: 'ogn-042/42',
  riftboundId: 'ogn-042',
  name: 'Ember Dragon',
  setCode: 'ogn',
  collectorNumber: '42',
  rarity: 'Rare',
  type: 'Unit',
  keywords: ['Accelerate'],
  imageUrl: 'https://example.test/dragon.png',
};

function makeRepo(over: Partial<ICardRepository> = {}): ICardRepository {
  return {
    supportsServerFilters: true,
    searchCards: vi.fn().mockResolvedValue({ cards: [], total: 0, page: 1, hasMore: false }),
    getCardById: vi.fn(),
    getCardByRiftboundId: vi.fn(),
    getCardByName: vi.fn(),
    getCardByTcgPlayerId: vi.fn(),
    getSets: vi.fn(),
    getCardsBySet: vi.fn(),
    getRandomCard: vi.fn(),
    getKeywords: vi.fn().mockResolvedValue(['Accelerate', 'Shield']),
    ...over,
  };
}

function makeCtx(text: string) {
  const reply = vi.fn().mockResolvedValue(undefined);
  const replyWithPhoto = vi.fn().mockResolvedValue(undefined);
  return {
    ctx: { message: { text }, sendChatAction: vi.fn(), reply, replyWithPhoto } as unknown as Context,
    reply,
    replyWithPhoto,
  };
}

describe('parseSearchInput', () => {
  it('parses all supported filters and free-text query', () => {
    const parsed = parseSearchInput(
      'domain:Fury type:Unit rarity:Rare energy:3 might:4 power:1 tag:"Fire Drake" keyword:Accelerate alt:true overnumbered:false signature:true ember',
    );
    expect(parsed).toEqual({
      ok: true,
      hasCriteria: true,
      options: {
        query: 'ember',
        limit: 10,
        domain: 'Fury',
        type: 'Unit',
        rarity: 'Rare',
        energy: 3,
        might: 4,
        power: 1,
        tag: 'Fire Drake',
        keyword: 'Accelerate',
        alternateArt: true,
        overnumbered: false,
        signature: true,
      },
    });
  });

  it('rejects invalid numeric and boolean filters cleanly', () => {
    expect(parseSearchInput('energy:abc')).toEqual({
      ok: false,
      error: 'Invalid value for energy: "abc". Expected an integer.',
    });
    expect(parseSearchInput('alt:maybe')).toEqual({
      ok: false,
      error: 'Invalid value for alt: "maybe". Expected true or false.',
    });
  });
});

describe('createSearchCommand', () => {
  it('returns a graceful message on riftcodex (supportsServerFilters=false)', async () => {
    const repo = makeRepo({ supportsServerFilters: false });
    const { ctx, reply } = makeCtx('/search domain:Fury');

    await createSearchCommand({ cardRepository: repo })(ctx);

    expect(reply).toHaveBeenCalledWith(expect.stringContaining('CARD_SOURCE=riftapi'));
    expect(repo.searchCards).not.toHaveBeenCalled();
  });

  it('shows usage when called with no filters or query', async () => {
    const { ctx, reply } = makeCtx('/search');
    await createSearchCommand({ cardRepository: makeRepo() })(ctx);
    expect(reply).toHaveBeenCalledWith(expect.stringContaining('Usage: /search'));
  });

  it('suggests matching keywords when keyword search yields zero results', async () => {
    const repo = makeRepo({
      getKeywords: vi.fn().mockResolvedValue(['Accelerate', 'Shield']),
    });
    const { ctx, reply } = makeCtx('/search keyword:accel');

    await createSearchCommand({ cardRepository: repo })(ctx);

    expect(reply).toHaveBeenCalledWith(expect.stringContaining('Similar keywords: Accelerate'));
  });

  it('sends preview for single result and button list for multiple results', async () => {
    const singleRepo = makeRepo({
      searchCards: vi.fn().mockResolvedValue({ cards: [dragon], total: 1, page: 1, hasMore: false }),
    });
    const single = makeCtx('/search domain:Fury ember');
    await createSearchCommand({ cardRepository: singleRepo })(single.ctx);
    expect(single.replyWithPhoto).toHaveBeenCalledTimes(1);

    const other: Card = { ...dragon, id: 'ogn-043/43', name: 'Ash Dragon', collectorNumber: '43' };
    const multiRepo = makeRepo({
      searchCards: vi.fn().mockResolvedValue({ cards: [dragon, other], total: 2, page: 1, hasMore: false }),
    });
    const multi = makeCtx('/search domain:Fury');
    await createSearchCommand({ cardRepository: multiRepo })(multi.ctx);
    const [text, extra] = multi.reply.mock.calls[0]!;
    expect(text).toContain('2 found');
    expect(extra.reply_markup.inline_keyboard).toHaveLength(2);
  });
});
