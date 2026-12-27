// RiftapiAdapter implements ICardRepository against the self-hosted
// riftapi. Shared composite key parsing, Card/Set mapping, and JSON fetching
// live in card-adapter-shared.ts.

import { z } from 'zod';
import {
  CardSourceHealth,
  ICardRepository,
  SearchCardsOptions,
  SearchCardsResult,
} from '../../core/ports/card-repository.js';
import { Card } from '../../core/entities/card.js';
import { Set } from '../../core/entities/set.js';
import { ApiResponseError, ApiTimeoutError } from '../../core/errors/index.js';
import { DomainError } from '../../core/errors/base-error.js';
import { fetchWithRetry } from '../../utils/api-client.js';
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
    first_seen_on: z.string().optional().nullable(),
    updated_on: z.string().optional().nullable(),
    alternate_art: z.boolean().optional(),
    overnumbered: z.boolean().optional(),
    signature: z.boolean().optional(),
    source: z.string().optional().nullable(),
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

const RiftapiVariantsResponseSchema = z.object({
  riftbound_id: z.string(),
  set_id: z.string(),
  collector_number: z.union([z.number(), z.string()]),
  total: z.number().int().nonnegative(),
  items: z.array(RiftapiCardSchema),
});

const RiftapiIndexResponseSchema = z.object({
  total: z.number().int().nonnegative(),
  type: z.string(),
  values: z.array(z.union([z.string(), z.number()])),
});

const RiftapiHealthResponseSchema = z.object({
  status: z.enum(['ok', 'degraded', 'error']),
  degraded: z.boolean(),
  snapshot: z.object({
    published_at: z.string().nullable().optional(),
    card_count: z.number().int().nonnegative().nullable().optional(),
    build_id: z.string().nullable().optional(),
  }).nullable(),
  last_attempt: z.object({
    attempted_at: z.string().nullable().optional(),
    status: z.string().nullable().optional(),
    error: z.string().nullable().optional(),
  }).nullable(),
  error: z.string().nullable().optional(),
});

function appendCardFilterParams(params: URLSearchParams, options: SearchCardsOptions): void {
  if (options.setId) params.set('set_id', options.setId);
  if (options.domain) params.set('domain', options.domain);
  if (options.type) params.set('type', options.type);
  if (options.rarity) params.set('rarity', options.rarity);
  if (options.tag) params.set('tag', options.tag);
  if (options.energy !== undefined) params.set('energy', String(options.energy));
  if (options.might !== undefined) params.set('might', String(options.might));
  if (options.power !== undefined) params.set('power', String(options.power));
  if (options.alternateArt !== undefined) params.set('alternate_art', String(options.alternateArt));
  if (options.overnumbered !== undefined) params.set('overnumbered', String(options.overnumbered));
  if (options.signature !== undefined) params.set('signature', String(options.signature));
  if (options.page) params.set('page', String(options.page));
  if (options.limit) params.set('size', String(options.limit));
  if (options.sort) params.set('sort', options.sort);
  if (options.dir) params.set('dir', String(options.dir));
}

interface RiftapiAdapterOptions {
  baseUrl: string;
  timeoutMs: number;
  retryAttempts: number;
}

export class RiftapiAdapter implements ICardRepository {
  readonly supportsServerFilters = true;

  constructor(private options: RiftapiAdapterOptions) {}

  async searchCards(options: SearchCardsOptions): Promise<SearchCardsResult> {
    const params = new URLSearchParams();
    const queryParts = [options.query.trim(), options.keyword?.trim() ?? ''].filter(Boolean);
    const combinedQuery = queryParts.join(' ');
    appendCardFilterParams(params, options);

    const path = combinedQuery ? '/cards/search' : '/cards';
    if (combinedQuery) params.set('query', combinedQuery);

    const data = await this.fetchJson(buildAdapterUrl(this.options.baseUrl, path, params));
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

  async getNewCards(
    since: Date,
    options?: { limit?: number; page?: number },
  ): Promise<SearchCardsResult> {
    return this.getCardsSince('first_seen_since', since, options);
  }

  async getUpdatedCards(
    since: Date,
    options?: { limit?: number; page?: number },
  ): Promise<SearchCardsResult> {
    return this.getCardsSince('updated_since', since, options);
  }

  private async getCardsSince(
    paramName: 'first_seen_since' | 'updated_since',
    since: Date,
    options?: { limit?: number; page?: number },
  ): Promise<SearchCardsResult> {
    const page = options?.page ?? 1;
    const limit = options?.limit ?? 100;
    const params = new URLSearchParams();
    params.set(paramName, since.toISOString());
    params.set('page', String(page));
    params.set('size', String(limit));

    const data = await this.fetchJson(buildAdapterUrl(this.options.baseUrl, '/cards', params));
    if (!data) {
      return { cards: [], total: 0, page, hasMore: false };
    }

    const parsed = RiftapiSearchResponseSchema.parse(data);
    return {
      cards: parsed.items.map((c) => mapRiftapiCardToCard(c)),
      total: parsed.total,
      page: parsed.page,
      hasMore: parsed.page < parsed.pages,
    };
  }

  async getCardVariants(riftboundId: string): Promise<Card[]> {
    const cleanId = riftboundId.toLowerCase().trim();
    if (!cleanId) return [];

    const data = await this.fetchJson(
      buildAdapterUrl(this.options.baseUrl, `/cards/variants/${encodeURIComponent(cleanId)}`),
    );
    if (!data) return [];

    const parsed = RiftapiVariantsResponseSchema.safeParse(data);
    if (!parsed.success) return [];
    return parsed.data.items.map((card) => mapRiftapiCardToCard(card));
  }

  async getKeywords(): Promise<string[]> {
    const data = await this.fetchJson(buildAdapterUrl(this.options.baseUrl, '/index/keywords'));
    if (!data) return [];
    const parsed = RiftapiIndexResponseSchema.safeParse(data);
    if (!parsed.success) return [];
    return parsed.data.values.map((v) => String(v));
  }

  async getHealth(): Promise<CardSourceHealth | null> {
    const url = buildAdapterUrl(this.options.baseUrl, '/health');
    try {
      const response = await fetchWithRetry(url, {
        timeout: this.options.timeoutMs,
        retries: 1,
        headers: { Accept: 'application/json' },
      });
      if (response.status !== 200 && response.status !== 503) {
        throw new ApiResponseError('Riftapi', response.status);
      }
      let json: unknown;
      try {
        json = await response.json();
      } catch {
        throw new ApiResponseError('Riftapi', 502, 'Invalid JSON response');
      }
      const parsed = RiftapiHealthResponseSchema.parse(json);
      return {
        status: parsed.status,
        degraded: parsed.degraded,
        snapshot: parsed.snapshot
          ? {
              publishedAt: parsed.snapshot.published_at ?? null,
              cardCount: parsed.snapshot.card_count ?? null,
              buildId: parsed.snapshot.build_id ?? null,
            }
          : null,
        lastAttempt: parsed.last_attempt
          ? {
              attemptedAt: parsed.last_attempt.attempted_at ?? null,
              status: parsed.last_attempt.status ?? null,
              error: parsed.last_attempt.error ?? null,
            }
          : null,
        ...(parsed.error !== undefined ? { error: parsed.error } : {}),
      };
    } catch (error) {
      if (error instanceof DomainError) throw error;
      throw new ApiTimeoutError('Riftapi');
    }
  }

  private fetchJson(url: string): Promise<unknown> {
    return fetchAdapterJson('Riftapi', url, this.options);
  }
}
