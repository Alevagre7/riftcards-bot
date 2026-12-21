import { Context } from 'telegraf';
import type { InlineKeyboardButton } from '@telegraf/types/markup.js';
import type { EventId } from '../../../core/entities/event-id.js';
import type { EventRegistration } from '../../../core/entities/event-registration.js';
import type { EventWatch } from '../../../core/entities/event-watch.js';
import {
  MAX_WATCHES_PER_USER,
  type WatchSubscriptionResult,
} from '../../services/event-watch-manager.js';
import { resolveEventLocation } from '../../commands/events.js';
import { escapeHtml } from '../../formatters/card-formatter.js';
import {
  formatEventWatchList,
  formatEventWatchStatus,
  formatNoEventWatch,
} from '../../formatters/event-watch-formatter.js';
import {
  encodeEventId,
  watchReplacementCallback,
  watchSelectionCallback,
} from '../../utils/event-callback-codec.js';
import type { EventActionDeps } from './types.js';

const NAMES_PER_PAGE = 8;

export async function handleWatchStart(
  ctx: Context,
  deps: EventActionDeps,
  eventId: EventId,
): Promise<void> {
  if (ctx.chat?.type !== 'private') {
    await ctx.reply('Watch management is available in a private chat with me.');
    return;
  }
  const location = await resolveEventLocation(ctx.from?.id, deps);
  const data = await deps.eventRepository.getEventDetail(eventId, location);
  if (!data) {
    await ctx.reply('Event data not available.');
    return;
  }

  if (data.event.supportsTracking === false) {
    await ctx.reply('Player tracking is currently available for 1v1 events only.');
    return;
  }
  await sendRosterPage(
    ctx,
    data.event.id,
    data.registrations.filter((entry) => entry.status === 'Active'),
    0,
  );
}

export async function handleWatchPage(
  ctx: Context,
  deps: EventActionDeps,
  eventId: EventId,
  page: number,
): Promise<void> {
  if (ctx.chat?.type !== 'private') {
    await ctx.reply('Watch management is available in a private chat with me.');
    return;
  }
  const location = await resolveEventLocation(ctx.from?.id, deps);
  const data = await deps.eventRepository.getEventDetail(eventId, location);
  if (!data) {
    await ctx.reply('Roster changed, please try again.');
    return;
  }
  if (data.event.supportsTracking === false) {
    await ctx.reply('Player tracking is currently available for 1v1 events only.');
    return;
  }
  await sendRosterPage(
    ctx,
    data.event.id,
    data.registrations.filter((entry) => entry.status === 'Active'),
    page,
  );
}

async function sendRosterPage(
  ctx: Context,
  eventId: EventId,
  roster: readonly EventRegistration[],
  page: number,
): Promise<void> {
  const buttons: InlineKeyboardButton[][] = [];
  if (roster.length === 0) {
    buttons.push([{ text: '\u2190 Back to event', callback_data: `event:${encodeEventId(eventId)}` }]);
    await ctx.editMessageText('No active players available to watch yet.', {
      reply_markup: { inline_keyboard: buttons },
    });
    return;
  }

  const totalPages = Math.ceil(roster.length / NAMES_PER_PAGE);
  if (page < 0 || page >= totalPages) {
    await ctx.reply('Roster changed, please try again.');
    return;
  }

  const start = page * NAMES_PER_PAGE;
  const pageEntries = roster.slice(start, start + NAMES_PER_PAGE);
  const lines: string[] = [`Select a player to watch (page ${page + 1}/${totalPages}):`];

  for (const entry of pageEntries) {
    buttons.push([
      {
        text: `${entry.name} (${entry.status})`,
        callback_data: watchSelectionCallback(eventId, entry.id),
      },
    ]);
  }

  if (page + 1 < totalPages) {
    buttons.push([
      {
        text: 'Next \u203A',
        callback_data: `event:${encodeEventId(eventId)}:watch:page:${page + 1}`,
      },
    ]);
  }

  buttons.push([{ text: '\u2190 Back to event', callback_data: `event:${encodeEventId(eventId)}` }]);

  await ctx.editMessageText(lines.join('\n'), {
    reply_markup: { inline_keyboard: buttons },
  });
}

export async function handleWatchSelect(
  ctx: Context,
  deps: EventActionDeps,
  eventId: EventId,
  registrationId: number | string,
): Promise<void> {
  if (ctx.chat?.type !== 'private') {
    await ctx.reply('Watch management is available in a private chat with me.');
    return;
  }
  const userId = ctx.from?.id;
  if (userId == null) {
    await ctx.reply('Could not identify your account.');
    return;
  }

  const location = await resolveEventLocation(userId, deps);
  const data = await deps.eventRepository.getEventDetail(eventId, location);
  if (!data) {
    await ctx.reply('Roster changed, please try again.');
    return;
  }

  const rosterEntry = data.registrations.find((entry) => entry.id === registrationId);
  if (data.event.supportsTracking === false) {
    await ctx.reply('Player watches support 1v1 events only.');
    return;
  }
  if (!rosterEntry || rosterEntry.status !== 'Active') {
    await ctx.reply('Roster changed, please try again.');
    return;
  }

  const result = await deps.watchManager.requestSubscription(userId, {
    eventId,
    supportsTracking: true,
    eventName: data.event.name,
    eventUsername: rosterEntry.name,
    ...(typeof eventId === 'string' ? { registrationId: rosterEntry.id } : {}),
  });
  await renderWatchSelectionResult(ctx, result, data.event.name, rosterEntry.name, eventId, registrationId);
}

export async function handleWatchReplace(
  ctx: Context,
  deps: EventActionDeps,
  eventId: EventId,
  registrationId: number | string,
  expectedRevision: string,
): Promise<void> {
  if (ctx.chat?.type !== 'private') {
    await ctx.reply('Watch management is available in a private chat with me.');
    return;
  }
  const userId = ctx.from?.id;
  if (userId == null) {
    await ctx.reply('Could not identify your account.');
    return;
  }
  const location = await resolveEventLocation(userId, deps);
  const data = await deps.eventRepository.getEventDetail(eventId, location);
  const rosterEntry = data?.registrations.find((entry) => entry.id === registrationId);
  if (data?.event.supportsTracking === false) {
    await ctx.reply('Player watches support 1v1 events only.');
    return;
  }
  if (!data || !rosterEntry || rosterEntry.status !== 'Active') {
    await ctx.reply('Roster changed, please try again.');
    return;
  }
  const result = await deps.watchManager.replaceSubscription(
    userId,
    {
      eventId,
      supportsTracking: true,
      eventName: data.event.name,
      eventUsername: rosterEntry.name,
      ...(typeof eventId === 'string' ? { registrationId: rosterEntry.id } : {}),
    },
    expectedRevision,
  );
  if (result.kind === 'stale') {
    await editWatchMessage(ctx, 'That replacement is no longer current.', [[{ text: 'View watch', callback_data: 'watch:show' }]]);
    return;
  }
  if (result.kind !== 'subscribed') return;
  await renderWatchConfirmation(ctx, result.watch, true);
}

async function renderWatchSelectionResult(
  ctx: Context,
  result: WatchSubscriptionResult,
  eventName: string,
  username: string,
  eventId: EventId,
  registrationId: number | string,
): Promise<void> {
  if (result.kind === 'unsupported') {
    await ctx.reply(result.reason);
    return;
  }
  if (result.kind === 'already-watching') {
    await editWatchMessage(
      ctx,
      `\uD83D\uDC41 Already watching <b>${escapeHtml(username)}</b> at <b>${escapeHtml(eventName)}</b>.`,
      [
        [{ text: 'View watch', callback_data: 'watch:show' }],
        [{ text: '\uD83D\uDED1 Stop watching', callback_data: `watch:stop:${result.watch.revision}` }],
      ],
    );
    return;
  }
  if (result.kind === 'needs-confirmation') {
    await editWatchMessage(
      ctx,
      `You are currently watching <b>${escapeHtml(result.current.eventUsername)}</b> at <b>${escapeHtml(result.current.eventName)}</b>. Replace it with <b>${escapeHtml(username)}</b> at <b>${escapeHtml(eventName)}</b>?`,
      [
        [{ text: 'Replace watch', callback_data: watchReplacementCallback(eventId, registrationId, result.current.revision) }],
        [{ text: 'Keep current', callback_data: 'watch:show' }],
      ],
    );
    return;
  }
  if (result.kind === 'limit-reached') {
    await editWatchMessage(
      ctx,
      `You already have ${result.limit} active watches (maximum). Stop one in /watching before adding another.`,
      [[{ text: 'View watches', callback_data: 'watch:show' }]],
    );
    return;
  }
  if (result.kind === 'subscribed') {
    await renderWatchConfirmation(ctx, result.watch, false);
  }
}

async function renderWatchConfirmation(
  ctx: Context,
  watch: EventWatch,
  replaced: boolean,
): Promise<void> {
  const action = replaced ? 'Watch replaced' : 'Watching';
  await editWatchMessage(
    ctx,
    `\uD83D\uDCE1 ${action} <b>${escapeHtml(watch.eventUsername)}</b> at <b>${escapeHtml(watch.eventName)}</b>. I'll DM you about every pairing and result update.`,
    [
      [{ text: 'View watch', callback_data: 'watch:show' }],
      [{ text: '\uD83D\uDED1 Stop watching', callback_data: `watch:stop:${watch.revision}` }],
    ],
  );
}

export async function handleWatchStatus(
  ctx: Context,
  deps: EventActionDeps,
  refresh: boolean,
  revision?: string,
): Promise<void> {
  if (ctx.chat?.type !== 'private') {
    await ctx.reply('Watch management is available in a private chat with me.');
    return;
  }
  const userId = ctx.from?.id;
  if (userId == null) {
    await ctx.reply('Could not identify your account.');
    return;
  }
  const maxWatches = deps.watchManager.maxWatchesPerUser ?? MAX_WATCHES_PER_USER;

  if (revision !== undefined) {
    const status = refresh
      ? await deps.watchManager.refreshStatus(userId, revision)
      : await deps.watchManager.getStatus(userId, revision);
    if (!status) {
      await editWatchMessage(ctx, 'That watch is no longer active.', [
        [{ text: 'View watches', callback_data: 'watch:show' }],
      ]);
      return;
    }
    const message = formatEventWatchStatus(status, { daysAhead: deps.daysAhead });
    await editWatchMessage(ctx, message.body, message.buttons, true);
    return;
  }

  const statuses = refresh
    ? await deps.watchManager.refreshAllStatuses(userId)
    : await deps.watchManager.listStatuses(userId);
  if (statuses.length === 0) {
    const empty = formatNoEventWatch(deps.daysAhead);
    await editWatchMessage(ctx, empty.body, empty.buttons);
    return;
  }
  const message = statuses.length === 1 && statuses[0]
    ? formatEventWatchStatus(statuses[0], { daysAhead: deps.daysAhead })
    : formatEventWatchList(statuses, { daysAhead: deps.daysAhead, maxWatches });
  await editWatchMessage(ctx, message.body, message.buttons, true);
}

export async function handleWatchStop(
  ctx: Context,
  deps: EventActionDeps,
  revision: string,
): Promise<void> {
  if (ctx.chat?.type !== 'private') {
    await ctx.reply('Watch management is available in a private chat with me.');
    return;
  }
  const userId = ctx.from?.id;
  if (userId == null) {
    await ctx.reply('Could not identify your account.');
    return;
  }
  const result = await deps.watchManager.stop(userId, revision);
  switch (result.kind) {
    case 'stopped':
      if (result.remaining > 0) {
        await editWatchMessage(
          ctx,
          `\uD83D\uDED1 Watch stopped (${result.remaining} remaining).`,
          [[{ text: 'View watches', callback_data: 'watch:show' }]],
        );
      } else {
        await editWatchMessage(ctx, '\uD83D\uDED1 Watch stopped.', []);
      }
      return;
    case 'multiple-active':
      await editWatchMessage(ctx, 'Multiple active watches found. Use /watching to pick one to stop.', [
        [{ text: 'View watches', callback_data: 'watch:show' }],
      ]);
      return;
    case 'no-active-watch':
      await editWatchMessage(ctx, 'You are not watching anyone.', []);
      return;
    case 'stale':
      await editWatchMessage(ctx, 'That watch is no longer active.', []);
      return;
  }
}

async function editWatchMessage(
  ctx: Context,
  body: string,
  buttons: InlineKeyboardButton[][],
  html = true,
): Promise<void> {
  const options = {
    ...(html ? { parse_mode: 'HTML' as const } : {}),
    reply_markup: { inline_keyboard: buttons },
  };
  if (ctx.callbackQuery?.message) await ctx.editMessageText(body, options);
  else await ctx.reply(body, options);
}
