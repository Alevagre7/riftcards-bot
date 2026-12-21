import { describe, expect, it, vi } from 'vitest';
import { Context } from 'telegraf';
import type { Card } from '../../core/entities/card.js';
import type { ICardRepository } from '../../core/ports/card-repository.js';
import { createRandomCommand } from './random.js';

const sampleCard: Card = {
  id: 'ogn-007/7',
  riftboundId: 'ogn-007',
  name: 'Lucky Poro',
  setCode: 'ogn',
  collectorNumber: '7',
  rarity: 'Common',
  type: 'Unit',
  keywords: [],
  imageUrl: 'https://example.test/poro.png',
};

function makeRepo(over: Partial<ICardRepository> = {}): ICardRepository {
  return {
    searchCards: vi.fn(),
    getCardById: vi.fn(),
    getCardByRiftboundId: vi.fn(),
    getCardByName: vi.fn(),
    getCardByTcgPlayerId: vi.fn(),
    getSets: vi.fn(),
    getCardsBySet: vi.fn(),
    getRandomCard: vi.fn().mockResolvedValue(null),
    ...over,
  };
}

describe('createRandomCommand', () => {
  it('replies with a friendly fallback when no card is returned', async () => {
    const reply = vi.fn();
    const ctx = { sendChatAction: vi.fn(), reply, replyWithPhoto: vi.fn() } as unknown as Context;

    await createRandomCommand({ cardRepository: makeRepo() })(ctx);

    expect(reply).toHaveBeenCalledWith(
      'Could not get a random card. Please try again.',
      { parse_mode: 'HTML' },
    );
  });

  it('sends a preview with Variants button when multiple prints exist', async () => {
    const alt: Card = { ...sampleCard, id: 'ogn-007/7a', collectorNumber: '7a', isAlternateArt: true };
    const repo = makeRepo({
      getRandomCard: vi.fn().mockResolvedValue(sampleCard),
      getCardVariants: vi.fn().mockResolvedValue([sampleCard, alt]),
    });
    const replyWithPhoto = vi.fn();
    const ctx = { sendChatAction: vi.fn(), reply: vi.fn(), replyWithPhoto } as unknown as Context;

    await createRandomCommand({ cardRepository: repo })(ctx);

    expect(replyWithPhoto).toHaveBeenCalledWith(
      sampleCard.imageUrl,
      expect.objectContaining({
        caption: 'Lucky Poro',
        reply_markup: {
          inline_keyboard: [[
            { text: 'Details', callback_data: 'card:details:ogn-007/7' },
            { text: 'Variants', callback_data: 'card:variants:ogn-007' },
          ]],
        },
      }),
    );
  });
});
