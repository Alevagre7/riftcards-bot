import { describe, expect, it, vi } from 'vitest';
import { Context } from 'telegraf';
import type { Card } from '../../core/entities/card.js';
import type { ICardRepository } from '../../core/ports/card-repository.js';
import { createCardActionHandler } from './callbacks.js';

const baseCard: Card = {
  id: 'ogn-011/11',
  riftboundId: 'ogn-011',
  name: 'Magma Wurm',
  setCode: 'ogn',
  collectorNumber: '11',
  rarity: 'Common',
  type: 'Unit',
  keywords: ['Accelerate'],
  imageUrl: 'https://example.test/magma.png',
};

const altCard: Card = {
  ...baseCard,
  id: 'ogn-011/11a',
  riftboundId: 'ogn-011a',
  collectorNumber: '11a',
  isAlternateArt: true,
};

function makeRepo(over: Partial<ICardRepository> = {}): ICardRepository {
  return {
    searchCards: vi.fn(),
    getCardById: vi.fn().mockResolvedValue(null),
    getCardByRiftboundId: vi.fn(),
    getCardByName: vi.fn(),
    getCardByTcgPlayerId: vi.fn(),
    getSets: vi.fn(),
    getCardsBySet: vi.fn(),
    getRandomCard: vi.fn(),
    getCardVariants: vi.fn().mockResolvedValue([]),
    ...over,
  };
}

function makeCtx(data: string) {
  const answerCbQuery = vi.fn().mockResolvedValue(true);
  const reply = vi.fn().mockResolvedValue(undefined);
  const replyWithPhoto = vi.fn().mockResolvedValue(undefined);
  return {
    ctx: {
      callbackQuery: { id: 'cb-1', data },
      answerCbQuery,
      reply,
      replyWithPhoto,
    } as unknown as Context,
    answerCbQuery,
    reply,
    replyWithPhoto,
  };
}

describe('createCardActionHandler', () => {
  it('renders formatted card details on card:details:<id>', async () => {
    const repo = makeRepo({ getCardById: vi.fn().mockResolvedValue(baseCard) });
    const { ctx, answerCbQuery, reply } = makeCtx('card:details:ogn-011/11');

    await createCardActionHandler({ cardRepository: repo })(ctx);

    expect(answerCbQuery).toHaveBeenCalledTimes(1);
    expect(reply).toHaveBeenCalledWith(
      expect.stringContaining('<b>Magma Wurm</b>'),
      { parse_mode: 'HTML' },
    );
  });

  it('lists sorted print variants on card:variants:<riftboundId>', async () => {
    const overCard: Card = {
      ...baseCard,
      id: 'ogn-011/301',
      riftboundId: 'ogn-301',
      collectorNumber: '301',
      isOvernumbered: true,
    };
    const repo = makeRepo({
      getCardVariants: vi.fn().mockResolvedValue([overCard, altCard, baseCard]),
    });
    const { ctx, reply } = makeCtx('card:variants:ogn-011');

    await createCardActionHandler({ cardRepository: repo })(ctx);

    const [text, extra] = reply.mock.calls[0]!;
    expect(text).toContain('Prints (3)');
    const buttons = extra.reply_markup.inline_keyboard.flat();
    expect(buttons[0].callback_data).toBe('card:ogn-011/11');
    expect(buttons[1].text).toContain('Alt Art');
    expect(buttons[2].text).toContain('Overnumbered');
  });

  it('handles missing variants gracefully', async () => {
    const repo = makeRepo({ getCardVariants: vi.fn().mockResolvedValue([]) });
    const { ctx, reply } = makeCtx('card:variants:ogn-999');

    await createCardActionHandler({ cardRepository: repo })(ctx);

    expect(reply).toHaveBeenCalledWith('No variants found for this card.');
  });

  it('opens a card preview with Variants button on card:<id>', async () => {
    const repo = makeRepo({
      getCardById: vi.fn().mockResolvedValue(altCard),
      getCardVariants: vi.fn().mockResolvedValue([baseCard, altCard]),
    });
    const { ctx, replyWithPhoto } = makeCtx('card:ogn-011/11a');

    await createCardActionHandler({ cardRepository: repo })(ctx);

    expect(replyWithPhoto).toHaveBeenCalledWith(
      altCard.imageUrl,
      expect.objectContaining({
        reply_markup: {
          inline_keyboard: [[
            { text: 'Details', callback_data: 'card:details:ogn-011/11a' },
            { text: 'Variants', callback_data: 'card:variants:ogn-011a' },
          ]],
        },
      }),
    );
  });

  it('ignores non-card callbacks and replies when card is missing', async () => {
    const repo = makeRepo();
    const other = makeCtx('event:123');
    await createCardActionHandler({ cardRepository: repo })(other.ctx);
    expect(other.answerCbQuery).not.toHaveBeenCalled();

    const missing = makeCtx('card:ogn-011/999');
    await createCardActionHandler({ cardRepository: repo })(missing.ctx);
    expect(missing.reply).toHaveBeenCalledWith('Card not found.');
  });
});
