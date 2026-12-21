import type { InlineKeyboardButton } from '@telegraf/types/markup.js';
import { escapeHtml } from './card-formatter.js';
import { formatWatchResult } from '../services/event-watcher-diff.js';
import {
  statusLiveState,
  WatchStatus,
} from '../services/event-watch-manager.js';
import { formatRelative } from '../utils/format-relative.js';

export interface EventWatchMessage {
  readonly body: string;
  readonly buttons: InlineKeyboardButton[][];
}

export function formatEventWatchStatus(
  status: WatchStatus,
  options: { now?: Date; daysAhead?: number } = {},
): EventWatchMessage {
  const now = options.now ?? new Date();
  const daysAhead = options.daysAhead ?? 7;
  const { watch } = status;
  const live = statusLiveState(status);
  const lines = [
    `👁 <b>Watching ${escapeHtml(watch.eventUsername)}</b>`,
    `🏆 ${escapeHtml(watch.eventName)}`,
  ];

  switch (status.kind) {
    case 'degraded':
      lines.push(`⚠️ Temporarily unavailable (${watch.consecutiveFailures} failed checks).`);
      break;
    case 'missing':
      lines.push(`⏳ Event data unavailable; retry ${watch.consecutiveMissing}/3.`);
      break;
    case 'waiting':
      lines.push('⏳ Waiting for their next pairing.');
      break;
    case 'paired': {
      const round = live.round == null ? 'unknown' : String(live.round);
      const table = live.table == null ? 'unknown' : String(live.table);
      const opponent = live.opponent ?? 'not assigned';
      lines.push(`🎲 Round ${round} · Table ${table} · vs ${escapeHtml(opponent)}`);
      const result = formatWatchResult(live.result);
      if (result) lines.push(`📝 Result: ${result}`);
      break;
    }
  }

  lines.push(`Last change: ${formatRelative(watch.updatedAt, now, 'never')}`);
  lines.push(`Last checked: ${formatRelative(watch.lastCheckedAt, now, 'never')}`);
  if (status.refreshError) lines.push('⚠️ Refresh could not reach the event right now.');

  return {
    body: lines.join('\n'),
    buttons: [
      [{ text: '🔄 Refresh', callback_data: 'watch:refresh' }],
      [{ text: '🔄 Change watch', callback_data: `event:range:${daysAhead}` }],
      [{ text: '🛑 Stop watching', callback_data: `watch:stop:${watch.revision}` }],
    ],
  };
}

export function formatEventWatchList(
  statuses: readonly WatchStatus[],
  options: { now?: Date; daysAhead?: number; maxWatches?: number } = {},
): EventWatchMessage {
  const daysAhead = options.daysAhead ?? 7;
  const maxWatches = options.maxWatches ?? 5;
  if (statuses.length === 0) return formatNoEventWatch(daysAhead);
  if (statuses.length === 1 && statuses[0]) {
    return formatEventWatchStatus(statuses[0], options);
  }

  const now = options.now ?? new Date();
  const lines: string[] = [
    `👁 <b>Active watches (${statuses.length}/${maxWatches})</b>`,
  ];
  const buttons: InlineKeyboardButton[][] = [];

  for (const status of statuses) {
    const { watch } = status;
    const live = statusLiveState(status);
    let summary: string;
    switch (status.kind) {
      case 'degraded':
        summary = `⚠️ Unavailable (${watch.consecutiveFailures} failed)`;
        break;
      case 'missing':
        summary = `⏳ Missing (${watch.consecutiveMissing}/3)`;
        break;
      case 'waiting':
        summary = '⏳ Waiting for pairing';
        break;
      case 'paired': {
        const round = live.round == null ? '?' : String(live.round);
        const table = live.table == null ? '?' : String(live.table);
        const opponent = live.opponent ?? 'not assigned';
        const result = formatWatchResult(live.result);
        summary = `🎲 R${round} · T${table} vs ${escapeHtml(opponent)}${result ? ` (${result})` : ''}`;
        break;
      }
    }
    lines.push(
      '',
      `• <b>${escapeHtml(watch.eventUsername)}</b> — ${escapeHtml(watch.eventName)}`,
      `  ${summary} · checked ${formatRelative(watch.lastCheckedAt, now, 'never')}`,
    );
    if (status.refreshError) lines.push('  ⚠️ Refresh failed.');

    const label = watch.eventUsername.length > 18
      ? `${watch.eventUsername.slice(0, 17)}…`
      : watch.eventUsername;
    buttons.push([
      { text: `🔄 ${label}`, callback_data: `watch:refresh:${watch.revision}` },
      { text: `🛑 Stop`, callback_data: `watch:stop:${watch.revision}` },
    ]);
  }

  if (statuses.length < maxWatches) {
    buttons.push([{ text: '📅 Add watch (browse events)', callback_data: `event:range:${daysAhead}` }]);
  }
  buttons.push([{ text: '🔄 Refresh all', callback_data: 'watch:refresh' }]);

  return { body: lines.join('\n'), buttons };
}

export function formatNoEventWatch(daysAhead: number): EventWatchMessage {
  return {
    body: 'You are not watching anyone.',
    buttons: [[{ text: '📅 Browse events', callback_data: `event:range:${daysAhead}` }]],
  };
}
