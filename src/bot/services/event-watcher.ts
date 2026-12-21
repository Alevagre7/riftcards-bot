// EventWatcher — background service that polls event providers for every active
// event watch and notifies users on pairing changes.
//
// Watches are grouped by eventId, so one fresh detail request serves every
// user watching the same event. Provider failures trigger per-event exponential
// backoff (eliminating 30s 502 log floods) and rate-limited admin alerts.

import { IEventWatchRepository } from '../../core/ports/event-watch-repository.js';
import { IEventRepository, EventLocation } from '../../core/ports/event-repository.js';
import { EventDetail, EventPairing } from '../../core/entities/event-detail.js';
import type { EventId, RoundId } from '../../core/entities/event-id.js';
import { logger } from '../../utils/logger.js';
import {
  detectPairingChange,
  findPairingForWatch,
  formatWatchResult,
  getOpponentForWatch,
  pairingToResult,
  ChangeReason,
} from './event-watcher-diff.js';

const MAX_MISSING_POLLS = 3;
const MAX_BACKOFF_MS = 15 * 60 * 1000;
const ADMIN_ALERT_FAILURE_THRESHOLD = 5;
const ADMIN_ALERT_COOLDOWN_MS = 60 * 60 * 1000;

export interface WatchNotification {
  readonly body: string;
  readonly eventId: EventId;
  readonly revision: string;
  readonly canStop: boolean;
}

export interface EventWatcherDeps {
  watchRepository: IEventWatchRepository;
  eventRepository: IEventRepository;
  defaultLocation: EventLocation;
  notify: (telegramId: number, notification: WatchNotification) => Promise<void>;
  notifyAdmin?: (message: string) => Promise<void>;
  intervalMs: number;
  logger?: (message: string, meta?: Record<string, unknown>) => void;
  now?: () => Date;
  adminAlertThreshold?: number;
  adminAlertCooldownMs?: number;
  maxBackoffMs?: number;
}

export interface EventBackoffSummary {
  readonly eventId: EventId;
  readonly consecutiveFailures: number;
  readonly nextRetryAt: string;
  readonly inBackoff: boolean;
}

export interface EventWatcherHealthSummary {
  readonly activeBackoffCount: number;
  readonly failingEvents: readonly EventBackoffSummary[];
}

export interface EventWatcher {
  start(): void;
  stop(): void;
  tick(): Promise<void>;
  getHealthSummary(): EventWatcherHealthSummary;
}

interface EventBackoffState {
  failures: number;
  nextRetryAt: number;
  lastAlertAt: number | null;
}

function buildNotifyBody(
  eventName: string,
  username: string,
  reasons: readonly ChangeReason[],
  pairing: EventPairing,
  round: number | null,
  registrationId?: number | string,
): string {
  const opponent = getOpponentForWatch(pairing, username, registrationId);
  const lines = [`📡 ${eventName} — ${username}`];
  const hasRoundChange = reasons.some(
    (reason) => reason === 'first-pairing' || reason === 'new-round' || reason === 'round-changed',
  );
  const hasPairingChange = reasons.some(
    (reason) => reason === 'opponent-changed' || reason === 'table-changed',
  );
  const hasResultChange = reasons.some(
    (reason) => reason === 'result-submitted' || reason === 'result-changed',
  );

  if (hasRoundChange) {
    const prefix = reasons.includes('first-pairing') ? '📡 Pairing found' : '🆕 Round';
    lines.push(
      prefix === '📡 Pairing found'
        ? `${prefix} — Round ${round} — Table ${pairing.tableNumber}: You vs ${opponent}`
        : `${prefix} ${round} — Table ${pairing.tableNumber}: You vs ${opponent}`,
    );
  } else if (hasPairingChange) {
    lines.push(
      `🔄 Round ${round} pairing changed — Table ${pairing.tableNumber}: You vs ${opponent}`,
    );
  }
  if (hasResultChange) {
    const resultLabel = formatWatchResult(pairingToResult(pairing, username, registrationId)) ?? 'not reported';
    lines.push(
      `📝 Round ${round} result: ${resultLabel} vs ${opponent}`,
    );
  }

  return lines.join('\n');
}

function buildEndedBody(
  eventName: string,
  username: string,
  reason: 'complete' | 'cancelled' | 'dropped' | 'unavailable',
): string {
  const suffix = {
    complete: 'the event is complete',
    cancelled: 'the event was cancelled',
    dropped: 'the player is no longer active in the event',
    unavailable: 'the event could not be found',
  }[reason];
  return `🛑 Watching ${username} at ${eventName} ended — ${suffix}.`;
}

function isBlocked(error: unknown): boolean {
  const err = error as Record<string, unknown>;
  const response = err.response as Record<string, unknown> | undefined;
  return response?.error_code === 403;
}

function findRegistrationForWatch(
  registrations: EventDetail['registrations'],
  watch: Awaited<ReturnType<IEventWatchRepository['list']>>[number],
): EventDetail['registrations'][number] | null {
  const matches = watch.registrationId !== undefined
    ? registrations.filter((entry) =>
        typeof entry.id === typeof watch.registrationId && String(entry.id) === String(watch.registrationId),
      )
    : registrations.filter((entry) => entry.name === watch.eventUsername);
  return matches.length === 1 ? matches[0] ?? null : null;
}

export function createEventWatcher(deps: EventWatcherDeps): EventWatcher {
  const logError = deps.logger ?? logger.error;
  const logDebug = deps.logger ?? logger.debug;
  const logWarn = deps.logger ?? logger.warn;
  const now = deps.now ?? (() => new Date());
  const alertThreshold = deps.adminAlertThreshold ?? ADMIN_ALERT_FAILURE_THRESHOLD;
  const alertCooldownMs = deps.adminAlertCooldownMs ?? ADMIN_ALERT_COOLDOWN_MS;
  const maxBackoffMs = deps.maxBackoffMs ?? MAX_BACKOFF_MS;

  let timer: ReturnType<typeof setInterval> | null = null;
  let inFlight: Promise<void> | null = null;
  const backoffByEvent = new Map<EventId, EventBackoffState>();

  async function notifyAndDelete(
    watch: Awaited<ReturnType<typeof deps.watchRepository.list>>[number],
    body: string,
  ): Promise<void> {
    const current = await deps.watchRepository.getByRevision(watch.telegramId, watch.revision);
    if (!current || current.revision !== watch.revision) return;

    try {
      await deps.notify(watch.telegramId, {
        body,
        eventId: watch.eventId,
        revision: watch.revision,
        canStop: false,
      });
    } catch (error: unknown) {
      if (isBlocked(error)) {
        await deps.watchRepository.deleteIfCurrent(watch.telegramId, watch.revision);
        return;
      }
      throw error;
    }
    await deps.watchRepository.deleteIfCurrent(watch.telegramId, watch.revision);
  }

  async function runTick(): Promise<void> {
    const watches = await deps.watchRepository.list();
    if (watches.length === 0) {
      backoffByEvent.clear();
      return;
    }

    logDebug(`[event-watcher] tick — ${watches.length} watch(es)`);

    const byEvent = new Map<EventId, typeof watches>();
    for (const watch of watches) {
      const existing = byEvent.get(watch.eventId);
      if (existing) existing.push(watch);
      else byEvent.set(watch.eventId, [watch]);
    }

    // Prune backoff state for events that no longer have active watches.
    for (const eventId of backoffByEvent.keys()) {
      if (!byEvent.has(eventId)) backoffByEvent.delete(eventId);
    }

    const tickTime = now().getTime();
    const results = await Promise.allSettled(
      [...byEvent.entries()].map(async ([eventId, eventWatches]) => {
        const backoff = backoffByEvent.get(eventId);
        if (backoff && tickTime < backoff.nextRetryAt) {
          logDebug(`[event-watcher] skipping event ${eventId} (backoff until ${new Date(backoff.nextRetryAt).toISOString()})`);
          return;
        }

        logDebug(`[event-watcher] fetching event ${eventId} (${eventWatches.length} watches)`);

        let data: EventDetail | null;
        try {
          data = await deps.eventRepository.getEventDetail(
            eventId,
            deps.defaultLocation,
            { fresh: true },
          );
        } catch (error: unknown) {
          const checkedDate = now();
          const checkedAt = checkedDate.toISOString();
          const prev = backoffByEvent.get(eventId);
          const failures = (prev?.failures ?? 0) + 1;
          const delayMs = Math.min(deps.intervalMs * Math.pow(2, Math.min(failures - 1, 10)), maxBackoffMs);
          const nextState: EventBackoffState = {
            failures,
            nextRetryAt: checkedDate.getTime() + delayMs,
            lastAlertAt: prev?.lastAlertAt ?? null,
          };
          backoffByEvent.set(eventId, nextState);

          logWarn(`[event-watcher] provider error for event ${eventId} (failure #${failures}, next retry in ${Math.round(delayMs / 1000)}s); retaining watch`, {
            error: String(error),
          });

          let maxConsecutive = failures;
          for (const watch of eventWatches) {
            await deps.watchRepository.recordObservation(watch.telegramId, watch.revision, {
              kind: 'transient-failure',
              checkedAt,
            });
            maxConsecutive = Math.max(maxConsecutive, watch.consecutiveFailures + 1);
          }

          if (
            deps.notifyAdmin &&
            maxConsecutive >= alertThreshold &&
            (nextState.lastAlertAt === null || checkedDate.getTime() - nextState.lastAlertAt >= alertCooldownMs)
          ) {
            nextState.lastAlertAt = checkedDate.getTime();
            const eventName = eventWatches[0]?.eventName ?? String(eventId);
            await deps.notifyAdmin(
              `⚠️ Event watcher: ${eventName} (${eventId}) failed ${maxConsecutive} consecutive checks. Last error: ${String(error)}. Retrying with backoff.`,
            ).catch((alertError) => {
              logError('[event-watcher] failed to send admin alert', { error: String(alertError) });
            });
          }
          return;
        }

        // Clear backoff on successful fetch (including 404).
        backoffByEvent.delete(eventId);

        if (data === null) {
          const checkedAt = now().toISOString();
          for (const watch of eventWatches) {
            await deps.watchRepository.recordObservation(watch.telegramId, watch.revision, {
              kind: 'not-found',
              checkedAt,
            });
            if (watch.consecutiveMissing + 1 >= MAX_MISSING_POLLS) {
              try {
                await notifyAndDelete(
                  watch,
                  buildEndedBody(watch.eventName, watch.eventUsername, 'unavailable'),
                );
              } catch (error: unknown) {
                logError(`[event-watcher] error ending unavailable watch ${watch.telegramId}`, {
                  error: String(error),
                });
              }
            }
          }
          return;
        }

        for (const watch of eventWatches) {
          try {
            if (data.event.eventStatus === 'CANCELLED') {
              await notifyAndDelete(
                watch,
                buildEndedBody(watch.eventName, watch.eventUsername, 'cancelled'),
              );
              continue;
            }

            await processWatch(watch, data);

            if (data.event.eventStatus === 'COMPLETE') {
              await notifyAndDelete(
                watch,
                buildEndedBody(watch.eventName, watch.eventUsername, 'complete'),
              );
              continue;
            }

            const registration = findRegistrationForWatch(data.registrations, watch);
            if (registration?.status === 'Dropped') {
              await notifyAndDelete(
                watch,
                buildEndedBody(watch.eventName, watch.eventUsername, 'dropped'),
              );
              continue;
            }
          } catch (error: unknown) {
            logError(`[event-watcher] error processing watch ${watch.telegramId}`, {
              error: String(error),
            });
          }
        }
      }),
    );

    for (const result of results) {
      if (result.status === 'rejected') {
        logError('[event-watcher] event processing rejected', { error: String(result.reason) });
      }
    }

    logDebug('[event-watcher] tick done');
  }

  async function processWatch(
    watch: Awaited<ReturnType<typeof deps.watchRepository.list>>[number],
    data: EventDetail,
  ): Promise<void> {
    const checkedAt = now().toISOString();
    const currentRoundNumber = data.currentRound?.roundNumber ?? null;
    const currentRoundId: RoundId | null = data.currentRound?.id ?? null;

    const matchingRegistration = findRegistrationForWatch(data.registrations, watch);
    const trimmedRegName = matchingRegistration?.name.trim() ?? '';
    let displayUsername = trimmedRegName || watch.eventUsername;

    // Detect mid-tournament display username / Riot ID changes on watches
    // with a stable registrationId. Persist the new name atomically before
    // sending the alert so duplicate/concurrent ticks never spam.
    if (
      watch.registrationId !== undefined &&
      matchingRegistration &&
      trimmedRegName !== '' &&
      trimmedRegName !== watch.eventUsername
    ) {
      const updated = await deps.watchRepository.updateDisplayUsername(
        watch.telegramId,
        watch.revision,
        trimmedRegName,
      );
      if (updated) {
        const previousName = watch.eventUsername;
        displayUsername = trimmedRegName;
        try {
          await deps.notify(watch.telegramId, {
            body: `🔄 ${watch.eventName} — Player name updated: ${previousName} → ${trimmedRegName}`,
            eventId: watch.eventId,
            revision: watch.revision,
            canStop: true,
          });
        } catch (notifyError: unknown) {
          if (isBlocked(notifyError)) {
            await deps.watchRepository.deleteIfCurrent(watch.telegramId, watch.revision);
            return;
          }
          logError('[event-watcher] failed to send rename alert', { error: String(notifyError) });
        }
      }
    }

    // Preserve hasObservedPairing while clearing only the current pairing
    // during the gap between rounds.
    if ((watch.lastSeenRound !== null || watch.lastSeenRoundId != null) && currentRoundId === null) {
      await deps.watchRepository.recordObservation(watch.telegramId, watch.revision, {
        kind: 'success',
        checkedAt,
        clearSnapshot: true,
        changed: true,
      });
      return;
    }

    const pairing = findPairingForWatch(data.pairings, watch);

    if (!pairing) {
      await deps.watchRepository.recordObservation(watch.telegramId, watch.revision, {
        kind: 'success',
        checkedAt,
        changed: false,
      });
      return;
    }

    const diff = detectPairingChange(
      watch,
      pairing,
      currentRoundNumber,
      displayUsername,
      currentRoundId,
      watch.registrationId,
    );

    if (diff.changed) {
      const current = await deps.watchRepository.getByRevision(watch.telegramId, watch.revision);
      if (!current || current.revision !== watch.revision) return;
      try {
        await deps.notify(watch.telegramId, {
          body: buildNotifyBody(
            watch.eventName,
            displayUsername,
            diff.reasons,
            pairing,
            currentRoundNumber,
            watch.registrationId,
          ),
          eventId: watch.eventId,
          revision: watch.revision,
          canStop: true,
        });
      } catch (notifyError: unknown) {
        if (isBlocked(notifyError)) {
          await deps.watchRepository.deleteIfCurrent(watch.telegramId, watch.revision);
          return;
        }
        throw notifyError;
      }

      // Use displayUsername (not stale watch.eventUsername) so renamed
      // legacy name-only watches still derive the right opponent.
      const opponent = getOpponentForWatch(pairing, displayUsername, watch.registrationId);
      await deps.watchRepository.recordObservation(watch.telegramId, watch.revision, {
        kind: 'success',
        checkedAt,
        changed: true,
        snapshot: {
          round: currentRoundNumber,
          roundId: currentRoundId,
          table: pairing.tableNumber,
          opponent,
          result: pairingToResult(pairing, displayUsername, watch.registrationId),
        },
      });
      return;
    }

    await deps.watchRepository.recordObservation(watch.telegramId, watch.revision, {
      kind: 'success',
      checkedAt,
      changed: false,
    });
  }

  function tick(): Promise<void> {
    if (inFlight !== null) return inFlight;
    inFlight = runTick().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  return {
    start(): void {
      if (timer !== null) return;
      tick().catch((error) => logError('[event-watcher] startup tick failed', { error: String(error) }));
      timer = setInterval(() => {
        tick().catch((error) => logError('[event-watcher] tick threw unexpectedly', { error: String(error) }));
      }, deps.intervalMs);
    },

    stop(): void {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    },

    tick,

    getHealthSummary(): EventWatcherHealthSummary {
      const currentMs = now().getTime();
      const failingEvents: EventBackoffSummary[] = [];
      let activeBackoffCount = 0;
      for (const [eventId, state] of backoffByEvent.entries()) {
        const inBackoff = currentMs < state.nextRetryAt;
        if (inBackoff) activeBackoffCount += 1;
        failingEvents.push({
          eventId,
          consecutiveFailures: state.failures,
          nextRetryAt: new Date(state.nextRetryAt).toISOString(),
          inBackoff,
        });
      }
      failingEvents.sort((a, b) => b.consecutiveFailures - a.consecutiveFailures);
      return { activeBackoffCount, failingEvents };
    },
  };
}
