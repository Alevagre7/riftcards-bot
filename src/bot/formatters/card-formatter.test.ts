import { describe, expect, it } from 'vitest';
import type { Card } from '../../core/entities/card.js';
import { escapeHtml, formatCardDetails } from './card-formatter.js';

describe('escapeHtml', () => {
  it('escapes &, <, and >', () => {
    expect(escapeHtml('A & <B> > C')).toBe('A &amp; &lt;B&gt; &gt; C');
  });
});

describe('formatCardDetails', () => {
  it('formats full card metadata, stats, text, keywords, and artist with HTML escaping', () => {
    const card: Card = {
      id: 'ogn-011/11a',
      riftboundId: 'ogn-011a',
      name: 'Ahri <Fox> & Friend',
      setCode: 'ogn',
      collectorNumber: '11a',
      type: 'Unit',
      supertype: 'Champion',
      rarity: 'Mythic',
      domain: 'Mind, Calm',
      energy: 4,
      power: 1,
      might: 5,
      text: 'Deal 2 <damage> & draw.',
      keywords: ['Accelerate', 'Shield'],
      artist: 'Riot & Co',
      isAlternateArt: true,
    };

    const output = formatCardDetails(card);

    expect(output).toContain('<b>Ahri &lt;Fox&gt; &amp; Friend</b>');
    expect(output).toContain('OGN-011a · Alt Art');
    expect(output).toContain('Unit · Champion · Mythic');
    expect(output).toContain('<b>Domain:</b> Mind, Calm');
    expect(output).toContain('<b>Stats:</b> Energy 4 · Power 1 · Might 5');
    expect(output).toContain('Deal 2 &lt;damage&gt; &amp; draw.');
    expect(output).toContain('<b>Keywords:</b> Accelerate, Shield');
    expect(output).toContain('<i>Artist: Riot &amp; Co</i>');
  });

  it('omits optional sections when absent', () => {
    const minimal: Card = {
      id: 'ogn-001/1',
      name: 'Basic Rune',
      setCode: 'ogn',
      collectorNumber: '1',
      type: '',
      rarity: '',
      keywords: [],
    };
    const output = formatCardDetails(minimal);
    expect(output).toBe('<b>Basic Rune</b>\nOGN-1');
  });

  it('appends a preliminary source line for supplemental overlay cards', () => {
    const spoiler: Card = {
      id: 'lgc-223/223',
      riftboundId: 'lgc-223',
      name: 'Lux, Light of Demacia',
      setCode: 'lgc',
      collectorNumber: '223',
      type: 'Legend',
      rarity: 'Rare',
      keywords: [],
      source: 'piltoverarchive',
    };
    const output = formatCardDetails(spoiler);
    expect(output).toContain('<i>Source: Piltover Archive (preliminary)</i>');
  });
});
