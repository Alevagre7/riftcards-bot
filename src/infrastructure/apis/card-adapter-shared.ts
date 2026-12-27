// Shared helpers for ICardRepository HTTP adapters (RiftapiAdapter and RiftcodexAdapter):
// composite key parsing, pure wire-to-domain Card/Set mapping, URL building,
// and JSON fetching with unified error mapping.

import type { Card } from '../../core/entities/card.js';
import type { Set } from '../../core/entities/set.js';
import { ApiResponseError, ApiTimeoutError } from '../../core/errors/index.js';
import { DomainError } from '../../core/errors/base-error.js';
import { fetchWithRetry } from '../../utils/api-client.js';

export interface CompositeCardKey {
  readonly riftboundId: string;
  readonly collectorNumber: string | null;
}

/** Parse a composite card key (`riftboundId/collectorNumber` or bare `riftboundId`). */
export function parseCompositeCardKey(id: string): CompositeCardKey | null {
  const slash = id.indexOf('/');
  const riftboundId = (slash < 0 ? id : id.slice(0, slash)).trim();
  const collectorNumber = slash < 0 ? null : id.slice(slash + 1).trim();
  if (!riftboundId || (slash >= 0 && !collectorNumber)) return null;
  return { riftboundId, collectorNumber };
}

/** Select a matching print by collector number, or the first print when none is given. */
export function selectCardByCollectorNumber(
  cards: readonly Card[],
  collectorNumber: string | null,
): Card | null {
  if (collectorNumber == null) return cards[0] ?? null;
  const normalized = collectorNumber.toLowerCase();
  return cards.find((card) => card.collectorNumber.toLowerCase() === normalized) ?? null;
}

export interface CardWireData {
  id?: string | undefined;
  name: string;
  riftbound_id?: string | null | undefined;
  tcgplayer_id?: string | null | undefined;
  collector_number: number | string;
  attributes?: {
    energy?: number | null | undefined;
    might?: number | null | undefined;
    power?: number | null | undefined;
  } | null | undefined;
  classification?: {
    type?: string | undefined;
    supertype?: string | null | undefined;
    rarity?: string | undefined;
    domain?: string[] | undefined;
  } | null | undefined;
  text?: {
    rich?: string | undefined;
    plain?: string | undefined;
    flavour?: string | null | undefined;
  } | null | undefined;
  set?: {
    set_id?: string | undefined;
    label?: string | undefined;
  } | null | undefined;
  media?: {
    image_url?: string | null | undefined;
    artist?: string | null | undefined;
    accessibility_text?: string | null | undefined;
  } | null | undefined;
  tags?: string[] | null | undefined;
  orientation?: string | null | undefined;
  metadata?: {
    clean_name?: string | undefined;
    first_seen_on?: string | null | undefined;
    updated_on?: string | null | undefined;
    alternate_art?: boolean | undefined;
    overnumbered?: boolean | undefined;
    signature?: boolean | undefined;
    source?: string | null | undefined;
  } | null | undefined;
}

export interface SetWireData {
  id: string;
  name: string;
  set_id: string;
  card_count?: number | null | undefined;
  published_on?: string | null | undefined;
}

export function mapWireCardToCard(
  api: CardWireData,
  options?: { readonly fallbackRiftboundIdFromId?: boolean },
): Card {
  const collectorNumber = String(api.collector_number);
  const rawRiftboundId = options?.fallbackRiftboundIdFromId
    ? (api.riftbound_id ?? api.id ?? '')
    : (api.riftbound_id ?? '');
  const riftboundId = rawRiftboundId.toLowerCase();
  const id = riftboundId
    ? `${riftboundId}/${collectorNumber}`
    : (api.id || collectorNumber);

  const result: { -readonly [K in keyof Card]: Card[K] } = {
    id,
    name: api.name,
    setCode: (api.set?.set_id ?? '').toLowerCase(),
    collectorNumber,
    rarity: api.classification?.rarity ?? '',
    type: api.classification?.type ?? '',
    keywords: api.tags ?? [],
  };

  if (api.set?.label != null) result.setName = api.set.label;
  if (api.classification?.supertype != null) result.supertype = api.classification.supertype;
  if (api.classification?.domain != null && api.classification.domain.length > 0) {
    result.domain = api.classification.domain.join(', ');
  }
  if (api.attributes?.energy != null) result.energy = api.attributes.energy;
  if (api.attributes?.might != null) result.might = api.attributes.might;
  if (api.attributes?.power != null) result.power = api.attributes.power;
  if (api.text?.plain) result.text = api.text.plain;
  if (api.media?.artist != null) result.artist = api.media.artist;
  if (api.media?.image_url != null) result.imageUrl = api.media.image_url;
  if (riftboundId) result.riftboundId = riftboundId;
  if (api.metadata) {
    if (api.metadata.first_seen_on != null) result.firstSeenOn = api.metadata.first_seen_on;
    if (api.metadata.updated_on != null) result.updatedOn = api.metadata.updated_on;
    if (api.metadata.alternate_art != null) result.isAlternateArt = api.metadata.alternate_art;
    if (api.metadata.overnumbered != null) result.isOvernumbered = api.metadata.overnumbered;
    if (api.metadata.signature != null) result.isSignature = api.metadata.signature;
    if (api.metadata.source) result.source = api.metadata.source;
  }

  return result;
}

export function mapWireSetToSet(api: SetWireData): Set {
  return {
    id: api.id,
    code: api.set_id,
    name: api.name,
    ...(api.published_on != null ? { releaseDate: api.published_on } : {}),
    ...(api.card_count != null ? { cardCount: api.card_count } : {}),
  };
}

export function buildAdapterUrl(
  baseUrl: string,
  path: string,
  queryParams?: URLSearchParams,
): string {
  const url = new URL(path, baseUrl);
  if (queryParams) url.search = queryParams.toString();
  return url.toString();
}

export async function fetchAdapterJson(
  providerName: string,
  url: string,
  options: { readonly timeoutMs: number; readonly retryAttempts: number },
): Promise<unknown> {
  try {
    const response = await fetchWithRetry(url, {
      timeout: options.timeoutMs,
      retries: options.retryAttempts,
      headers: { Accept: 'application/json' },
    });

    if (response.status === 404) {
      return null;
    }

    if (!response.ok) {
      throw new ApiResponseError(providerName, response.status);
    }

    try {
      return await response.json();
    } catch {
      throw new ApiResponseError(providerName, 502, 'Invalid JSON response');
    }
  } catch (error) {
    if (error instanceof DomainError) throw error;
    throw new ApiTimeoutError(providerName);
  }
}
