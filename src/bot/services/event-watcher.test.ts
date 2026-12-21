import { describe, it, expect, vi } from 'vitest';
import { createEventWatcher, EventWatcherDeps } from './event-watcher.js';
import { IEventWatchRepository } from '../../core/ports/event-watch-repository.js';
import { IEventRepository } from '../../core/ports/event-repository.js';
import { EventDetail, EventPairing } from '../../core/entities/event-detail.js';
import { Event } from '../../core/entities/event.js';
import { EventRegistration } from '../../core/entities/event-registration.js';
import { ApiResponseError } from '../../core/errors/index.js';
import type { EventWatch } from '../../core/entities/event-watch.js';
import { createEventWatchManager } from './event-watch-manager.js';

function mockWatchRepository(): IEventWatchRepository {
  const repo: IEventWatchRepository = {
    list: vi.fn().mockResolvedValue([]),
    listByUser: vi.fn().mockResolvedValue([]),
    get: vi.fn().mockResolvedValue(null),
    getByEvent: vi.fn().mockResolvedValue(null),
    getByRevision: vi.fn().mockImplementation(async (telegramId: number, revision: string) => {
      const current = await repo.get(telegramId);
      return current && current.revision === revision ? current : null;
    }),
    create: vi.fn(),
    replace: vi.fn(),
    updateDisplayUsername: vi.fn().mockResolvedValue(true),
    delete: vi.fn(),
    deleteIfCurrent: vi.fn().mockResolvedValue(true),
    recordObservation: vi.fn().mockResolvedValue(true),
  };
  return repo;
}

function mockEventRepository(): IEventRepository {
  return {
    getEventById: vi.fn(),
    getEventRegistrations: vi.fn(),
    getEventMatches: vi.fn(),
    getEventStandings: vi.fn(),
    getEventDetail: vi.fn(),
  };
}

function makeDeps(overrides?: Partial<EventWatcherDeps>): EventWatcherDeps {
  return {
    watchRepository: mockWatchRepository(),
    eventRepository: mockEventRepository(),
    defaultLocation: { latitude: 0, longitude: 0, numMiles: 50 },
    notify: vi.fn().mockResolvedValue(undefined),
    intervalMs: 30000,
    logger: vi.fn(),
    ...overrides,
  };
}

function makeEvent(overrides?: Partial<Event>): Event {
  return {
    id: 735205,
    name: 'Test Event',
    displayStatus: 'inProgress',
    eventStatus: 'IN_PROGRESS',
    startDatetime: '2026-08-01T18:00:00+00:00',
    endDatetime: '2026-08-01T22:00:00+00:00',
    timezone: 'Europe/Madrid',
    capacity: 8,
    registeredCount: 4,
    startingPlayerCount: 4,
    store: {
      id: 1,
      name: 'Test Store',
      fullAddress: '',
      latitude: 0,
      longitude: 0,
      timezone: 'Europe/Madrid',
      country: 'ES',
    },
    gameplayFormatName: 'Constructed',
    headerImageUrl: null,
    queueStatus: 'ACCEPTING_SIGNUPS',
    eventType: 'LOCALS',
    eventFormat: 'OTHER',
    description: '',
    costInCents: 0,
    currency: 'EUR',
    isOnDemand: false,
    isTestEvent: false,
    tournamentPhases: [],
    ...overrides,
  };
}

function makePairing(overrides?: Partial<EventPairing>): EventPairing {
  return {
    tableNumber: 1,
    player1: 'Alice',
    player2: 'Bob',
    score1: null,
    score2: null,
    isBye: false,
    status: 'PENDING',
    outcome: 'pending',
    winner: null,
    drawType: null,
    gamesDrawn: 0,
    ...overrides,
  };
}

function makeRegistration(overrides?: Partial<EventRegistration>): EventRegistration {
  return {
    id: 1,
    name: 'Alice',
    status: 'Active',
    profileImageUrl: null,
    matchesWon: 0,
    matchesLost: 0,
    matchesDrawn: 0,
    isGuest: false,
    finalPlaceInStandings: null,
    ...overrides,
  };
}

function makeDetail(overrides?: Partial<EventDetail>): EventDetail {
  return {
    event: makeEvent(),
    currentRound: {
      id: 1172657,
      roundNumber: 2,
      status: 'IN_PROGRESS',
      pairingsStatus: 'GENERATED',
      standingsStatus: 'GENERATED',
    },
    registrations: [makeRegistration()],
    pairings: [],
    standings: [],
    fetchedAt: new Date().toISOString(),
    ...overrides,
  };
}

function makeWatch(overrides: Partial<EventWatch> = {}): EventWatch {
  const now = new Date().toISOString();
  return {
    telegramId: 1,
    revision: 'revision-1',
    eventId: 735205,
    eventName: 'Test Event',
    eventUsername: 'Alice',
    hasObservedPairing: false,
    lastSeenRound: null,
    lastSeenTable: null,
    lastSeenOpponent: null,
    lastSeenResult: null,
    createdAt: now,
    updatedAt: now,
    lastCheckedAt: null,
    consecutiveFailures: 0,
    consecutiveMissing: 0,
    ...overrides,
  };
}

describe('createEventWatcher', () => {
  it('returns without calling the event repository when no watches exist', async () => {
    const deps = makeDeps();
    await createEventWatcher(deps).tick();
    expect(deps.eventRepository.getEventDetail).not.toHaveBeenCalled();
  });

  it('notifies on the first pairing with event context and records the snapshot', async () => {
    const watchRepository = mockWatchRepository();
    const watch = makeWatch();
    watchRepository.list = vi.fn().mockResolvedValue([watch]);
    watchRepository.get = vi.fn().mockResolvedValue(watch);
    const eventRepository = mockEventRepository();
    eventRepository.getEventDetail = vi.fn().mockResolvedValue(
      makeDetail({
        currentRound: { id: 1, roundNumber: 1, status: 'IN_PROGRESS', pairingsStatus: 'GENERATED', standingsStatus: 'GENERATED' },
        pairings: [makePairing({ tableNumber: 5 })],
      }),
    );
    const notify = vi.fn().mockResolvedValue(undefined);

    await createEventWatcher(makeDeps({ watchRepository, eventRepository, notify })).tick();

    expect(notify).toHaveBeenCalledWith(1, expect.objectContaining({
      eventId: 735205,
      revision: 'revision-1',
      canStop: true,
      body: expect.stringContaining('Pairing found'),
    }));
    expect(notify.mock.calls[0]![1].body).toContain('Test Event');
    expect(watchRepository.recordObservation).toHaveBeenCalledWith(1, 'revision-1', expect.objectContaining({
      kind: 'success',
      changed: true,
      snapshot: { round: 1, roundId: 1, table: 5, opponent: 'Bob', result: null },
    }));
  });

  it('batches two watches on the same event into one detail call', async () => {
    const watchRepository = mockWatchRepository();
    watchRepository.list = vi.fn().mockResolvedValue([
      makeWatch({ telegramId: 1, eventUsername: 'Alice' }),
      makeWatch({ telegramId: 2, eventUsername: 'Charlie', revision: 'revision-2' }),
    ]);
    const eventRepository = mockEventRepository();
    eventRepository.getEventDetail = vi.fn().mockResolvedValue(
      makeDetail({
        pairings: [
          makePairing({ player1: 'Alice', player2: 'Bob' }),
          makePairing({ player1: 'Charlie', player2: 'Dave', tableNumber: 2 }),
        ],
      }),
    );

    await createEventWatcher(makeDeps({ watchRepository, eventRepository })).tick();
    expect(eventRepository.getEventDetail).toHaveBeenCalledTimes(1);
  });

  it('keeps a missing event through two polls and ends it on the third', async () => {
    const watchRepository = mockWatchRepository();
    let watch = makeWatch();
    watchRepository.list = vi.fn().mockImplementation(async () => [watch]);
    watchRepository.get = vi.fn().mockImplementation(async () => watch);
    watchRepository.recordObservation = vi.fn().mockImplementation(async (_id, _revision, observation) => {
      if (observation.kind === 'not-found') {
        watch = { ...watch, consecutiveMissing: watch.consecutiveMissing + 1 };
      }
      return true;
    });
    const eventRepository = mockEventRepository();
    eventRepository.getEventDetail = vi.fn().mockResolvedValue(null);
    const notify = vi.fn().mockResolvedValue(undefined);
    const watcher = createEventWatcher(makeDeps({ watchRepository, eventRepository, notify }));

    await watcher.tick();
    await watcher.tick();
    expect(notify).not.toHaveBeenCalled();
    await watcher.tick();

    expect(notify).toHaveBeenCalledWith(1, expect.objectContaining({ canStop: false }));
    expect(watchRepository.deleteIfCurrent).toHaveBeenCalledWith(1, 'revision-1');
  });

  it('keeps the watch and records health on a transient upstream failure', async () => {
    const watchRepository = mockWatchRepository();
    const watch = makeWatch();
    watchRepository.list = vi.fn().mockResolvedValue([watch]);
    watchRepository.get = vi.fn().mockResolvedValue(watch);
    const eventRepository = mockEventRepository();
    eventRepository.getEventDetail = vi.fn().mockRejectedValue(new ApiResponseError('Riftbound V2', 500));

    await createEventWatcher(makeDeps({ watchRepository, eventRepository })).tick();

    expect(watchRepository.recordObservation).toHaveBeenCalledWith(1, 'revision-1', expect.objectContaining({
      kind: 'transient-failure',
    }));
    expect(watchRepository.deleteIfCurrent).not.toHaveBeenCalled();
  });

  it('records provider contract errors as failures and keeps the watch degraded', async () => {
    const watchRepository = mockWatchRepository();
    let watch = makeWatch();
    watchRepository.list = vi.fn().mockImplementation(async () => [watch]);
    watchRepository.get = vi.fn().mockImplementation(async () => watch);
    watchRepository.recordObservation = vi.fn().mockImplementation(async (_id, _revision, observation) => {
      if (observation.kind === 'transient-failure') {
        watch = { ...watch, consecutiveFailures: watch.consecutiveFailures + 1 };
      }
      return true;
    });
    const eventRepository = mockEventRepository();
    eventRepository.getEventDetail = vi.fn().mockRejectedValue(new ApiResponseError('Riot events API', 422));
    const notify = vi.fn().mockResolvedValue(undefined);
    let currentTime = new Date('2026-10-17T12:00:00Z').getTime();
    const deps = makeDeps({
      watchRepository,
      eventRepository,
      notify,
      now: () => new Date(currentTime),
    });
    const watcher = createEventWatcher(deps);

    await watcher.tick();
    // Advance past 30s backoff (intervalMs = 30_000)
    currentTime += 31_000;
    await watcher.tick();
    // Advance past 60s backoff
    currentTime += 61_000;
    await watcher.tick();

    expect(watchRepository.recordObservation).toHaveBeenCalledTimes(3);
    expect(watchRepository.recordObservation).toHaveBeenCalledWith(1, 'revision-1', expect.objectContaining({ kind: 'transient-failure' }));
    expect(watchRepository.deleteIfCurrent).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    const manager = createEventWatchManager({
      watchRepository,
      eventRepository,
      defaultLocation: deps.defaultLocation,
    });
    expect((await manager.getStatus(1))?.kind).toBe('degraded');
  });

  it('applies exponential backoff on provider failures and sends rate-limited admin alerts', async () => {
    const watchRepository = mockWatchRepository();
    let watch = makeWatch();
    watchRepository.list = vi.fn().mockImplementation(async () => [watch]);
    watchRepository.get = vi.fn().mockImplementation(async () => watch);
    watchRepository.recordObservation = vi.fn().mockImplementation(async (_id, _revision, observation) => {
      if (observation.kind === 'transient-failure') {
        watch = { ...watch, consecutiveFailures: watch.consecutiveFailures + 1 };
      }
      return true;
    });
    const eventRepository = mockEventRepository();
    eventRepository.getEventDetail = vi.fn().mockRejectedValue(new ApiResponseError('PlayRiftbound', 502));
    const notify = vi.fn().mockResolvedValue(undefined);
    const notifyAdmin = vi.fn().mockResolvedValue(undefined);
    let currentTime = new Date('2026-10-17T12:00:00Z').getTime();

    const watcher = createEventWatcher(makeDeps({
      watchRepository,
      eventRepository,
      notify,
      notifyAdmin,
      intervalMs: 30_000,
      adminAlertThreshold: 2,
      adminAlertCooldownMs: 60 * 60 * 1000,
      now: () => new Date(currentTime),
    }));

    // Failure 1 -> backoff 30s
    await watcher.tick();
    expect(eventRepository.getEventDetail).toHaveBeenCalledTimes(1);
    expect(notifyAdmin).not.toHaveBeenCalled();

    // Within backoff window -> skipped (no 502 flood)
    currentTime += 10_000;
    await watcher.tick();
    expect(eventRepository.getEventDetail).toHaveBeenCalledTimes(1);

    // Failure 2 -> hits threshold -> admin alert sent
    currentTime += 25_000;
    await watcher.tick();
    expect(eventRepository.getEventDetail).toHaveBeenCalledTimes(2);
    expect(notifyAdmin).toHaveBeenCalledTimes(1);

    // Failure 3 within cooldown -> alert suppressed
    currentTime += 65_000;
    await watcher.tick();
    expect(eventRepository.getEventDetail).toHaveBeenCalledTimes(3);
    expect(notifyAdmin).toHaveBeenCalledTimes(1);

    // Advance past cooldown -> alert sent again
    currentTime += 61 * 60 * 1000;
    await watcher.tick();
    expect(notifyAdmin).toHaveBeenCalledTimes(2);
  });

  it('uses displayUsername (not stale watch.eventUsername) when deriving opponent snapshot', async () => {
    const watchRepository = mockWatchRepository();
    const watch = makeWatch({
      eventUsername: 'OldName',
      registrationId: 'player-1',
    });
    watchRepository.list = vi.fn().mockResolvedValue([watch]);
    watchRepository.get = vi.fn().mockResolvedValue(watch);
    const eventRepository = mockEventRepository();
    eventRepository.getEventDetail = vi.fn().mockResolvedValue(
      makeDetail({
        registrations: [makeRegistration({ id: 'player-1', name: 'NewName' })],
        pairings: [makePairing({
          player1: 'NewName',
          player1Id: 'player-1',
          player2: 'Bob',
          player2Id: 'player-2',
          tableNumber: 4,
        })],
      }),
    );
    const notify = vi.fn().mockResolvedValue(undefined);

    await createEventWatcher(makeDeps({ watchRepository, eventRepository, notify })).tick();

    expect(notify.mock.calls[0]![1].body).toContain('NewName');
    expect(watchRepository.recordObservation).toHaveBeenCalledWith(1, 'revision-1', expect.objectContaining({
      snapshot: expect.objectContaining({ opponent: 'Bob' }),
    }));
  });

  it('ends completed events and does not expose a stop action on the terminal notice', async () => {
    const watchRepository = mockWatchRepository();
    const watch = makeWatch();
    watchRepository.list = vi.fn().mockResolvedValue([watch]);
    watchRepository.get = vi.fn().mockResolvedValue(watch);
    const eventRepository = mockEventRepository();
    eventRepository.getEventDetail = vi.fn().mockResolvedValue(
      makeDetail({ event: makeEvent({ displayStatus: 'complete', eventStatus: 'COMPLETE' }) }),
    );
    const notify = vi.fn().mockResolvedValue(undefined);

    await createEventWatcher(makeDeps({ watchRepository, eventRepository, notify })).tick();

    expect(notify).toHaveBeenCalledWith(1, expect.objectContaining({ canStop: false }));
    expect(notify.mock.calls[0]![1].body).toContain('event is complete');
    expect(watchRepository.deleteIfCurrent).toHaveBeenCalledWith(1, 'revision-1');
  });

  it('delivers a final result before the completed-event notice and watch deletion', async () => {
    const watchRepository = mockWatchRepository();
    const watch = makeWatch({
      hasObservedPairing: true,
      lastSeenRound: 2,
      lastSeenTable: 1,
      lastSeenOpponent: 'Bob',
    });
    watchRepository.list = vi.fn().mockResolvedValue([watch]);
    watchRepository.get = vi.fn().mockResolvedValue(watch);
    const eventRepository = mockEventRepository();
    eventRepository.getEventDetail = vi.fn().mockResolvedValue(
      makeDetail({
        event: makeEvent({ displayStatus: 'complete', eventStatus: 'COMPLETE' }),
        registrations: [],
        pairings: [makePairing({
          status: 'IN_PROGRESS',
          outcome: 'win',
          winner: 'Alice',
          score1: 2,
          score2: 1,
        })],
      }),
    );
    const notify = vi.fn().mockResolvedValue(undefined);

    await createEventWatcher(makeDeps({ watchRepository, eventRepository, notify })).tick();

    expect(notify).toHaveBeenCalledTimes(2);
    expect(notify.mock.calls[0]![1].body).toContain('Round 2 result: Win vs Bob');
    expect(notify.mock.calls[0]![1].canStop).toBe(true);
    expect(notify.mock.calls[1]![1].body).toContain('event is complete');
    expect(notify.mock.calls[1]![1].canStop).toBe(false);
    expect(watchRepository.deleteIfCurrent).toHaveBeenCalledWith(1, 'revision-1');
  });

  it('delivers a final result before the dropped-player notice', async () => {
    const watchRepository = mockWatchRepository();
    const watch = makeWatch({
      hasObservedPairing: true,
      lastSeenRound: 2,
      lastSeenTable: 1,
      lastSeenOpponent: 'Bob',
    });
    watchRepository.list = vi.fn().mockResolvedValue([watch]);
    watchRepository.get = vi.fn().mockResolvedValue(watch);
    const eventRepository = mockEventRepository();
    eventRepository.getEventDetail = vi.fn().mockResolvedValue(
      makeDetail({
        registrations: [makeRegistration({ status: 'Dropped' })],
        pairings: [makePairing({ status: 'IN_PROGRESS', outcome: 'win', winner: 'Alice' })],
      }),
    );
    const notify = vi.fn().mockResolvedValue(undefined);

    await createEventWatcher(makeDeps({ watchRepository, eventRepository, notify })).tick();

    expect(notify).toHaveBeenCalledTimes(2);
    expect(notify.mock.calls[0]![1].body).toContain('Round 2 result: Win vs Bob');
    expect(notify.mock.calls[1]![1].body).toContain('no longer active');
  });

  it('retains the watch and snapshot when final-result delivery fails', async () => {
    const watchRepository = mockWatchRepository();
    const watch = makeWatch({
      hasObservedPairing: true,
      lastSeenRound: 2,
      lastSeenTable: 1,
      lastSeenOpponent: 'Bob',
    });
    watchRepository.list = vi.fn().mockResolvedValue([watch]);
    watchRepository.get = vi.fn().mockResolvedValue(watch);
    const eventRepository = mockEventRepository();
    eventRepository.getEventDetail = vi.fn().mockResolvedValue(
      makeDetail({
        event: makeEvent({ displayStatus: 'complete', eventStatus: 'COMPLETE' }),
        pairings: [makePairing({ status: 'IN_PROGRESS', outcome: 'win', winner: 'Alice' })],
      }),
    );
    const notify = vi.fn().mockRejectedValue(new Error('Telegram temporarily unavailable'));

    await createEventWatcher(makeDeps({ watchRepository, eventRepository, notify })).tick();

    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![1].body).toContain('Round 2 result: Win vs Bob');
    expect(watchRepository.recordObservation).not.toHaveBeenCalled();
    expect(watchRepository.deleteIfCurrent).not.toHaveBeenCalled();
  });

  it('uses registration IDs when duplicate display names appear in pairings', async () => {
    const watchRepository = mockWatchRepository();
    const watch = makeWatch({ registrationId: 'player-2' });
    watchRepository.list = vi.fn().mockResolvedValue([watch]);
    watchRepository.get = vi.fn().mockResolvedValue(watch);
    const eventRepository = mockEventRepository();
    eventRepository.getEventDetail = vi.fn().mockResolvedValue(
      makeDetail({
        registrations: [makeRegistration({ id: 'player-2', name: 'Alice' })],
        pairings: [
          makePairing({ player1: 'Alice', player1Id: 'player-1', player2: 'Bob', tableNumber: 1 }),
          makePairing({ player1: 'Alice', player1Id: 'player-2', player2: 'Charlie', tableNumber: 2 }),
        ],
      }),
    );
    const notify = vi.fn().mockResolvedValue(undefined);

    await createEventWatcher(makeDeps({ watchRepository, eventRepository, notify })).tick();

    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![1].body).toContain('You vs Charlie');
    expect(watchRepository.recordObservation).toHaveBeenCalledWith(1, 'revision-1', expect.objectContaining({
      snapshot: expect.objectContaining({ opponent: 'Charlie' }),
    }));
  });

  it('does not select a legacy watch when duplicate names make the pairing ambiguous', async () => {
    const watchRepository = mockWatchRepository();
    const watch = makeWatch();
    watchRepository.list = vi.fn().mockResolvedValue([watch]);
    watchRepository.get = vi.fn().mockResolvedValue(watch);
    const eventRepository = mockEventRepository();
    eventRepository.getEventDetail = vi.fn().mockResolvedValue(
      makeDetail({
        registrations: [
          makeRegistration({ id: 1, status: 'Active' }),
          makeRegistration({ id: 2, status: 'Dropped' }),
        ],
        pairings: [
          makePairing({ player1: 'Alice', player2: 'Bob', tableNumber: 1 }),
          makePairing({ player1: 'Charlie', player2: 'Alice', tableNumber: 2 }),
        ],
      }),
    );
    const notify = vi.fn().mockResolvedValue(undefined);

    await createEventWatcher(makeDeps({ watchRepository, eventRepository, notify })).tick();

    expect(notify).not.toHaveBeenCalled();
    expect(watchRepository.deleteIfCurrent).not.toHaveBeenCalled();
    expect(watchRepository.recordObservation).toHaveBeenCalledWith(1, 'revision-1', expect.objectContaining({
      kind: 'success',
      changed: false,
    }));
  });

  it('does not report an unattributed loss from partial result data', async () => {
    const watchRepository = mockWatchRepository();
    const watch = makeWatch({
      hasObservedPairing: true,
      lastSeenRound: 2,
      lastSeenTable: 1,
      lastSeenOpponent: 'Bob',
    });
    watchRepository.list = vi.fn().mockResolvedValue([watch]);
    watchRepository.get = vi.fn().mockResolvedValue(watch);
    const eventRepository = mockEventRepository();
    eventRepository.getEventDetail = vi.fn().mockResolvedValue(
      makeDetail({ pairings: [makePairing({ status: 'COMPLETE', outcome: 'loss', winner: null })] }),
    );
    const notify = vi.fn().mockResolvedValue(undefined);

    await createEventWatcher(makeDeps({ watchRepository, eventRepository, notify })).tick();

    expect(notify).not.toHaveBeenCalled();
  });

  it('ends a watch when the selected player is dropped', async () => {
    const watchRepository = mockWatchRepository();
    const watch = makeWatch();
    watchRepository.list = vi.fn().mockResolvedValue([watch]);
    watchRepository.get = vi.fn().mockResolvedValue(watch);
    const eventRepository = mockEventRepository();
    eventRepository.getEventDetail = vi.fn().mockResolvedValue(
      makeDetail({ registrations: [makeRegistration({ status: 'Dropped' })] }),
    );
    const notify = vi.fn().mockResolvedValue(undefined);

    await createEventWatcher(makeDeps({ watchRepository, eventRepository, notify })).tick();

    expect(notify.mock.calls[0]![1].body).toContain('no longer active');
    expect(watchRepository.deleteIfCurrent).toHaveBeenCalledWith(1, 'revision-1');
  });

  it('uses registration IDs to detect a dropped player among duplicate names', async () => {
    const watchRepository = mockWatchRepository();
    const watch = makeWatch({ registrationId: 'player-2' });
    watchRepository.list = vi.fn().mockResolvedValue([watch]);
    watchRepository.get = vi.fn().mockResolvedValue(watch);
    const eventRepository = mockEventRepository();
    eventRepository.getEventDetail = vi.fn().mockResolvedValue(
      makeDetail({
        registrations: [
          makeRegistration({ id: 'player-1', name: 'Alice', status: 'Active' }),
          makeRegistration({ id: 'player-2', name: 'Alice', status: 'Dropped' }),
        ],
      }),
    );
    const notify = vi.fn().mockResolvedValue(undefined);

    await createEventWatcher(makeDeps({ watchRepository, eventRepository, notify })).tick();

    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![1].body).toContain('no longer active');
    expect(watchRepository.deleteIfCurrent).toHaveBeenCalledWith(1, 'revision-1');
  });

  it('does not notify or write an old revision after a replacement', async () => {
    const watchRepository = mockWatchRepository();
    const oldWatch = makeWatch();
    watchRepository.list = vi.fn().mockResolvedValue([oldWatch]);
    watchRepository.get = vi.fn().mockResolvedValue(makeWatch({ revision: 'new-revision', eventId: 99 }));
    const eventRepository = mockEventRepository();
    eventRepository.getEventDetail = vi.fn().mockResolvedValue(
      makeDetail({ pairings: [makePairing()] }),
    );
    const notify = vi.fn().mockResolvedValue(undefined);

    await createEventWatcher(makeDeps({ watchRepository, eventRepository, notify })).tick();

    expect(notify).not.toHaveBeenCalled();
    expect(watchRepository.recordObservation).not.toHaveBeenCalled();
  });

  it('serializes concurrent ticks', async () => {
    const watchRepository = mockWatchRepository();
    watchRepository.list = vi.fn().mockResolvedValue([makeWatch()]);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const eventRepository = mockEventRepository();
    eventRepository.getEventDetail = vi.fn().mockImplementation(async () => {
      await gate;
      return makeDetail({ pairings: [makePairing()] });
    });
    const watcher = createEventWatcher(makeDeps({ watchRepository, eventRepository }));

    const first = watcher.tick();
    const second = watcher.tick();
    expect(second).toBe(first);
    release();
    await first;
    expect(eventRepository.getEventDetail).toHaveBeenCalledTimes(1);
  });

  it('sends one rename alert and updates stored username when Riot ID changes', async () => {
    const watchRepository = mockWatchRepository();
    let stored = makeWatch({ registrationId: 'player-uuid-1', eventUsername: 'OldName#EUW' });
    watchRepository.list = vi.fn().mockImplementation(async () => [stored]);
    watchRepository.get = vi.fn().mockImplementation(async () => stored);
    watchRepository.updateDisplayUsername = vi.fn().mockImplementation(async (_id, _rev, newName) => {
      if (stored.eventUsername === newName) return false;
      stored = { ...stored, eventUsername: newName };
      return true;
    });
    const eventRepository = mockEventRepository();
    eventRepository.getEventDetail = vi.fn().mockResolvedValue(
      makeDetail({
        registrations: [makeRegistration({ id: 'player-uuid-1', name: 'NewName#EUW', status: 'Active' })],
      }),
    );
    const notify = vi.fn().mockResolvedValue(undefined);
    const watcher = createEventWatcher(makeDeps({ watchRepository, eventRepository, notify }));

    await watcher.tick();
    await watcher.tick();

    expect(watchRepository.updateDisplayUsername).toHaveBeenCalledTimes(1);
    expect(watchRepository.updateDisplayUsername).toHaveBeenCalledWith(1, 'revision-1', 'NewName#EUW');
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![1].body).toContain('OldName#EUW → NewName#EUW');
  });

  it('reports active backoff summary in getHealthSummary()', async () => {
    let clock = new Date('2026-12-21T01:00:00.000Z');
    const watchRepository = mockWatchRepository();
    watchRepository.list = vi.fn().mockResolvedValue([makeWatch({ eventId: 735205 })]);
    const eventRepository = mockEventRepository();
    eventRepository.getEventDetail = vi.fn().mockRejectedValue(new ApiResponseError('Riot', 502));
    const watcher = createEventWatcher(makeDeps({
      watchRepository,
      eventRepository,
      now: () => clock,
      intervalMs: 30000,
    }));

    await watcher.tick();

    const summary = watcher.getHealthSummary();
    expect(summary.activeBackoffCount).toBe(1);
    expect(summary.failingEvents).toEqual([
      {
        eventId: 735205,
        consecutiveFailures: 1,
        nextRetryAt: '2026-12-21T01:00:30.000Z',
        inBackoff: true,
      },
    ]);

    clock = new Date('2026-12-21T01:01:00.000Z');
    expect(watcher.getHealthSummary().activeBackoffCount).toBe(0);
  });
});
