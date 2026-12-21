// /search — filtered card search backed by riftapi's composable filters
// and full-text search. Supports key:value filters alongside optional
// free-text query terms.

import { Context, Markup } from 'telegraf';
import { ICardRepository, SearchCardsOptions } from '../../core/ports/card-repository.js';
import { escapeHtml } from '../formatters/card-formatter.js';
import { formatVersionLabel, sortByVersion } from '../formatters/card-label.js';
import { resolveHasVariants, sendCardPreview } from '../utils/send-card-preview.js';
import { stripCommand } from '../utils/strip-command.js';

interface SearchCommandDeps {
  cardRepository: ICardRepository;
}

const SEARCH_USAGE = [
  'Usage: /search [filters] [query]',
  '',
  'Filters:',
  '  domain:<name>        (e.g. domain:Fury)',
  '  type:<name>          (e.g. type:Unit)',
  '  rarity:<name>        (e.g. rarity:Rare)',
  '  energy:<n>           (integer)',
  '  might:<n>            (integer)',
  '  power:<n>            (integer)',
  '  tag:<name>',
  '  keyword:<word>',
  '  alt:true|false',
  '  overnumbered:true|false',
  '  signature:true|false',
  '',
  'Example: /search domain:Fury type:Unit energy:3 dragon',
].join('\n');

const FILTER_KEYS = new Set([
  'domain',
  'type',
  'rarity',
  'energy',
  'might',
  'power',
  'tag',
  'keyword',
  'alt',
  'overnumbered',
  'signature',
]);

export type ParseSearchResult =
  | { readonly ok: true; readonly options: SearchCardsOptions; readonly hasCriteria: boolean }
  | { readonly ok: false; readonly error: string };

function tokenize(input: string): string[] {
  const tokens: string[] = [];
  const regex = /(?:[^\s"]+|"[^"]*")+/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(input)) !== null) {
    tokens.push(match[0]);
  }
  return tokens;
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function parseIntFilter(key: string, value: string): number | null {
  if (!/^-?\d+$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : null;
}

function parseBoolFilter(value: string): boolean | null {
  const lower = value.toLowerCase();
  if (lower === 'true') return true;
  if (lower === 'false') return false;
  return null;
}

export function parseSearchInput(raw: string): ParseSearchResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, options: { query: '', limit: 10 }, hasCriteria: false };
  }

  const options: SearchCardsOptions = { query: '', limit: 10 };
  const freeText: string[] = [];
  let hasFilter = false;

  for (const token of tokenize(trimmed)) {
    const colon = token.indexOf(':');
    if (colon <= 0) {
      freeText.push(unquote(token));
      continue;
    }

    const key = token.slice(0, colon).toLowerCase();
    if (!FILTER_KEYS.has(key)) {
      freeText.push(unquote(token));
      continue;
    }

    const value = unquote(token.slice(colon + 1));
    if (!value) {
      return { ok: false, error: `Missing value for ${key}: filter.` };
    }

    hasFilter = true;
    switch (key) {
      case 'domain':
        options.domain = value;
        break;
      case 'type':
        options.type = value;
        break;
      case 'rarity':
        options.rarity = value;
        break;
      case 'tag':
        options.tag = value;
        break;
      case 'keyword':
        options.keyword = value;
        break;
      case 'energy':
      case 'might':
      case 'power': {
        const num = parseIntFilter(key, value);
        if (num === null) {
          return { ok: false, error: `Invalid value for ${key}: "${value}". Expected an integer.` };
        }
        options[key] = num;
        break;
      }
      case 'alt': {
        const boolVal = parseBoolFilter(value);
        if (boolVal === null) {
          return { ok: false, error: `Invalid value for alt: "${value}". Expected true or false.` };
        }
        options.alternateArt = boolVal;
        break;
      }
      case 'overnumbered': {
        const boolVal = parseBoolFilter(value);
        if (boolVal === null) {
          return { ok: false, error: `Invalid value for overnumbered: "${value}". Expected true or false.` };
        }
        options.overnumbered = boolVal;
        break;
      }
      case 'signature': {
        const boolVal = parseBoolFilter(value);
        if (boolVal === null) {
          return { ok: false, error: `Invalid value for signature: "${value}". Expected true or false.` };
        }
        options.signature = boolVal;
        break;
      }
    }
  }

  options.query = freeText.join(' ').trim();
  const hasCriteria = hasFilter || options.query.length > 0;
  return { ok: true, options, hasCriteria };
}

export function createSearchCommand(deps: SearchCommandDeps) {
  return async (ctx: Context) => {
    if (deps.cardRepository.supportsServerFilters === false) {
      await ctx.reply(
        'Filtered /search requires CARD_SOURCE=riftapi. Use /card <name> to look up cards on riftcodex.',
      );
      return;
    }

    const text =
      ctx.message && 'text' in ctx.message && typeof ctx.message.text === 'string'
        ? ctx.message.text
        : '';
    const rawArgs = stripCommand(text, 'search');
    const parsed = parseSearchInput(rawArgs);

    if (!parsed.ok) {
      await ctx.reply(`${parsed.error}\n\n${SEARCH_USAGE}`);
      return;
    }

    if (!parsed.hasCriteria) {
      await ctx.reply(SEARCH_USAGE);
      return;
    }

    await ctx.sendChatAction('typing');
    const results = await deps.cardRepository.searchCards(parsed.options);

    if (results.cards.length === 0) {
      let message = 'No cards matched your search filters.';
      if (parsed.options.keyword && deps.cardRepository.getKeywords) {
        try {
          const available = await deps.cardRepository.getKeywords();
          const needle = parsed.options.keyword.toLowerCase();
          const hints = available
            .filter((k) => k.toLowerCase().includes(needle))
            .slice(0, 5);
          if (hints.length > 0) {
            message += `\nSimilar keywords: ${hints.join(', ')}`;
          }
        } catch {
          // Ignore keyword hint failures cleanly.
        }
      }
      await ctx.reply(message);
      return;
    }

    if (results.cards.length === 1 && results.cards[0]) {
      const showVariants = await resolveHasVariants(deps.cardRepository, results.cards[0]);
      await sendCardPreview(ctx, results.cards[0], { showVariants });
      return;
    }

    const sorted = sortByVersion(results.cards);
    const buttons = sorted
      .filter((c) => Buffer.byteLength(`card:${c.id}`) <= 64)
      .map((c) => [
        Markup.button.callback(
          `${c.name} [${formatVersionLabel(c)}]`,
          `card:${c.id}`,
        ),
      ]);

    const safeArgs = escapeHtml(rawArgs);
    await ctx.reply(
      `Search "<b>${safeArgs}</b>" (${results.total} found, showing ${sorted.length}):`,
      {
        parse_mode: 'HTML',
        ...Markup.inlineKeyboard(buttons),
      },
    );
  };
}
