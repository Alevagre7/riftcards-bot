import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RiftcodexAdapter } from './riftcodex.adapter.js';
import { ApiResponseError } from '../../core/errors/index.js';

const wireCard = {
  id: 'legacy-uuid-1',
  name: 'Ahri, Nine-Tailed Fox',
  riftbound_id: 'ogn-011',
  collector_number: 11,
  attributes: { energy: 4, might: 5, power: 1 },
  classification: { type: 'Unit', supertype: 'Champion', rarity: 'Mythic', domain: ['Mind'] },
  text: { plain: 'When I attack, draw a card.', rich: '' },
  set: { set_id: 'OGN', label: 'Origins' },
  media: { image_url: 'https://example.test/ahri.png', artist: 'Artist A' },
  tags: ['Champion'],
  metadata: { clean_name: 'ahri nine tailed fox', alternate_art: false, overnumbered: false, signature: false },
};

describe('RiftcodexAdapter', () => {
  let fetchSpy: ReturnType<typeof vi.fn>;
  let adapter: RiftcodexAdapter;

  beforeEach(() => {
    fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    adapter = new RiftcodexAdapter({
      baseUrl: 'https://riftcodex.test',
      timeoutMs: 1000,
      retryAttempts: 1,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('searchCards queries /cards/name?fuzzy=... and maps composite IDs', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ items: [wireCard], total: 1, page: 1, size: 1, pages: 1 }), { status: 200 }),
    );

    const result = await adapter.searchCards({ query: 'ahri', limit: 10 });

    const [url] = fetchSpy.mock.calls[0] as [string];
    expect(new URL(url).pathname).toBe('/cards/name');
    expect(new URL(url).searchParams.get('fuzzy')).toBe('ahri');
    expect(result.cards[0]).toMatchObject({
      id: 'ogn-011/11',
      name: 'Ahri, Nine-Tailed Fox',
      setCode: 'ogn',
      domain: 'Mind',
      energy: 4,
      might: 5,
      power: 1,
    });
  });

  it('getCardById selects the exact print from /cards/riftbound/{id}', async () => {
    const alt = { ...wireCard, collector_number: '11a', name: 'Ahri Alt' };
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify([wireCard, alt]), { status: 200 }));

    const card = await adapter.getCardById('ogn-011/11A');

    expect(card?.name).toBe('Ahri Alt');
    expect(card?.id).toBe('ogn-011/11a');
  });

  it('getSets maps sets via the shared set mapper', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          items: [{ id: 's1', name: 'Origins', set_id: 'ogn', card_count: 298, published_on: '2025-10-01' }],
        }),
        { status: 200 },
      ),
    );

    const sets = await adapter.getSets();
    expect(sets).toEqual([{ id: 's1', code: 'ogn', name: 'Origins', cardCount: 298, releaseDate: '2025-10-01' }]);
  });

  it('returns null on 404 and throws ApiResponseError on non-OK responses', async () => {
    fetchSpy.mockResolvedValueOnce(new Response('not found', { status: 404 }));
    expect(await adapter.getCardByRiftboundId('missing-001')).toBeNull();

    fetchSpy.mockResolvedValueOnce(new Response('error', { status: 500 }));
    await expect(adapter.getSets()).rejects.toBeInstanceOf(ApiResponseError);
  });

  it('gracefully degrades unsupported riftapi features and scans sets for getUpdatedCards', async () => {
    expect(adapter.supportsServerFilters).toBe(false);
    expect(await adapter.getCardVariants('ogn-011')).toEqual([]);
    expect(await adapter.getKeywords()).toEqual([]);
    expect(await adapter.getHealth()).toBeNull();

    const freshCard = {
      ...wireCard,
      metadata: { ...wireCard.metadata, updated_on: '2026-12-21T01:00:00Z' },
    };
    const oldCard = {
      ...wireCard,
      collector_number: 12,
      metadata: { ...wireCard.metadata, updated_on: '2026-12-01T01:00:00Z' },
    };
    fetchSpy
      .mockResolvedValueOnce(new Response(JSON.stringify({ items: [{ id: 's1', name: 'Origins', set_id: 'ogn' }] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ items: [oldCard, freshCard], total: 2, page: 1, size: 100, pages: 1 }), { status: 200 }));

    const result = await adapter.getUpdatedCards(new Date('2026-12-20T00:00:00Z'));
    expect(result.cards).toHaveLength(1);
    expect(result.cards[0]?.id).toBe('ogn-011/11');
  });
});
