import { Context, Markup } from 'telegraf';
import { ICardRepository } from '../../core/ports/card-repository.js';
import { resolveHasVariants, sendCardPreview } from '../utils/send-card-preview.js';
import { formatVersionLabel, sortByVersion } from '../formatters/card-label.js';
import { escapeHtml } from '../formatters/card-formatter.js';
import { stripCommand } from '../utils/strip-command.js';

interface CardCommandDeps {
  cardRepository: ICardRepository;
}

export function createCardCommand(deps: CardCommandDeps) {
  return async (ctx: Context) => {
    const text = (ctx.message && 'text' in ctx.message ? ctx.message.text : '') || '';
    const query = stripCommand(text, 'card');

    if (!query) {
      await ctx.reply(
        'Usage: /card &lt;name or ID&gt;\n\nExample: /card Flameblade\nExample: /card ogn-011',
        { parse_mode: 'HTML' },
      );
      return;
    }

    const safeQuery = escapeHtml(query);

    await ctx.sendChatAction('typing');

    // The id may be either a bare riftbound id (`ogn-011`) or a
    // composite (riftboundId/collectorNumber, e.g. `ogn-011/298`).
    // Bare IDs resolve through getCardByRiftboundId; composite IDs
    // resolve through getCardById so the selected print is preserved.
    const idMatch = /^([a-z]{3,4}-\d{3}[a-z]?)(?:\/([a-z0-9._-]+))?$/i.exec(query);
    if (idMatch) {
      const riftboundId = idMatch[1];
      if (!riftboundId) return;
      const card = idMatch[2]
        ? await deps.cardRepository.getCardById(query)
        : await deps.cardRepository.getCardByRiftboundId(riftboundId);
      if (card) {
        const showVariants = await resolveHasVariants(deps.cardRepository, card);
        await sendCardPreview(ctx, card, { showVariants });
      } else {
        await ctx.reply(
          `No card found for ID "${safeQuery}".`,
          { parse_mode: 'HTML' },
        );
      }
      return;
    }

    const results = await deps.cardRepository.searchCards({
      query,
      limit: 10,
    });

    if (results.cards.length === 0) {
      await ctx.reply(
        `No card found for "${safeQuery}". Try a different name or ID.`,
        { parse_mode: 'HTML' },
      );
      return;
    }

    if (results.cards.length === 1 && results.cards[0]) {
      const showVariants = await resolveHasVariants(deps.cardRepository, results.cards[0]);
      await sendCardPreview(ctx, results.cards[0], { showVariants });
      return;
    }

    // Short-circuit to a direct render only when exactly one card
    // matches the exact name. If multiple cards share the exact
    // name (different prints of the same card — base, alt art,
    // overnumbered), fall through to the multi-version UI so the
    // user sees all prints. Without this, a search for, say,
    // "Showstopper" with a base + alt art pairing would hide the
    // alt art under the rendered base print.
    const exactMatches = results.cards.filter(
      (c) => c.name.toLowerCase() === query.toLowerCase(),
    );
    if (exactMatches.length === 1 && exactMatches[0]) {
      const showVariants = await resolveHasVariants(deps.cardRepository, exactMatches[0]);
      await sendCardPreview(ctx, exactMatches[0], { showVariants });
      return;
    }

    const buttons = sortByVersion(results.cards).map((c) => [
      Markup.button.callback(
        // formatVersionLabel carries the print-level disambiguator
        // (e.g. `OGN-011 · Alt Art`); the callback payload uses
        // c.id (the composite key) so the action handler can
        // resolve any of the matches. See CONTEXT.md → Multi-version
        // label and the design discussion in ADR-0006.
        `${c.name} [${formatVersionLabel(c)}]`,
        `card:${c.id}`,
      ),
    ]);

    await ctx.reply(
      `Results for "<b>${safeQuery}</b>" (${results.total} found):`,
      {
        parse_mode: 'HTML',
        ...Markup.inlineKeyboard(buttons),
      },
    );
  };
}
