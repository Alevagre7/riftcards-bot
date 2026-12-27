import type { Card } from '../../core/entities/card.js';
import { formatVersionLabel } from './card-label.js';

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function formatCardDetails(card: Card): string {
  const lines: string[] = [
    `<b>${escapeHtml(card.name)}</b>`,
    escapeHtml(formatVersionLabel(card)),
  ];

  const metaParts: string[] = [];
  if (card.type) metaParts.push(card.type);
  if (card.supertype) metaParts.push(card.supertype);
  if (card.rarity) metaParts.push(card.rarity);
  if (metaParts.length > 0) lines.push(escapeHtml(metaParts.join(' · ')));

  if (card.domain) lines.push(`<b>Domain:</b> ${escapeHtml(card.domain)}`);

  const stats: string[] = [];
  if (card.energy != null) stats.push(`Energy ${card.energy}`);
  if (card.power != null) stats.push(`Power ${card.power}`);
  if (card.might != null) stats.push(`Might ${card.might}`);
  if (stats.length > 0) lines.push(`<b>Stats:</b> ${escapeHtml(stats.join(' · '))}`);

  if (card.text) {
    lines.push('');
    lines.push(escapeHtml(card.text));
  }

  if (card.keywords.length > 0) {
    lines.push('');
    lines.push(`<b>Keywords:</b> ${escapeHtml(card.keywords.join(', '))}`);
  }

  if (card.artist) {
    lines.push(`<i>Artist: ${escapeHtml(card.artist)}</i>`);
  }

  if (card.source && card.source !== 'official') {
    const sourceLabel = card.source === 'piltoverarchive' ? 'Piltover Archive' : card.source;
    lines.push(`<i>Source: ${escapeHtml(sourceLabel)} (preliminary)</i>`);
  }

  return lines.join('\n');
}
