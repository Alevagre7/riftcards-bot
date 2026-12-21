import { Context } from 'telegraf';
import type { InlineKeyboardButton } from '@telegraf/types/markup.js';
import type { EventId, RoundId } from '../../../core/entities/event-id.js';
import type { EventRoundSummary } from '../../../core/entities/event.js';
import type { EventPairing, EventStanding } from '../../../core/entities/event-detail.js';
import { resolveEventLocation } from '../../commands/events.js';
import { formatEventLeaderboard } from '../../formatters/event-leaderboard-formatter.js';
import { formatEventRounds } from '../../formatters/event-rounds-formatter.js';
import { encodeEventId, encodeRoundId } from '../../utils/event-callback-codec.js';
import type { EventActionDeps } from './types.js';

function composeRoundViewKeyboard(
  allRounds: readonly EventRoundSummary[],
  displayedRoundId: RoundId | null,
  eventId: EventId,
  kind: 'leaderboard' | 'rounds',
): InlineKeyboardButton[][] {
  const keyboard: InlineKeyboardButton[][] = [];
  if (displayedRoundId != null) {
    const nav = buildRoundNavRow(allRounds, displayedRoundId, eventId, kind);
    if (nav.length > 0) keyboard.push(nav);
  }
  keyboard.push([{ text: '\u2190 Back to event', callback_data: `event:${encodeEventId(eventId)}` }]);
  return keyboard;
}

function orderRounds(
  phases: readonly { orderInPhases: number; rounds: readonly EventRoundSummary[] }[],
): EventRoundSummary[] {
  return [...phases]
    .sort((a, b) => a.orderInPhases - b.orderInPhases)
    .flatMap((phase) => [...phase.rounds].sort((a, b) => a.roundNumber - b.roundNumber));
}

function buildRoundNavRow(
  allRounds: readonly EventRoundSummary[],
  currentRoundId: RoundId,
  eventId: EventId,
  kind: 'leaderboard' | 'rounds',
): InlineKeyboardButton[] {
  const idx = allRounds.findIndex((r) => r.id === currentRoundId);
  if (idx === -1) return [];
  const row: InlineKeyboardButton[] = [];
  if (idx > 0) {
    const prev = allRounds[idx - 1]!;
    row.push({
      text: `\u2190 Round ${prev.roundNumber}`,
      callback_data: `event:${encodeEventId(eventId)}:${kind}:round:${encodeRoundId(prev.id)}`,
    });
  }
  if (idx < allRounds.length - 1) {
    const next = allRounds[idx + 1]!;
    row.push({
      text: `Round ${next.roundNumber} \u2192`,
      callback_data: `event:${encodeEventId(eventId)}:${kind}:round:${encodeRoundId(next.id)}`,
    });
  }
  return row;
}

export async function handleLeaderboard(
  ctx: Context,
  deps: EventActionDeps,
  eventId: EventId,
  roundId?: number | string,
): Promise<void> {
  const location = await resolveEventLocation(ctx.from?.id, deps);
  const data = await deps.eventRepository.getEventDetail(eventId, location);
  if (!data) {
    await ctx.reply('Event data not available.');
    return;
  }
  const allRounds = orderRounds(data.event.tournamentPhases);
  let displayedRoundId: RoundId | null = null;
  let displayedRoundNumber: number | null = null;
  let standings: readonly EventStanding[] = [];
  if (roundId != null) {
    const matches = allRounds.filter((r) => encodeRoundId(r.id) === String(roundId));
    const round = matches.length === 1 ? matches[0] : undefined;
    if (!round) {
      await ctx.reply('Round not found.');
      return;
    }
    displayedRoundId = round.id;
    displayedRoundNumber = round.roundNumber;
    standings = await deps.eventRepository.getEventStandings(round.id);
  } else {
    const sorted = [...allRounds].reverse();
    const startIdx = data.currentRound != null
      ? Math.max(0, sorted.findIndex((r) => r.id === data.currentRound!.id))
      : 0;
    let found = false;
    for (let i = startIdx; i < sorted.length; i++) {
      const round = sorted[i]!;
      const rows = round.id === (data.standingsRoundId ?? data.currentRound?.id)
        ? data.standings
        : await deps.eventRepository.getEventStandings(round.id);
      if (rows.length > 0) {
        displayedRoundId = round.id;
        displayedRoundNumber = round.roundNumber;
        standings = rows;
        found = true;
        break;
      }
    }
    if (!found) {
      displayedRoundId = data.currentRound?.id ?? null;
      displayedRoundNumber = data.currentRound?.roundNumber ?? null;
      standings = data.standings;
    }
  }
  const body = formatEventLeaderboard({
    name: data.event.name,
    currentRound: displayedRoundNumber,
    standings,
  });
  const keyboard = composeRoundViewKeyboard(
    allRounds,
    displayedRoundId,
    eventId,
    'leaderboard',
  );
  await ctx.editMessageText(body, {
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: keyboard },
  });
}

export async function handleRounds(
  ctx: Context,
  deps: EventActionDeps,
  eventId: EventId,
  roundId?: number | string,
): Promise<void> {
  const location = await resolveEventLocation(ctx.from?.id, deps);
  const data = await deps.eventRepository.getEventDetail(eventId, location);
  if (!data) {
    await ctx.reply('Event data not available.');
    return;
  }
  const allRounds = orderRounds(data.event.tournamentPhases);
  let displayedRound: EventRoundSummary | null;
  let displayedRoundId: RoundId | null;
  let pairings: readonly EventPairing[];
  if (roundId != null) {
    const matches = allRounds.filter((r) => encodeRoundId(r.id) === String(roundId));
    const round = matches.length === 1 ? matches[0] : undefined;
    if (!round) {
      await ctx.reply('Round not found.');
      return;
    }
    displayedRound = round;
    displayedRoundId = round.id;
    pairings = await deps.eventRepository.getEventMatches(round.id);
  } else {
    displayedRound = data.currentRound;
    displayedRoundId = data.currentRound?.id ?? null;
    pairings = data.pairings;
  }
  const body = formatEventRounds({
    name: data.event.name,
    currentRound: displayedRound,
    pairings,
  });
  const keyboard = composeRoundViewKeyboard(
    allRounds,
    displayedRoundId,
    eventId,
    'rounds',
  );
  await ctx.editMessageText(body, {
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: keyboard },
  });
}
