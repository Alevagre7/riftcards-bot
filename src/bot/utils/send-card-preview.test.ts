import { describe, expect, it, vi } from 'vitest';
import { Context } from 'telegraf';
import { Card } from '../../core/entities/card.js';
import { sendCardPreview } from './send-card-preview.js';

const RIOT_IMAGE_URL =
  'https://cmsassets.rgpub.io/sanity/images/dsfx7636/game_data_live/e49461109a4116c22af9206719f53fb73aee36d0-744x1039.png?accountingTag=RB';
const RIOT_JPEG_URL = `${RIOT_IMAGE_URL}&fm=jpg&q=90&tg_media=jpeg-v2`;

function card(over: Partial<Card> = {}): Card {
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

function context(): {
  ctx: Context;
  reply: ReturnType<typeof vi.fn>;
  replyWithPhoto: ReturnType<typeof vi.fn>;
} {
  const reply = vi.fn().mockResolvedValue(undefined);
  const replyWithPhoto = vi.fn().mockResolvedValue(undefined);
  return {
    ctx: { reply, replyWithPhoto } as unknown as Context,
    reply,
    replyWithPhoto,
  };
}

describe('sendCardPreview', () => {
  it('sends an eligible Riot image using the stable JPEG URL', async () => {
    const { ctx, replyWithPhoto } = context();

    await sendCardPreview(ctx, card({ imageUrl: RIOT_IMAGE_URL }));

    expect(replyWithPhoto).toHaveBeenCalledWith(RIOT_JPEG_URL, {
      caption: 'Shady Spectacles',
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [[{ text: 'Details', callback_data: 'card:details:ven-137/137' }]],
      },
    });
  });

  it('leaves a non-Sanity image URL unchanged', async () => {
    const { ctx, replyWithPhoto } = context();
    const source = 'https://example.test/cards/shady-spectacles.png';

    await sendCardPreview(ctx, card({ imageUrl: source }));

    expect(replyWithPhoto).toHaveBeenCalledWith(source, {
      caption: 'Shady Spectacles',
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [[{ text: 'Details', callback_data: 'card:details:ven-137/137' }]],
      },
    });
  });

  it('uses the existing text fallback when the card has no image', async () => {
    const { ctx, reply, replyWithPhoto } = context();

    await sendCardPreview(ctx, card());

    expect(reply).toHaveBeenCalledWith('Shady Spectacles', {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [[{ text: 'Details', callback_data: 'card:details:ven-137/137' }]],
      },
    });
    expect(replyWithPhoto).not.toHaveBeenCalled();
  });

  it('adds a Variants button when showVariants is true and callback fits within 64 bytes', async () => {
    const { ctx, replyWithPhoto } = context();

    await sendCardPreview(ctx, card({ imageUrl: RIOT_IMAGE_URL, riftboundId: 'ven-137' }), {
      showVariants: true,
    });

    expect(replyWithPhoto).toHaveBeenCalledWith(RIOT_JPEG_URL, {
      caption: 'Shady Spectacles',
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [[
          { text: 'Details', callback_data: 'card:details:ven-137/137' },
          { text: 'Variants', callback_data: 'card:variants:ven-137' },
        ]],
      },
    });

    const tooLong = context();
    await sendCardPreview(tooLong.ctx, card({ riftboundId: 'x'.repeat(60) }), {
      showVariants: true,
    });
    expect(tooLong.reply).toHaveBeenCalledWith('Shady Spectacles', {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [[{ text: 'Details', callback_data: 'card:details:ven-137/137' }]],
      },
    });
  });

  it('uploads downloaded bytes when Telegram returns WEBPAGE_CURL_FAILED for a card photo URL', async () => {
    const curlErr = Object.assign(new Error('400: Bad Request: WEBPAGE_CURL_FAILED'), {
      response: { error_code: 400, description: 'Bad Request: WEBPAGE_CURL_FAILED' },
    });
    const reply = vi.fn().mockResolvedValue(undefined);
    const replyWithPhoto = vi.fn()
      .mockRejectedValueOnce(curlErr)
      .mockResolvedValueOnce(undefined);
    const ctx = { reply, replyWithPhoto } as unknown as Context;
    const fetchSpy = vi.fn().mockResolvedValue(new Response(new Uint8Array([9, 8, 7]), { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);

    try {
      await sendCardPreview(ctx, card({ imageUrl: 'https://cdn.piltoverarchive.com/temporary/test.png' }));
    } finally {
      vi.unstubAllGlobals();
    }

    expect(replyWithPhoto).toHaveBeenCalledTimes(2);
    expect(replyWithPhoto).toHaveBeenNthCalledWith(2, { source: Buffer.from([9, 8, 7]) }, {
      caption: 'Shady Spectacles',
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [[{ text: 'Details', callback_data: 'card:details:ven-137/137' }]],
      },
    });
    expect(reply).not.toHaveBeenCalled();
  });
});
