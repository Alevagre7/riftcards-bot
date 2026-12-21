import { describe, expect, it, vi } from 'vitest';
import { Context } from 'telegraf';
import type { Card } from '../../core/entities/card.js';
import type { ICardRepository } from '../../core/ports/card-repository.js';
import { createCardCommand } from './card.js';

function makeCard(over: Partial<Card> = {}): Card {
  return {
    id: 'ogn-011/11',
    riftboundId: 'ogn-011',
    name: 'Flameblade',
    setCode: 'ogn',
    collectorNumber: '11',
    rarity: 'Common',
    type: 'Unit',
    keywords: [],
    imageUrl: 'https://example.test/flameblade.png',
    ...over,
  };
}

function makeRepo(over: Partial<ICardRepository> = {}): ICardRepository {
  return {
    searchCards: vi.fn().mockResolvedValue({ cards: [], total: 0, page: 1, hasMore: false }),
    getCardById: vi.fn().mockResolvedValue(null),
    getCardByRiftboundId: vi.fn().mockResolvedValue(null),
    getCardByName: vi.fn().mockResolvedValue(null),
    getCardByTcgPlayerId: vi.fn().mockResolvedValue(null),
    getSets: vi.fn().mockResolvedValue([]),
    getCardsBySet: vi.fn().mockResolvedValue({ cards: [], total: 0, page: 1, hasMore: false }),
    getRandomCard: vi.fn().mockResolvedValue(null),
    getCardVariants: vi.fn().mockResolvedValue([]),
    ...over,
  };
}

function makeCtx(text: string) {
  const reply = vi.fn().mockResolvedValue(undefined);
  const replyWithPhoto = vi.fn().mockResolvedValue(undefined);
  const sendChatAction = vi.fn().mockResolvedValue(true);
  return {
    ctx: { message: { text }, reply, replyWithPhoto, sendChatAction } as unknown as Context,
    reply,
    replyWithPhoto,
    sendChatAction,
  };
}

describe('createCardCommand', () => {
  it('shows HTML-escaped usage when query is empty', async () => {
    const { ctx, reply, sendChatAction } = makeCtx('/card');
    await createCardCommand({ cardRepository: makeRepo() })(ctx);
    expect(sendChatAction).not.toHaveBeenCalled();
    expect(reply).toHaveBeenCalledWith(
      expect.stringContaining('Usage: /card'),
      { parse_mode: 'HTML' },
    );
  });

  it('looks up bare riftbound IDs and composite IDs via the right repository methods', async () => {
    const base = makeCard();
    const alt = makeCard({ id: 'ogn-011/11a', collectorNumber: '11a', isAlternateArt: true });
    const repo = makeRepo({
      getCardByRiftboundId: vi.fn().mockResolvedValue(base),
      getCardById: vi.fn().mockResolvedValue(alt),
      getCardVariants: vi.fn().mockResolvedValue([base, alt]),
    });

    const bare = makeCtx('/card ogn-011');
    await createCardCommand({ cardRepository: repo })(bare.ctx);
    expect(repo.getCardByRiftboundId).toHaveBeenCalledWith('ogn-011');
    expect(bare.replyWithPhoto).toHaveBeenCalledWith(
      base.imageUrl,
      expect.objectContaining({
        reply_markup: {
          inline_keyboard: [[
            { text: 'Details', callback_data: 'card:details:ogn-011/11' },
            { text: 'Variants', callback_data: 'card:variants:ogn-011' },
          ]],
        },
      }),
    );

    const composite = makeCtx('/card ogn-011/11a');
    await createCardCommand({ cardRepository: repo })(composite.ctx);
    expect(repo.getCardById).toHaveBeenCalledWith('ogn-011/11a');
    expect(composite.replyWithPhoto).toHaveBeenCalledTimes(1);
  });

  it('escapes HTML when no card matches an ID or name query', async () => {
    const repo = makeRepo();
    const { ctx, reply } = makeCtx('/card <script>alert(1)</script>');
    await createCardCommand({ cardRepository: repo })(ctx);
    expect(reply).toHaveBeenCalledWith(
      expect.stringContaining('&lt;script&gt;alert(1)&lt;/script&gt;'),
      { parse_mode: 'HTML' },
    );
  });

  it('shows multi-version buttons when multiple prints share the exact name', async () => {
    const base = makeCard({ name: 'Showstopper', id: 'ogn-020/20', riftboundId: 'ogn-020', collectorNumber: '20' });
    const alt = makeCard({
      name: 'Showstopper',
      id: 'ogn-020/20a',
      riftboundId: 'ogn-020a',
      collectorNumber: '20a',
      isAlternateArt: true,
    });
    const repo = makeRepo({
      searchCards: vi.fn().mockResolvedValue({ cards: [alt, base], total: 2, page: 1, hasMore: false }),
    });
    const { ctx, reply } = makeCtx('/card Showstopper');

    await createCardCommand({ cardRepository: repo })(ctx);

    const [text, extra] = reply.mock.calls[0]!;
    expect(text).toContain('2 found');
    const buttons = extra.reply_markup.inline_keyboard.flat();
    expect(buttons[0].callback_data).toBe('card:ogn-020/20');
    expect(buttons[1].callback_data).toBe('card:ogn-020/20a');
    expect(buttons[1].text).toContain('Alt Art');
  });

  it('short-circuits to a single preview when exactly one exact match exists', async () => {
    const exact = makeCard({ name: 'Ahri' });
    const partial = makeCard({ name: 'Ahri, Nine-Tailed Fox', id: 'ogn-012/12' });
    const repo = makeRepo({
      searchCards: vi.fn().mockResolvedValue({ cards: [partial, exact], total: 2, page: 1, hasMore: false }),
    });
    const { ctx, replyWithPhoto } = makeCtx('/card ahri');

    await createCardCommand({ cardRepository: repo })(ctx);

    expect(replyWithPhoto).toHaveBeenCalledTimes(1);
    expect(replyWithPhoto.mock.calls[0]![1].caption).toBe('Ahri');
  });
});
