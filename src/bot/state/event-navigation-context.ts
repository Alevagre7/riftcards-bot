import type { EventListing } from '../../core/entities/event-listing.js';
import type { EventId } from '../../core/entities/event-id.js';
import { BoundedTtlMap } from '../../utils/bounded-ttl-map.js';

const EVENT_LIST_TTL_MS = 5 * 60 * 1000;
const DIRECT_ORIGIN_TTL_MS = 30 * 60 * 1000;
const DEFAULT_MAX_USERS = 1000;

export interface EventListNavigationContext {
  readonly events: readonly EventListing[];
  readonly daysAhead: number;
}

export interface IEventNavigationContext {
  rememberEventList(
    telegramUserId: number | undefined,
    events: readonly EventListing[],
    daysAhead: number,
  ): void;
  getEventList(telegramUserId: number | undefined): EventListNavigationContext | null;
  openEventDirectly(telegramUserId: number | undefined, eventId: EventId): void;
  openEventFromList(telegramUserId: number | undefined, eventId: EventId): void;
  shouldShowBackToList(telegramUserId: number | undefined, eventId: EventId): boolean;
}

class EventNavigationContext implements IEventNavigationContext {
  private readonly listContexts: BoundedTtlMap<number, EventListNavigationContext>;
  private readonly directOrigins: BoundedTtlMap<number, BoundedTtlMap<EventId, true>>;
  private readonly clock: () => number;

  public constructor(clock: () => number = Date.now, maxUsers: number = DEFAULT_MAX_USERS) {
    this.clock = clock;
    this.listContexts = new BoundedTtlMap<number, EventListNavigationContext>({
      maxSize: maxUsers,
      defaultTtlMs: EVENT_LIST_TTL_MS,
      clock,
    });
    this.directOrigins = new BoundedTtlMap<number, BoundedTtlMap<EventId, true>>({
      maxSize: maxUsers,
      defaultTtlMs: DIRECT_ORIGIN_TTL_MS,
      clock,
    });
  }

  public rememberEventList(
    telegramUserId: number | undefined,
    events: readonly EventListing[],
    daysAhead: number,
  ): void {
    if (telegramUserId === undefined) return;
    this.listContexts.set(telegramUserId, { events, daysAhead });
  }

  public getEventList(telegramUserId: number | undefined): EventListNavigationContext | null {
    if (telegramUserId === undefined) return null;
    return this.listContexts.get(telegramUserId) ?? null;
  }

  public openEventDirectly(telegramUserId: number | undefined, eventId: EventId): void {
    if (telegramUserId === undefined) return;

    this.listContexts.delete(telegramUserId);

    let userOrigins = this.directOrigins.get(telegramUserId);
    if (!userOrigins) {
      userOrigins = new BoundedTtlMap<EventId, true>({
        maxSize: 50,
        defaultTtlMs: DIRECT_ORIGIN_TTL_MS,
        clock: this.clock,
      });
    }
    userOrigins.set(eventId, true);
    // Refresh outer TTL so active direct-origin lookups stay alive.
    this.directOrigins.set(telegramUserId, userOrigins);
  }

  public openEventFromList(telegramUserId: number | undefined, eventId: EventId): void {
    if (telegramUserId === undefined) return;

    const userOrigins = this.directOrigins.get(telegramUserId);
    if (!userOrigins) return;

    userOrigins.delete(eventId);
    if (userOrigins.size === 0) {
      this.directOrigins.delete(telegramUserId);
    }
  }

  public shouldShowBackToList(telegramUserId: number | undefined, eventId: EventId): boolean {
    if (telegramUserId === undefined || this.getEventList(telegramUserId) === null) {
      return false;
    }

    const userOrigins = this.directOrigins.get(telegramUserId);
    if (!userOrigins) return true;

    const isDirect = userOrigins.get(eventId);
    if (isDirect === undefined) {
      if (userOrigins.size === 0) {
        this.directOrigins.delete(telegramUserId);
      }
      return true;
    }

    return false;
  }
}

export function createEventNavigationContext(
  clock: () => number = Date.now,
  maxUsers: number = DEFAULT_MAX_USERS,
): IEventNavigationContext {
  return new EventNavigationContext(clock, maxUsers);
}
