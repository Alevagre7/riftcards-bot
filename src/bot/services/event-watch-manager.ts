import { EventDetail } from '../../core/entities/event-detail.js';
import { EventWatch } from '../../core/entities/event-watch.js';
import type { EventId } from '../../core/entities/event-id.js';
import {
  EventWatchDraft,
  IEventWatchRepository,
} from '../../core/ports/event-watch-repository.js';
import { EventLocation, IEventRepository } from '../../core/ports/event-repository.js';
import { findPairingForWatch, pairingToResult } from './event-watcher-diff.js';

export const MAX_WATCHES_PER_USER = 5;

export interface WatchTarget {
  readonly eventId: EventId;
  readonly eventName: string;
  readonly eventUsername: string;
  readonly registrationId?: number | string;
  readonly supportsTracking?: boolean;
}

export type WatchStatusKind = 'waiting' | 'paired' | 'degraded' | 'missing';

export interface WatchLiveState {
  readonly round: number | null;
  readonly table: number | null;
  readonly opponent: string | null;
  readonly result: 'win' | 'loss' | 'draw' | 'bye' | null;
}

export interface WatchStatus {
  readonly watch: EventWatch;
  readonly kind: WatchStatusKind;
  readonly live: WatchLiveState | null;
  readonly refreshed: boolean;
  readonly refreshError: boolean;
}

export type WatchSubscriptionResult =
  | { readonly kind: 'subscribed'; readonly watch: EventWatch; readonly replaced: boolean }
  | { readonly kind: 'already-watching'; readonly watch: EventWatch }
  | { readonly kind: 'needs-confirmation'; readonly current: EventWatch }
  | { readonly kind: 'limit-reached'; readonly limit: number; readonly current: readonly EventWatch[] }
  | { readonly kind: 'unsupported'; readonly reason: string }
  | { readonly kind: 'stale' };

export type WatchStopResult =
  | { readonly kind: 'stopped'; readonly remaining: number }
  | { readonly kind: 'multiple-active'; readonly watches: readonly EventWatch[] }
  | { readonly kind: 'no-active-watch' }
  | { readonly kind: 'stale' };

export interface EventWatchManagerDeps {
  readonly watchRepository: IEventWatchRepository;
  readonly eventRepository: IEventRepository;
  readonly defaultLocation: EventLocation;
  readonly maxWatchesPerUser?: number;
  readonly onWatchChanged?: () => void;
}

export interface IEventWatchManager {
  readonly maxWatchesPerUser?: number;
  getStatus(userId: number, revision?: string): Promise<WatchStatus | null>;
  listStatuses(userId: number): Promise<WatchStatus[]>;
  refreshStatus(userId: number, revision?: string): Promise<WatchStatus | null>;
  refreshAllStatuses(userId: number): Promise<WatchStatus[]>;
  requestSubscription(userId: number, target: WatchTarget): Promise<WatchSubscriptionResult>;
  replaceSubscription(
    userId: number,
    target: WatchTarget,
    expectedRevision: string,
  ): Promise<WatchSubscriptionResult>;
  stop(userId: number, expectedRevision?: string): Promise<WatchStopResult>;
  stopAll(userId: number): Promise<number>;
  list(): Promise<EventWatch[]>;
}

function statusKind(watch: EventWatch): WatchStatusKind {
  if (watch.consecutiveFailures >= 3) return 'degraded';
  if (watch.consecutiveMissing > 0) return 'missing';
  if (watch.lastSeenRound === null) return 'waiting';
  return 'paired';
}

function refreshedStatusKind(watch: EventWatch, live: WatchLiveState): WatchStatusKind {
  const storedKind = statusKind(watch);
  if (storedKind === 'degraded' || storedKind === 'missing') return storedKind;
  return live.opponent !== null ? 'paired' : 'waiting';
}

function storedLiveState(watch: EventWatch): WatchLiveState {
  return {
    round: watch.lastSeenRound,
    table: watch.lastSeenTable,
    opponent: watch.lastSeenOpponent,
    result: watch.lastSeenResult,
  };
}

function liveStateFromDetail(
  data: EventDetail,
  username: string,
  registrationId?: number | string,
): WatchLiveState {
  const pairing = findPairingForWatch(data.pairings, {
    eventUsername: username,
    ...(registrationId === undefined ? {} : { registrationId }),
  });
  const round = data.currentRound?.roundNumber ?? null;
  if (!pairing) {
    return { round, table: null, opponent: null, result: null };
  }
  const watchedPlayerIsFirst = registrationId !== undefined
    ? pairing.player1Id === String(registrationId)
    : pairing.player1 === username;
  const opponent = watchedPlayerIsFirst ? pairing.player2 : pairing.player1;
  return {
    round,
    table: pairing.tableNumber,
    opponent: opponent || 'Bye',
    result: pairingToResult(pairing, username, registrationId),
  };
}

function baseStatus(watch: EventWatch): WatchStatus {
  return {
    watch,
    kind: statusKind(watch),
    live: null,
    refreshed: false,
    refreshError: false,
  };
}

function draftFor(userId: number, target: WatchTarget): EventWatchDraft {
  return {
    telegramId: userId,
    eventId: target.eventId,
    eventName: target.eventName,
    eventUsername: target.eventUsername,
    ...(target.registrationId === undefined ? {} : { registrationId: target.registrationId }),
    createdAt: new Date().toISOString(),
  };
}

function samePlayer(watch: EventWatch, target: WatchTarget): boolean {
  if (watch.registrationId !== undefined && target.registrationId !== undefined) {
    return String(watch.registrationId) === String(target.registrationId);
  }
  return watch.eventUsername === target.eventUsername;
}

export function createEventWatchManager(deps: EventWatchManagerDeps): IEventWatchManager {
  const maxWatches = deps.maxWatchesPerUser ?? MAX_WATCHES_PER_USER;

  const wakeWatcher = (): void => {
    deps.onWatchChanged?.();
  };

  async function refreshSingle(watch: EventWatch): Promise<WatchStatus> {
    const status = baseStatus(watch);
    try {
      const detail = await deps.eventRepository.getEventDetail(
        watch.eventId,
        deps.defaultLocation,
        { fresh: true },
      );
      if (!detail) {
        return { ...status, kind: 'missing', refreshed: true, refreshError: true };
      }
      const live = liveStateFromDetail(detail, watch.eventUsername, watch.registrationId);
      return {
        ...status,
        kind: refreshedStatusKind(watch, live),
        live,
        refreshed: true,
      };
    } catch {
      return { ...status, refreshed: true, refreshError: true };
    }
  }

  return {
    maxWatchesPerUser: maxWatches,

    async getStatus(userId, revision): Promise<WatchStatus | null> {
      const watch = revision !== undefined
        ? await deps.watchRepository.getByRevision(userId, revision)
        : await deps.watchRepository.get(userId);
      return watch ? baseStatus(watch) : null;
    },

    async listStatuses(userId): Promise<WatchStatus[]> {
      const watches = await deps.watchRepository.listByUser(userId);
      return watches.map(baseStatus);
    },

    async refreshStatus(userId, revision): Promise<WatchStatus | null> {
      const watch = revision !== undefined
        ? await deps.watchRepository.getByRevision(userId, revision)
        : await deps.watchRepository.get(userId);
      if (!watch) return null;
      return refreshSingle(watch);
    },

    async refreshAllStatuses(userId): Promise<WatchStatus[]> {
      const watches = await deps.watchRepository.listByUser(userId);
      return Promise.all(watches.map(refreshSingle));
    },

    async requestSubscription(userId, target): Promise<WatchSubscriptionResult> {
      if (target.supportsTracking === false) {
        return {
          kind: 'unsupported',
          reason: 'Player watches support 1v1 events only.',
        };
      }

      const existing = await deps.watchRepository.listByUser(userId);
      const sameEvent = existing.find((w) => w.eventId === target.eventId);
      if (sameEvent) {
        if (samePlayer(sameEvent, target)) {
          return { kind: 'already-watching', watch: sameEvent };
        }
        return { kind: 'needs-confirmation', current: sameEvent };
      }

      if (existing.length >= maxWatches) {
        return { kind: 'limit-reached', limit: maxWatches, current: existing };
      }

      const created = await deps.watchRepository.create(draftFor(userId, target));
      if (!created) {
        const raced = await deps.watchRepository.getByEvent(userId, target.eventId);
        if (!raced) return { kind: 'stale' };
        if (samePlayer(raced, target)) {
          return { kind: 'already-watching', watch: raced };
        }
        return { kind: 'needs-confirmation', current: raced };
      }
      wakeWatcher();
      return { kind: 'subscribed', watch: created, replaced: false };
    },

    async replaceSubscription(userId, target, expectedRevision): Promise<WatchSubscriptionResult> {
      const replaced = await deps.watchRepository.replace(
        draftFor(userId, target),
        expectedRevision,
      );
      if (!replaced) return { kind: 'stale' };
      wakeWatcher();
      return { kind: 'subscribed', watch: replaced, replaced: true };
    },

    async stop(userId, expectedRevision): Promise<WatchStopResult> {
      if (expectedRevision !== undefined) {
        const current = await deps.watchRepository.getByRevision(userId, expectedRevision);
        if (!current) return { kind: 'stale' };
        const deleted = await deps.watchRepository.deleteIfCurrent(userId, expectedRevision);
        if (!deleted) return { kind: 'stale' };
        const remaining = await deps.watchRepository.listByUser(userId);
        return { kind: 'stopped', remaining: remaining.length };
      }

      const watches = await deps.watchRepository.listByUser(userId);
      if (watches.length === 0) return { kind: 'no-active-watch' };
      if (watches.length > 1) {
        return { kind: 'multiple-active', watches };
      }
      const deleted = await deps.watchRepository.deleteIfCurrent(userId, watches[0]!.revision);
      return deleted ? { kind: 'stopped', remaining: 0 } : { kind: 'stale' };
    },

    async stopAll(userId): Promise<number> {
      const watches = await deps.watchRepository.listByUser(userId);
      if (watches.length === 0) return 0;
      await deps.watchRepository.delete(userId);
      return watches.length;
    },

    list(): Promise<EventWatch[]> {
      return deps.watchRepository.list();
    },
  };
}

export function statusLiveState(status: WatchStatus): WatchLiveState {
  return status.live ?? storedLiveState(status.watch);
}
