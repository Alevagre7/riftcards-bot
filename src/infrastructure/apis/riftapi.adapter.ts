// RiftapiAdapter implements ICardRepository against the self-hosted
// riftapi. Shared composite key parsing, Card/Set mapping, and JSON fetching
// live in card-adapter-shared.ts.

import { z } from 'zod';
import { ICardRepository, SearchCardsOptions, SearchCardsResult } from '../../core/ports/card-repository.js';
import { Card } from '../../core/entities/card.js';
import { Set } from '../../core/entities/set.js';
import {
  buildAdapterUrl,
  fetchAdapterJson,
  mapWireSetToSet,
  parseCompositeCardKey,
  selectCardByCollectorNumber,
} from './card-adapter-shared.js';
import { mapRiftapiCardToCard, type RiftapiCard } from './riftapi-mapper.js';

const RiftapiCardSchema = z.object({
  id: z.string().optional(),
  name: z.string(),
  riftbound_id: z.string().optional().nullable(),
  tcgplayer_id: z.string().optional().nullable(),
  collector_number: z.union([z.number(), z.string()]),
  attributes: z.object({
    energy: z.number().optional().nullable(),
    might: z.number().optional().nullable(),
    power: z.number().optional().nullable(),
  }).optional().nullable(),
  classification: z.object({
    type: z.string().optional(),
    supertype: z.string().optional().nullable(),
    rarity: z.string().optional(),
    domain: z.array(z.string()).optional(),
  }).optional().nullable(),
  text: z.object({
    rich: z.string().optional(),
    plain: z.string().optional(),
    flavour: z.string().optional().nullable(),
  }).optional().nullable(),
  set: z.object({
    set_id: z.string().optional(),
    label: z.string().optional(),
  }).optional().nullable(),
  media: z.object({
    image_url: z.string().optional().nullable(),
    artist: z.string().optional().nullable(),
    accessibility_text: z.string().optional().nullable(),
  }).optional().nullable(),
  tags: z.array(z.string()).optional().nullable(),
  orientation: z.string().optional().nullable(),
  metadata: z.object({
    clean_name: z.string().optional(),
    updated_on: z.string().optional().nullable(),
    alternate_art: z.boolean().optional(),
    overnumbered: z.boolean().optional(),
    signature: z.boolean().optional(),
  }).optional().nullable(),
}).passthrough().transform((card): RiftapiCard => card as RiftapiCard);

const RiftapiSearchResponseSchema = z.object({
  items: z.array(RiftapiCardSchema),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  size: z.number().int().nonnegative(),
  pages: z.number().int().nonnegative(),
});

const RiftapiSetsResponseSchema = z.object({
  items: z.array(z.unknown()),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  size: z.number().int().nonnegative(),
  pages: z.number().int().nonnegative(),
});

const RiftapiSetSchema = z.object({
  id: z.string(),
  name: z.string(),
  set_id: z.string(),
  card_count: z.number().int().nonnegative().optional().nullable(),
  tcgplayer_id: z.string().optional().nullable(),
  cardmarket_id: z.string().optional().nullable(),
  published_on: z.string().optional().nullable(),
});

interface RiftapiAdapterOptions {
  baseUrl: string;
  timeoutMs: number;
  retryAttempts: number;
}

export class RiftapiAdapter implements ICardRepository {
  constructor(private options: RiftapiAdapterOptions) {}

  async searchCards(options: SearchCardsOptions): Promise<SearchCardsResult> {
    const params = new URLSearchParams();
    params.set('query', options.query);
    if (options.setId) params.set('set_id', options.setId);
    if (options.page) params.set('page', String(options.page));
    if (options.limit) params.set('size', String(options.limit));
    if (options.sort) params.set('sort', options.sort);
    if (options.dir) params.set('dir', String(options.dir));

    const data = await this.fetchJson(buildAdapterUrl(this.options.baseUrl, '/cards/search', params));
    if (!data) {
      return { cards: [], total: 0, page: options.page ?? 1, hasMore: false };
    }

    const parsed = RiftapiSearchResponseSchema.parse(data);
    return {
      cards: parsed.items.map((c) => mapRiftapiCardToCard(c)),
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

    const parsed = z.array(RiftapiCardSchema).safeParse(data);
    if (!parsed.success) return [];
    return parsed.data.map((card) => mapRiftapiCardToCard(card));
  }

  async getCardByName(name: string): Promise<Card | null> {
    const params = new URLSearchParams();
    params.set('exact', name);
    const data = await this.fetchJson(buildAdapterUrl(this.options.baseUrl, '/cards/name', params));
    if (!data) return null;

    const parsed = RiftapiSearchResponseSchema.parse(data);
    const first = parsed.items[0];
    return first ? mapRiftapiCardToCard(first) : null;
  }

  async getCardByTcgPlayerId(_productId: string): Promise<Card | null> {
    return null;
  }

  async getSets(): Promise<Set[]> {
    const params = new URLSearchParams();
    params.set('size', '100');
    const data = await this.fetchJson(buildAdapterUrl(this.options.baseUrl, '/sets', params));
    if (!data) return [];

    const parsed = RiftapiSetsResponseSchema.parse(data);
    return (parsed.items as unknown[]).map((raw) => mapWireSetToSet(RiftapiSetSchema.parse(raw)));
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

    const parsed = RiftapiSearchResponseSchema.parse(data);
    return {
      cards: parsed.items.map((c) => mapRiftapiCardToCard(c)),
      total: parsed.total,
      page: parsed.page,
      hasMore: parsed.page < parsed.pages,
    };
  }

  async getRandomCard(): Promise<Card | null> {
    const data = await this.fetchJson(buildAdapterUrl(this.options.baseUrl, '/cards/random'));
    if (!data) return null;
    const parsed = RiftapiCardSchema.safeParse(data);
    return parsed.success ? mapRiftapiCardToCard(parsed.data) : null;
  }

  private fetchJson(url: string): Promise<unknown> {
    return fetchAdapterJson('Riftapi', url, this.options);
  }
}
