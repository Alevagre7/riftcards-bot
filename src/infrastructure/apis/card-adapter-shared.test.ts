import { describe, expect, it } from 'vitest';
import {
  mapWireCardToCard,
  mapWireSetToSet,
  parseCompositeCardKey,
  selectCardByCollectorNumber,
} from './card-adapter-shared.js';

describe('card-adapter-shared', () => {
  it('parses bare and composite card keys', () => {
    expect(parseCompositeCardKey('ogn-011')).toEqual({
      riftboundId: 'ogn-011',
      collectorNumber: null,
    });
    expect(parseCompositeCardKey('ogn-011/298a')).toEqual({
      riftboundId: 'ogn-011',
      collectorNumber: '298a',
    });
    expect(parseCompositeCardKey('ogn-011/')).toBeNull();
    expect(parseCompositeCardKey('/298')).toBeNull();
    expect(parseCompositeCardKey('')).toBeNull();
  });

  it('selects matching collector number case-insensitively or falls back to first print', () => {
    const base = mapWireCardToCard({
      id: 'ogn-011',
      riftbound_id: 'ogn-011',
      name: 'Flameblade',
      collector_number: 11,
      classification: { type: 'Unit', rarity: 'Common', domain: ['Fury'] },
    });
    const alt = mapWireCardToCard({
      id: 'ogn-011',
      riftbound_id: 'ogn-011',
      name: 'Flameblade Alt',
      collector_number: '11A',
      classification: { type: 'Unit', rarity: 'Rare', domain: ['Fury'] },
    });

    expect(selectCardByCollectorNumber([base, alt], null)).toBe(base);
    expect(selectCardByCollectorNumber([base, alt], '11a')).toBe(alt);
    expect(selectCardByCollectorNumber([base, alt], '999')).toBeNull();
  });

  it('maps metadata.source when provided and omits it when absent', () => {
    const official = mapWireCardToCard({
      id: 'ogn-011',
      riftbound_id: 'ogn-011',
      name: 'Abandon',
      collector_number: 11,
      metadata: { clean_name: 'abandon' },
    });
    const overlay = mapWireCardToCard({
      id: 'lgc-223',
      riftbound_id: 'lgc-223',
      name: 'Lux, Light of Demacia',
      collector_number: 223,
      metadata: { clean_name: 'lux light of demacia', source: 'piltoverarchive' },
    });

    expect(official.source).toBeUndefined();
    expect(overlay.source).toBe('piltoverarchive');
  });

  it('maps Set wire objects consistently', () => {
    expect(
      mapWireSetToSet({
        id: 'set-1',
        set_id: 'ogn',
        name: 'Origins',
        card_count: 300,
        published_on: '2025-10-01',
      }),
    ).toEqual({
      id: 'set-1',
      code: 'ogn',
      name: 'Origins',
      cardCount: 300,
      releaseDate: '2025-10-01',
    });
  });
});
