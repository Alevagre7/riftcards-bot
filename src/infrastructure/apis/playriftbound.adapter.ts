// PlayRiftboundAdapter — thin adapter implementing IEventRepository and
// IEventListingRepository over PlayRiftboundClient and playriftbound-mapper.

import { Event } from '../../core/entities/event.js';
import type { EventId, RoundId } from '../../core/entities/event-id.js';
import { EventDetail, EventPairing, EventStanding } from '../../core/entities/event-detail.js';
import { EventListing } from '../../core/entities/event-listing.js';
import { EventRegistration } from '../../core/entities/event-registration.js';
import { ApiResponseError } from '../../core/errors/index.js';
import { IEventListingRepository } from '../../core/ports/event-listing-repository.js';
import { EventLocation, IEventRepository } from '../../core/ports/event-repository.js';
import { PlayRiftboundClient, type PlayRiftboundClientOptions } from './playriftbound-client.js';
import {
  findRound,
  flattenRounds,
  isFinalized,
  isTrackingSupported,
  mapRegistrations,
  mapRoundPairings,
  mapSearchNodesToListings,
  mapStandings,
  mapTournamentToEvent,
  mapTournamentToEventDetail,
  parseEventRawId,
  parseRoundId,
  playerNameLookup,
  validateDateWindow,
  validateLocation,
} from './playriftbound-mapper.js';

export type PlayRiftboundAdapterOptions = PlayRiftboundClientOptions;

export class PlayRiftboundAdapter implements IEventRepository, IEventListingRepository {
  private readonly client: PlayRiftboundClient;

  constructor(options: PlayRiftboundAdapterOptions) {
    this.client = new PlayRiftboundClient(options);
  }

  async getEvents(startAfter: Date, startBefore: Date, location: EventLocation): Promise<EventListing[]> {
    validateDateWindow(startAfter, startBefore);
    const coords = validateLocation(location);
    const nodes = await this.client.searchTournaments(startAfter, startBefore, coords);
    return mapSearchNodesToListings(nodes, startAfter, startBefore);
  }

  async getEventById(id: EventId, _location: EventLocation): Promise<Event | null> {
    const rawId = parseEventRawId(id);
    const tournament = await this.client.getTournament(rawId);
    if (tournament == null) return null;
    const organizer = await this.client.getOrganizer(tournament.organizerId);
    return mapTournamentToEvent(tournament, organizer, flattenRounds(tournament));
  }

  async getEventRegistrations(id: EventId, _location: EventLocation): Promise<EventRegistration[]> {
    const rawId = parseEventRawId(id);
    const tournament = await this.client.getTournament(rawId);
    if (tournament == null) return [];
    const rounds = flattenRounds(tournament);
    const finalRound = [...rounds].reverse().find((round) => isFinalized(round.raw) && round.raw.endOfRoundStandings.length > 0) ?? null;
    return mapRegistrations(tournament, playerNameLookup(tournament), finalRound);
  }

  async getEventDetail(
    id: EventId,
    _location: EventLocation,
    options?: { fresh?: boolean },
  ): Promise<EventDetail | null> {
    const rawId = parseEventRawId(id);
    const fresh = options?.fresh === true;
    const tournament = await this.client.getTournament(rawId, fresh);
    if (tournament == null) return null;

    const organizer = await this.client.getOrganizer(tournament.organizerId, fresh);
    return mapTournamentToEventDetail(tournament, organizer);
  }

  async getEventMatches(roundId: RoundId): Promise<EventPairing[]> {
    const parsedId = parseRoundId(roundId);
    const tournament = await this.client.getTournament(parsedId.eventId);
    if (tournament == null) return [];
    const rounds = flattenRounds(tournament);
    const round = findRound(rounds, parsedId);
    if (!round) throw new ApiResponseError('PlayRiftbound', 404, 'The requested Riot round was not found.');
    return mapRoundPairings(round, tournament, playerNameLookup(tournament), isTrackingSupported(tournament, rounds));
  }

  async getEventStandings(roundId: RoundId): Promise<EventStanding[]> {
    const parsedId = parseRoundId(roundId);
    const tournament = await this.client.getTournament(parsedId.eventId);
    if (tournament == null) return [];
    const rounds = flattenRounds(tournament);
    const round = findRound(rounds, parsedId);
    if (!round) throw new ApiResponseError('PlayRiftbound', 404, 'The requested Riot round was not found.');
    if (!isTrackingSupported(tournament, rounds)) return [];
    return round.raw.endOfRoundStandings.length > 0
      ? mapStandings(round, tournament, playerNameLookup(tournament))
      : [];
  }
}
