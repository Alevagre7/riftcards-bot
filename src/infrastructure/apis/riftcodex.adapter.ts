// RiftcodexAdapter is the env-flagged fallback behind CARD_SOURCE=riftcodex.
// Shared composite key parsing, Card/Set mapping, and JSON fetching live in
// card-adapter-shared.ts.

import { z } from 'zod';
import {
  CardSourceHealth,
  ICardRepository,
  SearchCardsOptions,
  SearchCardsResult,
} from '../../core/ports/card-repository.js';
import { Card } from '../../core/entities/card.js';
import { Set } from '../../core/entities/set.js';
import {
  buildAdapterUrl,
  fetchAdapterJson,
  mapWireCardToCard,
  mapWireSetToSet,
  parseCompositeCardKey,
  selectCardByCollectorNumber,
} from './card-adapter-shared.js';

const RiftcodexAttributesSchema = z.object({
  energy: z.number().optional().nullable(),
  might: z.number().optional().nullable(),
  power: z.number().optional().nullable(),
});

const RiftcodexClassificationSchema = z.object({
  type: z.string(),
  supertype: z.string().optional().nullable(),
  rarity: z.string(),
  domain: z.array(z.string()).optional().default([]),
});

const RiftcodexTextSchema = z.object({
  rich: z.string().optional().default(''),
  plain: z.string().optional().default(''),
  flavour: z.string().optional().nullable(),
});

const RiftcodexSetInfoSchema = z.object({
  set_id: z.string(),
  label: z.string(),
});

const RiftcodexMediaSchema = z.object({
  image_url: z.string().optional().nullable(),
  artist: z.string().optional().nullable(),
  accessibility_text: z.string().optional().nullable(),
});

const RiftcodexMetadataSchema = z.object({
  clean_name: z.string(),
  updated_on: z.string().optional().nullable(),
  alternate_art: z.boolean().optional(),
  overnumbered: z.boolean().optional(),
  signature: z.boolean().optional(),
});

const RiftcodexCardSchema = z.object({
  id: z.string(),
  name: z.string(),
  riftbound_id: z.string().optional().nullable(),
  tcgplayer_id: z.string().optional().nullable(),
  collector_number: z.union([z.number(), z.string()]),
  attributes: RiftcodexAttributesSchema.optional().nullable(),
  classification: RiftcodexClassificationSchema.optional().nullable(),
  text: RiftcodexTextSchema.optional().nullable(),
  set: RiftcodexSetInfoSchema.optional().nullable(),
  media: RiftcodexMediaSchema.optional().nullable(),
  tags: z.array(z.string()).optional().nullable(),
  orientation: z.string().optional().nullable(),
  metadata: RiftcodexMetadataSchema.optional().nullable(),
});

const RiftcodexSearchResponseSchema = z.object({
  items: z.array(RiftcodexCardSchema),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  size: z.number().int().positive(),
  pages: z.number().int().nonnegative(),
});

const RiftcodexSetSchema = z.object({
  id: z.string(),
  name: z.string(),
  set_id: z.string(),
  card_count: z.number().int().nonnegative().optional().nullable(),
  tcgplayer_id: z.string().optional().nullable(),
  cardmarket_id: z.union([z.string(), z.array(z.string())]).optional().nullable(),
  published_on: z.string().optional().nullable(),
});

const RiftcodexSetsResponseSchema = z.object({
  items: z.array(RiftcodexSetSchema),
});

interface RiftcodexAdapterOptions {
  baseUrl: string;
  timeoutMs: number;
  retryAttempts: number;
}

export class RiftcodexAdapter implements ICardRepository {
  readonly supportsServerFilters = false;

  constructor(private options: RiftcodexAdapterOptions) {}

  async searchCards(options: SearchCardsOptions): Promise<SearchCardsResult> {
    const params = new URLSearchParams();
    params.set('fuzzy', options.query);
    if (options.setId) params.set('set_id', options.setId);
    if (options.page) params.set('page', String(options.page));
    if (options.limit) params.set('size', String(options.limit));
    if (options.sort) params.set('sort', options.sort);
    if (options.dir) params.set('dir', options.dir);

    const data = await this.fetchJson(buildAdapterUrl(this.options.baseUrl, '/cards/name', params));
    if (!data) {
      return { cards: [], total: 0, page: options.page ?? 1, hasMore: false };
    }

    const parsed = RiftcodexSearchResponseSchema.parse(data);

    return {
      cards: parsed.items.map((c) => mapWireCardToCard(c)),
      total: parsed.total,
      page: parsed.page,
      hasMore: parsed.page < parsed.pages,
    };
  }

  async getCardById(id: string): Promise<Card | null> {
    const key = parseCompositeCardKey(id);
    if (!key) return null;
    const cards = await this.getCardsByRiftboundId(key.riftboundId);
    return selectCardByCollectorNumber(cards, key.collectorNumber);
  }

  async getCardByRiftboundId(riftboundId: string): Promise<Card | null> {
    const cards = await this.getCardsByRiftboundId(riftboundId);
    return cards[0] ?? null;
  }

  private async getCardsByRiftboundId(riftboundId: string): Promise<Card[]> {
    const cleanId = riftboundId.toLowerCase().trim();
    if (!cleanId) return [];

    const data = await this.fetchJson(
      buildAdapterUrl(this.options.baseUrl, `/cards/riftbound/${encodeURIComponent(cleanId)}`),
    );
    if (!data) return [];

    const parsed = z.array(RiftcodexCardSchema).safeParse(data);
    if (!parsed.success) return [];
    return parsed.data.map((card) => mapWireCardToCard(card));
  }

  async getCardByName(name: string): Promise<Card | null> {
    const params = new URLSearchParams();
    params.set('fuzzy', name);
    params.set('size', '1');

    const data = await this.fetchJson(buildAdapterUrl(this.options.baseUrl, '/cards/name', params));
    if (!data) return null;

    const parsed = RiftcodexSearchResponseSchema.parse(data);
    const first = parsed.items[0];
    return first ? mapWireCardToCard(first) : null;
  }

  async getCardByTcgPlayerId(productId: string): Promise<Card | null> {
    const data = await this.fetchJson(
      buildAdapterUrl(this.options.baseUrl, `/cards/tcgplayer/${encodeURIComponent(productId)}`),
    );
    if (!data) return null;

    const parsed = RiftcodexCardSchema.parse(data);
    return mapWireCardToCard(parsed);
  }

  async getSets(): Promise<Set[]> {
    const params = new URLSearchParams();
    params.set('size', '100');

    const data = await this.fetchJson(buildAdapterUrl(this.options.baseUrl, '/sets', params));
    if (!data) return [];

    const parsed = RiftcodexSetsResponseSchema.parse(data);
    return parsed.items.map((s) => mapWireSetToSet(s));
  }

  async getCardsBySet(
    setCode: string,
    page?: number,
    limit?: number,
  ): Promise<SearchCardsResult> {
    const p = page ?? 1;
    const l = limit ?? 50;
    const params = new URLSearchParams();
    params.set('set_id', setCode);
    params.set('page', String(p));
    params.set('size', String(l));

    const data = await this.fetchJson(buildAdapterUrl(this.options.baseUrl, '/cards', params));
    if (!data) {
      return { cards: [], total: 0, page: p, hasMore: false };
    }

    const parsed = RiftcodexSearchResponseSchema.parse(data);

    return {
      cards: parsed.items.map((c) => mapWireCardToCard(c)),
      total: parsed.total,
      page: parsed.page,
      hasMore: parsed.page < parsed.pages,
    };
  }

  async getRandomCard(): Promise<Card | null> {
    const indexData = await this.fetchJson(buildAdapterUrl(this.options.baseUrl, '/index/card-names'));
    if (indexData) {
      const parsed = z.object({
        values: z.array(z.union([z.string(), z.number()])),
      }).safeParse(indexData);
      if (parsed.success && parsed.data.values.length > 0) {
        const idx = Math.floor(Math.random() * parsed.data.values.length);
        const name = String(parsed.data.values[idx]);
        if (name) return this.getCardByName(name);
      }
    }
    return null;
  }

  async getUpdatedCards(
    since: Date,
    options?: { limit?: number; page?: number },
  ): Promise<SearchCardsResult> {
    const sinceMs = since.getTime();
    const limit = options?.limit ?? 100;
    const page = options?.page ?? 1;
    const sets = await this.getSets();
    const matched: Card[] = [];
    const CONCURRENCY = 4;
    const MAX_PAGES_PER_SET = 20;

    for (let offset = 0; offset < sets.length; offset += CONCURRENCY) {
      const batch = sets.slice(offset, offset + CONCURRENCY);
      const batchResults = await Promise.all(
        batch.map(async (set) => {
          const found: Card[] = [];
          let setPage = 1;
          while (setPage <= MAX_PAGES_PER_SET) {
            const result = await this.getCardsBySet(set.code, setPage, 100);
            for (const card of result.cards) {
              if (!card.updatedOn) continue;
              const ts = Date.parse(card.updatedOn);
              if (Number.isFinite(ts) && ts >= sinceMs) found.push(card);
            }
            if (!result.hasMore || result.cards.length === 0) break;
            setPage += 1;
          }
          return found;
        }),
      );
      for (const cards of batchResults) matched.push(...cards);
    }

    matched.sort((a, b) => (b.updatedOn ?? '').localeCompare(a.updatedOn ?? ''));
    const start = (page - 1) * limit;
    const slice = matched.slice(start, start + limit);
    return {
      cards: slice,
      total: matched.length,
      page,
      hasMore: start + slice.length < matched.length,
    };
  }

  async getCardVariants(_riftboundId: string): Promise<Card[]> {
    return [];
  }

  async getKeywords(): Promise<string[]> {
    return [];
  }

  async getHealth(): Promise<CardSourceHealth | null> {
    return null;
  }

  private fetchJson(url: string): Promise<unknown> {
    return fetchAdapterJson('Riftcodex', url, this.options);
  }
}
