// Admin command — live health dashboard + active watches with Stop buttons.

import { Context } from 'telegraf';
import type { ICardRepository } from '../../core/ports/card-repository.js';
import type { EventWatcherHealthSummary } from '../services/event-watcher.js';
import { IEventWatchManager } from '../services/event-watch-manager.js';
import { formatAdminWatchList } from '../formatters/admin-watch-formatter.js';
import { formatRelative } from '../utils/format-relative.js';

export interface AdminCommandDeps {
  readonly watchManager: IEventWatchManager;
  readonly adminTelegramIds: number[];
  readonly cardRepository?: ICardRepository;
  readonly cardSource?: 'riftapi' | 'riftcodex';
  readonly getWatcherHealth?: () => EventWatcherHealthSummary;
  readonly now?: () => Date;
}

async function formatHealthSection(
  deps: AdminCommandDeps,
  activeWatchCount: number,
  now: Date,
): Promise<string | null> {
  if (!deps.cardRepository && !deps.getWatcherHealth && !deps.cardSource) {
    return null;
  }

  const lines: string[] = ['Health'];

  if (deps.cardSource === 'riftcodex') {
    lines.push('\u2022 Card source: riftcodex (no /health endpoint)');
  } else if (deps.cardRepository?.getHealth) {
    try {
      const health = await deps.cardRepository.getHealth();
      if (!health) {
        lines.push(`\u2022 Card source: ${deps.cardSource ?? 'card-api'} — unavailable`);
      } else {
        lines.push(
          `\u2022 Card source: ${deps.cardSource ?? 'riftapi'} — ${health.status} (degraded: ${health.degraded ? 'yes' : 'no'})`,
        );
        if (health.snapshot) {
          const count = health.snapshot.cardCount ?? '?';
          const age = formatRelative(health.snapshot.publishedAt, now, 'unknown');
          lines.push(`\u2022 Snapshot: ${count} cards (published ${age})`);
        } else {
          lines.push('\u2022 Snapshot: none published');
        }
        if (health.lastAttempt?.status === 'failed' && health.lastAttempt.error) {
          lines.push(`\u2022 Last sync error: ${health.lastAttempt.error}`);
        }
      }
    } catch {
      lines.push(`\u2022 Card source: ${deps.cardSource ?? 'riftapi'} — unreachable`);
    }
  } else if (deps.cardSource) {
    lines.push(`\u2022 Card source: ${deps.cardSource}`);
  }

  lines.push(`\u2022 Active watches: ${activeWatchCount}`);

  if (deps.getWatcherHealth) {
    const summary = deps.getWatcherHealth();
    lines.push(
      `\u2022 Watcher: ${summary.failingEvents.length} failing event(s) (${summary.activeBackoffCount} in backoff)`,
    );
    for (const ev of summary.failingEvents.slice(0, 5)) {
      const state = ev.inBackoff ? 'backoff' : 'ready to retry';
      lines.push(`  - event ${ev.eventId}: ${ev.consecutiveFailures} failures (${state})`);
    }
  }

  return lines.join('\n');
}

export function createAdminCommand(deps: AdminCommandDeps) {
  const nowFn = deps.now ?? (() => new Date());
  return async (ctx: Context) => {
    const userId = ctx.from?.id;
    if (userId == null || !deps.adminTelegramIds.includes(userId)) {
      await ctx.reply('This command is restricted.');
      return;
    }

    const now = nowFn();
    const watches = await deps.watchManager.list();
    const healthSection = await formatHealthSection(deps, watches.length, now);
    const { body, buttons } = formatAdminWatchList(watches, now);
    const fullBody = healthSection ? `${healthSection}\n\n${body}` : body;

    if (buttons.length === 0) {
      await ctx.reply(fullBody);
      return;
    }

    await ctx.reply(fullBody, {
      reply_markup: { inline_keyboard: buttons },
    });
  };
}
