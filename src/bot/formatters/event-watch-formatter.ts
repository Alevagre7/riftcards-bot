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

export function formatNoEventWatch(daysAhead: number): EventWatchMessage {
  return {
    body: 'You are not watching anyone.',
    buttons: [[{ text: '📅 Browse events', callback_data: `event:range:${daysAhead}` }]],
  };
}
