import { EventWatch } from '../entities/event-watch.js';
import type { EventId, RoundId } from '../entities/event-id.js';

export interface EventWatchDraft {
  readonly telegramId: number;
  readonly eventId: EventId;
  readonly eventName: string;
  readonly eventUsername: string;
  /** Stable registration identity; absent on legacy name-only watches. */
  readonly registrationId?: number | string;
  readonly createdAt: string;
}

export interface EventWatchSnapshot {
  readonly round: number | null;
  readonly roundId?: RoundId | null;
  readonly table: number | null;
  readonly opponent: string | null;
  readonly result: 'win' | 'loss' | 'draw' | 'bye' | null;
}

export type EventWatchObservation =
  | {
      readonly kind: 'success';
      readonly checkedAt: string;
      readonly snapshot?: EventWatchSnapshot;
      readonly clearSnapshot?: boolean;
      readonly changed: boolean;
    }
  | {
      readonly kind: 'transient-failure';
      readonly checkedAt: string;
    }
  | {
      readonly kind: 'not-found';
      readonly checkedAt: string;
    };

export interface IEventWatchRepository {
  list(): Promise<EventWatch[]>;
  listByUser(telegramId: number): Promise<EventWatch[]>;
  get(telegramId: number): Promise<EventWatch | null>;
  getByEvent(telegramId: number, eventId: EventId): Promise<EventWatch | null>;
  getByRevision(telegramId: number, revision: string): Promise<EventWatch | null>;
  create(watch: EventWatchDraft): Promise<EventWatch | null>;
  replace(watch: EventWatchDraft, expectedRevision: string): Promise<EventWatch | null>;
  updateDisplayUsername(telegramId: number, revision: string, displayUsername: string): Promise<boolean>;
  delete(telegramId: number): Promise<void>;
  deleteIfCurrent(telegramId: number, revision: string): Promise<boolean>;
  recordObservation(
    telegramId: number,
    revision: string,
    observation: EventWatchObservation,
  ): Promise<boolean>;
}
