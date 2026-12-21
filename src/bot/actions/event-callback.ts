// Thin dispatcher for event, watch, store-selection, and admin callback queries.
// Feature implementations live under ./event/.

import { Context } from 'telegraf';
import {
  renderEventDetail,
  renderEventList,
  renderEventsPage,
} from '../commands/events.js';
import {
  decodeEventId,
  decodeStoreSelectionCallback,
  decodeWatchCallback,
} from '../utils/event-callback-codec.js';
import type { EventActionDeps } from './event/types.js';
import { handleLeaderboard, handleRounds } from './event/round-views.js';
import {
  handleWatchPage,
  handleWatchReplace,
  handleWatchSelect,
  handleWatchStart,
  handleWatchStatus,
  handleWatchStop,
} from './event/watch-actions.js';
import { handleAdminStop } from './event/admin-actions.js';
import { handleSetMytableStore } from './event/store-actions.js';

export type { EventActionDeps };

const HANDLED_PREFIXES = ['event:', 'admin:', 'watch:', 'wps:', 'wpr:', 'mst:'];

export function createEventActionHandler(deps: EventActionDeps) {
  return async (ctx: Context) => {
    const data =
      ctx.callbackQuery && 'data' in ctx.callbackQuery ? ctx.callbackQuery.data : undefined;
    if (!data || !HANDLED_PREFIXES.some((prefix) => data.startsWith(prefix))) return;

    await ctx.answerCbQuery();

    if (data.startsWith('mst:')) {
      const eventId = decodeStoreSelectionCallback(data);
      if (!eventId) {
        await ctx.reply('That button is invalid. Open the event again.');
        return;
      }
      await handleSetMytableStore(ctx, deps, eventId);
      return;
    }

    if (data.startsWith('wps:') || data.startsWith('wpr:')) {
      const decoded = decodeWatchCallback(data);
      if (!decoded) {
        await ctx.reply('That button is invalid. Open the event again.');
        return;
      }
      if (decoded.revision !== undefined) {
        await handleWatchReplace(ctx, deps, decoded.eventId, decoded.registrationId, decoded.revision);
      } else {
        await handleWatchSelect(ctx, deps, decoded.eventId, decoded.registrationId);
      }
      return;
    }

    if (data === 'event:noop') return;

    const adminStopMatch = /^admin:stop:(\d+):(.+)$/.exec(data);
    if (adminStopMatch) {
      await handleAdminStop(ctx, deps, parseInt(adminStopMatch[1]!, 10), adminStopMatch[2]!);
      return;
    }

    if (data === 'watch:show') {
      await handleWatchStatus(ctx, deps, false);
      return;
    }
    if (data === 'watch:refresh') {
      await handleWatchStatus(ctx, deps, true);
      return;
    }
    const watchRefreshMatch = /^watch:refresh:(.+)$/.exec(data);
    if (watchRefreshMatch) {
      await handleWatchStatus(ctx, deps, true, watchRefreshMatch[1]!);
      return;
    }
    const watchStopMatch = /^watch:stop:(.+)$/.exec(data);
    if (watchStopMatch) {
      await handleWatchStop(ctx, deps, watchStopMatch[1]!);
      return;
    }
    const watchReplaceMatch = /^watch:replace:([0-9]+|r[0-9a-z]+):([^:]+):(.+)$/.exec(data);
    if (watchReplaceMatch) {
      const eventId = decodeEventId(watchReplaceMatch[1]!);
      const rawRegId = watchReplaceMatch[2]!;
      const registrationId = typeof eventId === 'number' && /^\d+$/.test(rawRegId)
        ? parseInt(rawRegId, 10)
        : rawRegId;
      await handleWatchReplace(ctx, deps, eventId, registrationId, watchReplaceMatch[3]!);
      return;
    }

    const pageMatch = /^event:page:(\d+)$/.exec(data);
    if (pageMatch) {
      await renderEventsPage(ctx, deps, parseInt(pageMatch[1]!, 10));
      return;
    }

    const rangeMatch = /^event:range:(\d+)$/.exec(data);
    if (rangeMatch) {
      const days = parseInt(rangeMatch[1]!, 10);
      if (days > 0) await renderEventList(ctx, deps, days);
      return;
    }

    if (data === 'event:list') {
      const stored = deps.eventNavigationContext.getEventList(ctx.from?.id);
      const days = stored?.daysAhead ?? deps.daysAhead;
      await renderEventList(ctx, deps, days);
      return;
    }

    const listEventMatch = /^event:list:([0-9]+|r[0-9a-z]+)$/.exec(data);
    if (listEventMatch) {
      const eventId = decodeEventId(listEventMatch[1]!);
      deps.eventNavigationContext.openEventFromList(ctx.from?.id, eventId);
      await renderEventDetail(ctx, deps, eventId);
      return;
    }

    const leaderboardMatch = /^event:([0-9]+|r[0-9a-z]+):leaderboard$/.exec(data);
    if (leaderboardMatch) {
      await handleLeaderboard(ctx, deps, decodeEventId(leaderboardMatch[1]!));
      return;
    }

    const leaderboardRoundMatch = /^event:([0-9]+|r[0-9a-z]+):leaderboard:round:(\d+|q[A-Za-z0-9_-]{16})$/.exec(data);
    if (leaderboardRoundMatch) {
      await handleLeaderboard(
        ctx,
        deps,
        decodeEventId(leaderboardRoundMatch[1]!),
        leaderboardRoundMatch[2]!.startsWith('q') ? leaderboardRoundMatch[2]! : parseInt(leaderboardRoundMatch[2]!, 10),
      );
      return;
    }

    const roundsMatch = /^event:([0-9]+|r[0-9a-z]+):rounds$/.exec(data);
    if (roundsMatch) {
      await handleRounds(ctx, deps, decodeEventId(roundsMatch[1]!));
      return;
    }

    const roundsRoundMatch = /^event:([0-9]+|r[0-9a-z]+):rounds:round:(\d+|q[A-Za-z0-9_-]{16})$/.exec(data);
    if (roundsRoundMatch) {
      await handleRounds(
        ctx,
        deps,
        decodeEventId(roundsRoundMatch[1]!),
        roundsRoundMatch[2]!.startsWith('q') ? roundsRoundMatch[2]! : parseInt(roundsRoundMatch[2]!, 10),
      );
      return;
    }

    const watchStartMatch = /^event:([0-9]+|r[0-9a-z]+):watch:start$/.exec(data);
    if (watchStartMatch) {
      await handleWatchStart(ctx, deps, decodeEventId(watchStartMatch[1]!));
      return;
    }

    const watchPageMatch = /^event:([0-9]+|r[0-9a-z]+):watch:page:(-?\d+)$/.exec(data);
    if (watchPageMatch) {
      await handleWatchPage(ctx, deps, decodeEventId(watchPageMatch[1]!), parseInt(watchPageMatch[2]!, 10));
      return;
    }

    const watchSelectMatch = /^event:([0-9]+|r[0-9a-z]+):watch:select:(\d+)$/.exec(data);
    if (watchSelectMatch) {
      await handleWatchSelect(ctx, deps, decodeEventId(watchSelectMatch[1]!), parseInt(watchSelectMatch[2]!, 10));
      return;
    }

    const match = /^event:([0-9]+|r[0-9a-z]+)$/.exec(data);
    if (match) {
      await renderEventDetail(ctx, deps, decodeEventId(match[1]!));
    }
  };
}
