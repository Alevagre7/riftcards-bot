// RiftapiCard → Card mapper. Delegates to the shared card wire mapper while
// preserving the RiftapiCard type and fallback to `api.id` for `riftboundId`.

import type { Card } from '../../core/entities/card.js';
import { mapWireCardToCard, type CardWireData } from './card-adapter-shared.js';

export type RiftapiCard = CardWireData;

export function mapRiftapiCardToCard(api: RiftapiCard): Card {
  return mapWireCardToCard(api, { fallbackRiftboundIdFromId: true });
}
