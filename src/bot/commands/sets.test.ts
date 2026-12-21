import { describe, expect, it, vi } from 'vitest';
import { Context } from 'telegraf';
import { createSetsCommand } from './sets.js';
import type { ICardRepository } from '../../core/ports/card-repository.js';

function makeCtx(): Context {
  return {
    sendChatAction: vi.fn().mockResolvedValue(undefined),
    reply: vi.fn().mockResolvedValue(undefined),
  } as unknown as Context;
}

describe('createSetsCommand', () => {
  it('lists sets with code, card count, and release date', async () => {
    const cardRepository = {
      getSets: vi.fn().mockResolvedValue([
        { id: '1', code: 'ogn', name: 'Origins', cardCount: 298, releaseDate: '2025-10-31T00:00:00Z' },
        { id: '2', code: 'sfd', name: 'Spiritforged' },
      ]),
    } as unknown as ICardRepository;
    const ctx = makeCtx();

    await createSetsCommand({ cardRepository })(ctx);

    const text = (ctx.reply as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as string;
    expect(text).toContain('<b>Origins</b> (OGN) · 298 cards · 2025-10-31');
    expect(text).toContain('<b>Spiritforged</b> (SFD)');
  });

  it('handles empty set list gracefully', async () => {
    const cardRepository = {
      getSets: vi.fn().mockResolvedValue([]),
    } as unknown as ICardRepository;
    const ctx = makeCtx();

    await createSetsCommand({ cardRepository })(ctx);

    expect(ctx.reply).toHaveBeenCalledWith('No sets available right now.');
  });
});
