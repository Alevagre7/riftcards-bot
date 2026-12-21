import type { InlineKeyboardButton } from '@telegraf/types/markup.js';
import type { EventWatch } from '../../core/entities/event-watch.js';
import { formatRelative } from '../utils/format-relative.js';

export interface AdminWatchListMessage {
  readonly body: string;
  readonly buttons: InlineKeyboardButton[][];
}

export function formatAdminWatchList(
  watches: readonly EventWatch[],
  now: Date = new Date(),
): AdminWatchListMessage {
  if (watches.length === 0) {
    return { body: 'No active watches.', buttons: [] };
  }

  const lines: string[] = [];
  const buttons: InlineKeyboardButton[][] = [];

  for (const w of watches) {
    const ago = formatRelative(w.updatedAt, now);
    lines.push(
      `\u2022 ${w.telegramId} watching ${w.eventUsername} @ ${w.eventName} (event ${w.eventId}) \u2014 last change: round ${w.lastSeenRound ?? '\u2014'}, table ${w.lastSeenTable ?? '\u2014'} (${ago}); checked ${formatRelative(w.lastCheckedAt, now)}`,
    );
    buttons.push([{ text: 'Stop', callback_data: `admin:stop:${w.telegramId}:${w.revision}` }]);
  }

  return { body: lines.join('\n'), buttons };
}
