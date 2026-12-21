import { describe, expect, it } from 'vitest';
import {
  mapSearchNodesToListings,
  mapTournamentToEventDetail,
  parseEventRawId,
  parseRoundId,
  validateLocation,
} from './playriftbound-mapper.js';
import type { RawOrganizer, RawSearchNode, RawTournament } from './playriftbound-client.js';

const organizer: RawOrganizer = {
  id: 'b6e5c1f0-2233-4a55-8666-123456789abc',
  name: 'Jupiter Juegos',
  physicalAddress: {
    formattedAddress: 'Seville, ES',
    latitude: 37.39,
    longitude: -5.99,
  },
};

const player1 = { id: '11111111-1111-4111-8111-111111111111', displayName: 'Alice', tagLine: 'EUW' };
const player2 = { id: '22222222-2222-4222-8222-222222222222', displayName: 'Bob', tagLine: 'EUW' };

function tournament(): RawTournament {
  return {
    id: '700000000000000001',
    name: 'Friday Nexus Night',
    description: '1v1 Swiss',
    startsAt: '2026-10-17T16:00:00Z',
    endsAt: '2026-10-17T20:00:00Z',
    organizerId: organizer.id,
    pricing: 'PAID',
    entryFee: { currency: 'EUR', minorUnits: 500 },
    registrationPolicy: 'OPEN',
    visibility: 'PUBLIC',
    registrantCounts: [{ status: 'REGISTERED', count: 2 }],
    config: {
      format: 'CONSTRUCTED',
      playerFormat: 'ONE_V_ONE',
      participantCapacity: 16,
      roundCount: 3,
      tournamentType: 'LOCALS',
    },
    stages: [
      {
        esportsStageId: '10',
        name: 'Swiss',
        sections: [
          {
            esportsSectionId: '20',
            rounds: [
              {
                roundNumber: 1,
                status: 'IN_PROGRESS',
                byeTeamIds: [],
                matches: [
                  {
                    esportsMatchId: 'm1',
                    tableNumber: 1,
                    status: 'IN_PROGRESS',
                    games: [],
                    teamOutcomes: null,
                    teams: [
                      { esportsTeamId: 't1', players: [player1] },
                      { esportsTeamId: 't2', players: [player2] },
                    ],
                  },
                ],
                endOfRoundStandings: [],
              },
            ],
          },
        ],
      },
    ],
    tournamentParticipants: [
      { id: 'p1', esportsTeamId: 't1', player: player1, status: 'ACTIVE' },
      { id: 'p2', esportsTeamId: 't2', player: player2, status: 'ACTIVE' },
    ],
    tournamentRegistrants: [
      { id: 'r1', player: player1, status: 'REGISTERED', team: { id: 't1' }, waitlistPosition: null },
      { id: 'r2', player: player2, status: 'REGISTERED', team: { id: 't2' }, waitlistPosition: null },
    ],
  };
}

describe('playriftbound-mapper (in-process)', () => {
  it('maps a tournament and organizer into a complete EventDetail', () => {
    const detail = mapTournamentToEventDetail(tournament(), organizer, '2026-10-17T16:05:00Z');

    expect(detail.event.id).toBe('riot:700000000000000001');
    expect(detail.event.locatorUrl).toBe('https://events.playriftbound.com/en-US/events/700000000000000001');
    expect(detail.event.displayStatus).toBe('inProgress');
    expect(detail.event.supportsTracking).toBe(true);
    expect(detail.currentRound?.id).toBe('riot:700000000000000001:10:20:1');
    expect(detail.registrations.map((r) => r.name)).toEqual(['Alice#EUW', 'Bob#EUW']);
    expect(detail.pairings).toHaveLength(1);
    expect(detail.pairings[0]).toMatchObject({
      tableNumber: 1,
      player1: 'Alice#EUW',
      player2: 'Bob#EUW',
      outcome: 'pending',
    });
  });

  it('filters and sorts search nodes inside the date window', () => {
    const makeNode = (id: string, startsAt: string): RawSearchNode => ({
      __typename: 'RbTournamentSearchResult',
      distanceMeters: 1000,
      organizer: { id: organizer.id, name: organizer.name, physicalAddress: null },
      tournament: {
        id,
        name: `Event ${id}`,
        startsAt,
        pricing: null,
        entryFee: null,
        registrantCounts: [{ status: 'REGISTERED', count: 4 }],
        config: { tournamentType: 'LOCALS', format: 'CONSTRUCTED', playerFormat: 'ONE_V_ONE', participantCapacity: 16 },
      },
    });
    const listings = mapSearchNodesToListings(
      [
        makeNode('2', '2026-10-18T10:00:00Z'),
        makeNode('1', '2026-10-17T10:00:00Z'),
        makeNode('3', '2026-10-20T10:00:00Z'),
      ],
      new Date('2026-10-17T00:00:00Z'),
      new Date('2026-10-19T00:00:00Z'),
    );
    expect(listings.map((l) => l.id)).toEqual(['riot:1', 'riot:2']);
  });

  it('validates Riot event IDs, round IDs, and search locations', () => {
    expect(parseEventRawId('riot:123456')).toBe('123456');
    expect(() => parseEventRawId(42)).toThrow();
    expect(parseRoundId('riot:1:2:3:4')).toEqual({
      eventId: '1',
      stageId: '2',
      sectionId: '3',
      roundNumber: 4,
    });
    expect(() => parseRoundId('invalid')).toThrow();
    expect(validateLocation({ latitude: 37.39, longitude: -5.99, numMiles: 50 }).distanceMeters).toBe(80467);
    expect(() => validateLocation({ latitude: 37.39, longitude: -5.99, numMiles: 101 })).toThrow();
  });
});
