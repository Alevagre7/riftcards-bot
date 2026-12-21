// Pure wire-to-domain mapper for PlayRiftbound GraphQL payloads.
// Contains zero HTTP/network code so all mapping rules can be tested in-process.

import { Event } from '../../core/entities/event.js';
import type { EventId, RoundId } from '../../core/entities/event-id.js';
import { EventDetail, EventPairing, EventStanding } from '../../core/entities/event-detail.js';
import { EventListing, normalizeEventMode } from '../../core/entities/event-listing.js';
import { EventRegistration } from '../../core/entities/event-registration.js';
import { ApiResponseError } from '../../core/errors/index.js';
import type { EventLocation } from '../../core/ports/event-repository.js';
import { buildLocatorUrl } from '../../bot/utils/event-callback-codec.js';
import { eventTimezone } from './event-timezone.js';
import type {
  RawMatch,
  RawOrganizer,
  RawParticipant,
  RawPlayer,
  RawRound,
  RawSearchNode,
  RawSection,
  RawStage,
  RawStanding,
  RawTournament,
  SearchCoords,
} from './playriftbound-client.js';

const MAX_SEARCH_MILES = 100;

export interface RoundRef {
  readonly id: string;
  readonly raw: RawRound;
  readonly stage: RawStage;
  readonly section: RawSection;
  readonly index: number;
  readonly summary: Event['tournamentPhases'][number]['rounds'][number];
}

export interface ParsedRoundId {
  readonly eventId: string;
  readonly stageId: string;
  readonly sectionId: string;
  readonly roundNumber: number;
}

export function parseEventRawId(id: EventId): string {
  if (typeof id !== 'string' || !id.startsWith('riot:')) {
    throw new ApiResponseError('PlayRiftbound', 400, 'Expected a Riot event ID.');
  }
  const rawId = id.slice('riot:'.length);
  if (!/^\d+$/.test(rawId)) {
    throw new ApiResponseError('PlayRiftbound', 400, 'Invalid Riot event ID.');
  }
  return rawId;
}

export function parseRoundId(roundId: RoundId): ParsedRoundId {
  if (typeof roundId !== 'string') {
    throw new ApiResponseError('PlayRiftbound', 400, 'Expected a Riot round ID.');
  }
  const parts = roundId.split(':');
  if (
    parts.length !== 5 ||
    parts[0] !== 'riot' ||
    !/^\d+$/.test(parts[1] ?? '') ||
    !/^\d+$/.test(parts[2] ?? '') ||
    !/^\d+$/.test(parts[3] ?? '') ||
    !/^\d+$/.test(parts[4] ?? '')
  ) {
    throw new ApiResponseError('PlayRiftbound', 400, 'Invalid Riot round ID.');
  }
  return {
    eventId: parts[1]!,
    stageId: parts[2]!,
    sectionId: parts[3]!,
    roundNumber: Number(parts[4]),
  };
}

export function makeRoundId(
  eventId: string,
  stageId: string,
  sectionId: string,
  roundNumber: number,
): string {
  return `riot:${eventId}:${stageId}:${sectionId}:${roundNumber}`;
}

export function parseIsoDate(value: string, field: string): Date {
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) {
    throw new ApiResponseError('PlayRiftbound', 502, `Invalid ${field} timestamp.`);
  }
  return parsed;
}

export function validateLocation(location: EventLocation): SearchCoords {
  if (!Number.isFinite(location.latitude) || location.latitude < -90 || location.latitude > 90) {
    throw new ApiResponseError('PlayRiftbound', 400, 'Latitude must be between -90 and 90.');
  }
  if (!Number.isFinite(location.longitude) || location.longitude < -180 || location.longitude > 180) {
    throw new ApiResponseError('PlayRiftbound', 400, 'Longitude must be between -180 and 180.');
  }
  if (!Number.isFinite(location.numMiles) || location.numMiles <= 0 || location.numMiles > MAX_SEARCH_MILES) {
    throw new ApiResponseError('PlayRiftbound', 400, `Search radius must be greater than 0 and no more than ${MAX_SEARCH_MILES} miles.`);
  }
  const distanceMeters = Math.round(location.numMiles * 1609.344);
  if (distanceMeters < 1 || distanceMeters > 160_934) {
    throw new ApiResponseError('PlayRiftbound', 400, 'Search radius is outside the supported range.');
  }
  return { latitude: location.latitude, longitude: location.longitude, distanceMeters };
}

export function validateDateWindow(startAfter: Date, startBefore: Date): void {
  if (!Number.isFinite(startAfter.getTime()) || !Number.isFinite(startBefore.getTime()) || startAfter > startBefore) {
    throw new ApiResponseError('PlayRiftbound', 400, 'Invalid event date window.');
  }
}

function mapRoundStatus(status: string): string {
  switch (status.toUpperCase()) {
    case 'FINALIZED':
      return 'COMPLETE';
    case 'READY':
    case 'PENDING':
      return 'PENDING';
    case 'NOT_STARTED':
    case 'UNSTARTED':
      return 'UPCOMING';
    case 'IN_PROGRESS':
      return 'IN_PROGRESS';
    default:
      return status;
  }
}

export function isFinalized(round: RawRound): boolean {
  return round.status.toUpperCase() === 'FINALIZED';
}

export function flattenRounds(tournament: RawTournament): RoundRef[] {
  const output: RoundRef[] = [];
  for (const stage of tournament.stages) {
    for (const section of stage.sections) {
      for (const round of section.rounds) {
        const pairingsPublished = round.matches.length > 0 || round.byeTeamIds.length > 0;
        const id = makeRoundId(tournament.id, stage.esportsStageId, section.esportsSectionId, round.roundNumber);
        output.push({
          id,
          raw: round,
          stage,
          section,
          index: output.length,
          summary: {
            id,
            roundNumber: round.roundNumber,
            status: mapRoundStatus(round.status),
            pairingsStatus: pairingsPublished ? 'COMPLETE' : null,
            standingsStatus: round.endOfRoundStandings.length > 0 ? 'COMPLETE' : null,
          },
        });
      }
    }
  }
  return output;
}

export function findRound(rounds: readonly RoundRef[], parsed: ParsedRoundId): RoundRef | undefined {
  return rounds.find((round) =>
    round.stage.esportsStageId === parsed.stageId &&
    round.section.esportsSectionId === parsed.sectionId &&
    round.raw.roundNumber === parsed.roundNumber,
  );
}

export function selectCurrentRound(rounds: readonly RoundRef[]): RoundRef | null {
  const priority = ['IN_PROGRESS', 'READY', 'PENDING'];
  for (const status of priority) {
    const selected = rounds.find((round) => round.raw.status.toUpperCase() === status);
    if (selected) return selected;
  }
  for (let index = rounds.length - 1; index >= 0; index--) {
    const candidate = rounds[index];
    if (candidate && isFinalized(candidate.raw)) return candidate;
  }
  return rounds[0] ?? null;
}

export function selectStandingsRound(
  rounds: readonly RoundRef[],
  target: RoundRef,
): RoundRef | null {
  if (target.raw.endOfRoundStandings.length > 0) return target;
  for (let index = target.index - 1; index >= 0; index--) {
    const candidate = rounds[index];
    if (candidate && isFinalized(candidate.raw) && candidate.raw.endOfRoundStandings.length > 0) {
      return candidate;
    }
  }
  return null;
}

function formatPlayerName(player: RawPlayer | null | undefined): string | null {
  const displayName = player?.displayName?.trim();
  if (!displayName) return null;
  const tagLine = player?.tagLine?.trim();
  return tagLine ? `${displayName}#${tagLine}` : displayName;
}

export function playerNameLookup(tournament: RawTournament): Map<string, string> {
  const names = new Map<string, string>();
  const add = (player: RawPlayer | null | undefined) => {
    if (!player?.id) return;
    const name = formatPlayerName(player);
    if (!name) return;
    const current = names.get(player.id);
    if (!current || (!current.includes('#') && name.includes('#'))) names.set(player.id, name);
  };
  for (const registrant of tournament.tournamentRegistrants) add(registrant.player);
  for (const participant of tournament.tournamentParticipants) add(participant.player);
  for (const round of flattenRounds(tournament)) {
    for (const match of round.raw.matches) {
      for (const team of match.teams ?? []) {
        for (const player of team.players ?? []) add(player);
      }
    }
  }
  return names;
}

export function isTrackingSupported(tournament: RawTournament, rounds: readonly RoundRef[]): boolean {
  if (tournament.config?.playerFormat !== 'ONE_V_ONE') return false;

  const teamPlayers = new Map<string, Set<string>>();
  for (const participant of tournament.tournamentParticipants) {
    const teamId = participant.esportsTeamId;
    const playerId = participant.player?.id;
    if (!teamId || !playerId) continue;
    const players = teamPlayers.get(teamId) ?? new Set<string>();
    players.add(playerId);
    teamPlayers.set(teamId, players);
  }
  if ([...teamPlayers.values()].some((players) => players.size !== 1)) return false;

  let sawMatch = false;
  for (const round of rounds) {
    for (const match of round.raw.matches) {
      sawMatch = true;
      const teams = match.teams;
      if (!teams || teams.length !== 2 || teams.some((team) => !team.esportsTeamId || team.players?.length !== 1 || !team.players[0]?.id)) {
        return false;
      }
    }
  }
  const activeRoundCount = rounds.filter((round) => ['IN_PROGRESS', 'READY', 'PENDING'].includes(round.raw.status.toUpperCase())).length;
  if (activeRoundCount > 1) return false;
  return !sawMatch || tournament.config.playerFormat === 'ONE_V_ONE';
}

export function deriveDisplayStatus(
  tournament: RawTournament,
  rounds: readonly RoundRef[],
): Event['displayStatus'] {
  if (tournament.tournamentParticipants.length === 0 || rounds.length === 0) return 'upcoming';
  const expectedRounds = tournament.config?.roundCount;
  if (
    expectedRounds != null &&
    expectedRounds > 0 &&
    rounds.length === expectedRounds &&
    rounds.every((round) => isFinalized(round.raw))
  ) {
    return 'complete';
  }
  return 'inProgress';
}

function countRegistrantStatus(tournament: RawTournament, status: string): number {
  return tournament.registrantCounts
    .filter((count) => count.status.toUpperCase() === status)
    .reduce((total, count) => total + count.count, 0);
}

function mapPhaseSummaries(tournament: RawTournament, eventId: string): Event['tournamentPhases'] {
  return tournament.stages.map((stage, stageIndex) => {
    const rounds = stage.sections.flatMap((section) => section.rounds);
    let status = 'UPCOMING';
    if (rounds.length > 0 && rounds.every(isFinalized)) status = 'COMPLETE';
    else if (rounds.some((round) => ['IN_PROGRESS', 'READY', 'PENDING'].includes(round.status.toUpperCase()))) status = 'IN_PROGRESS';
    return {
      id: stage.esportsStageId,
      status,
      orderInPhases: stageIndex + 1,
      phaseName: stage.name?.trim() || `Stage ${stageIndex + 1}`,
      rounds: stage.sections.flatMap((section) => section.rounds.map((round) => ({
        id: makeRoundId(eventId, stage.esportsStageId, section.esportsSectionId, round.roundNumber),
        roundNumber: round.roundNumber,
        status: mapRoundStatus(round.status),
        pairingsStatus: round.matches.length > 0 || round.byeTeamIds.length > 0 ? 'COMPLETE' : null,
        standingsStatus: round.endOfRoundStandings.length > 0 ? 'COMPLETE' : null,
      }))),
    };
  });
}

function mapOrganizerToStore(organizer: RawOrganizer): Event['store'] {
  const address = organizer.physicalAddress;
  const latitude = address?.latitude;
  const longitude = address?.longitude;
  if (latitude == null || longitude == null) {
    throw new ApiResponseError('PlayRiftbound', 502, 'Organizer is missing public store coordinates.');
  }
  return {
    id: organizer.id,
    name: organizer.name,
    fullAddress: address?.formattedAddress ?? '',
    latitude,
    longitude,
    timezone: eventTimezone(latitude, longitude),
    country: null,
  };
}

export function mapTournamentToEvent(
  tournament: RawTournament,
  organizer: RawOrganizer,
  rounds: readonly RoundRef[],
): Event {
  const displayStatus = deriveDisplayStatus(tournament, rounds);
  const eventStatus = displayStatus === 'upcoming'
    ? 'SCHEDULED'
    : displayStatus === 'complete'
      ? 'COMPLETE'
      : 'IN_PROGRESS';
  const startDate = parseIsoDate(tournament.startsAt, 'start');
  const endDate = tournament.endsAt == null ? null : parseIsoDate(tournament.endsAt, 'end').toISOString();
  const store = mapOrganizerToStore(organizer);
  const eventId: EventId = `riot:${tournament.id}`;
  return {
    id: eventId,
    name: tournament.name,
    displayStatus,
    eventStatus,
    startDatetime: startDate.toISOString(),
    endDatetime: endDate,
    timezone: store.timezone ?? 'UTC',
    capacity: tournament.config?.participantCapacity ?? 0,
    registeredCount: countRegistrantStatus(tournament, 'REGISTERED'),
    startingPlayerCount: tournament.tournamentParticipants.length,
    store,
    gameplayFormatName: tournament.config?.format ?? '',
    headerImageUrl: null,
    queueStatus: tournament.registrationPolicy ?? '',
    eventType: tournament.config?.tournamentType ?? '',
    eventFormat: tournament.config?.playerFormat ?? tournament.config?.format ?? '',
    description: tournament.description ?? '',
    costInCents: tournament.entryFee?.minorUnits ?? null,
    currency: tournament.entryFee?.currency ?? '',
    isOnDemand: false,
    isTestEvent: false,
    tournamentPhases: mapPhaseSummaries(tournament, tournament.id),
    locatorUrl: buildLocatorUrl(eventId),
    supportsTracking: isTrackingSupported(tournament, rounds),
  };
}

export function mapSearchNodeToListing(node: RawSearchNode): EventListing {
  if (node.__typename !== 'RbTournamentSearchResult') {
    throw new ApiResponseError('PlayRiftbound', 502, `Unsupported search result type: ${node.__typename}`);
  }
  const startsAt = parseIsoDate(node.tournament.startsAt, 'start').toISOString();
  const type = node.tournament.config?.tournamentType ?? '';
  const address = node.organizer.physicalAddress;
  return {
    id: `riot:${node.tournament.id}`,
    name: node.tournament.name,
    startDatetime: startsAt,
    ...(address?.latitude != null && address.longitude != null
      ? { timezone: eventTimezone(address.latitude, address.longitude) }
      : {}),
    mode: normalizeEventMode(type.replaceAll('_', '-')),
    storeName: node.organizer.name,
    registeredCount: node.tournament.registrantCounts
      .filter((count) => count.status.toUpperCase() === 'REGISTERED')
      .reduce((total, count) => total + count.count, 0),
    capacity: node.tournament.config?.participantCapacity ?? 0,
  };
}

export function mapSearchNodesToListings(
  nodes: readonly RawSearchNode[],
  startAfter: Date,
  startBefore: Date,
): EventListing[] {
  const startLower = startAfter.getTime();
  const startUpper = startBefore.getTime();
  const unique = new Map<string, EventListing>();
  for (const node of nodes) {
    if (node.__typename !== 'RbTournamentSearchResult') {
      throw new ApiResponseError('PlayRiftbound', 502, `Unsupported search result type: ${node.__typename}`);
    }
    const start = parseIsoDate(node.tournament.startsAt, 'start').getTime();
    if (start < startLower || start > startUpper) continue;
    const listing = mapSearchNodeToListing(node);
    unique.set(String(listing.id), listing);
  }
  return [...unique.values()].sort((left, right) =>
    left.startDatetime.localeCompare(right.startDatetime) || String(left.id).localeCompare(String(right.id)),
  );
}

function parsePercentage(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

export function mapStandings(
  source: RoundRef,
  tournament: RawTournament,
  names: ReadonlyMap<string, string>,
): EventStanding[] {
  const teamToPlayer = new Map<string, string>();
  for (const participant of tournament.tournamentParticipants) {
    if (participant.esportsTeamId && participant.player?.id) {
      teamToPlayer.set(participant.esportsTeamId, participant.player.id);
    }
  }
  for (const match of source.raw.matches) {
    for (const team of match.teams ?? []) {
      const player = team.players?.[0];
      if (team.esportsTeamId && player?.id && !teamToPlayer.has(team.esportsTeamId)) {
        teamToPlayer.set(team.esportsTeamId, player.id);
      }
    }
  }
  return source.raw.endOfRoundStandings.map((standing) => {
    const playerId = teamToPlayer.get(standing.esportsTeamId);
    return {
      rank: standing.rank,
      name: playerId ? names.get(playerId) ?? 'Unknown player' : 'Unknown player',
      ...(playerId ? { playerId } : {}),
      roundNumber: source.raw.roundNumber,
      matchRecord: `${standing.matchWins}-${standing.matchLosses}-${standing.matchDraws}`,
      points: standing.matchPoints,
      opponentMatchWinPercentage: parsePercentage(standing.opponentMatchWinPercentage),
      gameWinPercentage: parsePercentage(standing.gameWinPercentage),
      opponentGameWinPercentage: parsePercentage(standing.opponentGameWinPercentage),
    };
  });
}

function registrationStatus(
  registrantStatus: string,
  participantStatus: string | undefined,
  waitlistPosition: number | null | undefined,
): string {
  if (participantStatus != null) {
    switch (participantStatus.toUpperCase()) {
      case 'ACTIVE':
        return 'Active';
      case 'DROPPED':
      case 'ELIMINATED':
        return 'Dropped';
      default:
        return participantStatus;
    }
  }
  switch (registrantStatus.toUpperCase()) {
    case 'REGISTERED':
      return 'Active';
    case 'DROPPED':
      return 'Dropped';
    case 'WAITLISTED':
      return 'Waitlisted';
    default:
      return waitlistPosition == null ? registrantStatus : 'Waitlisted';
  }
}

export function mapRegistrations(
  tournament: RawTournament,
  names: ReadonlyMap<string, string>,
  finalRound: RoundRef | null,
): EventRegistration[] {
  const participantByPlayerId = new Map<string, RawParticipant>();
  for (const participant of tournament.tournamentParticipants) {
    if (participant.player?.id) participantByPlayerId.set(participant.player.id, participant);
  }
  const standingsByTeamId = new Map<string, RawStanding>();
  if (finalRound && deriveDisplayStatus(tournament, flattenRounds(tournament)) === 'complete') {
    for (const standing of finalRound.raw.endOfRoundStandings) standingsByTeamId.set(standing.esportsTeamId, standing);
  }
  const seen = new Set<string>();
  const output: EventRegistration[] = [];
  for (const registrant of tournament.tournamentRegistrants) {
    const playerId = registrant.player?.id;
    if (!playerId) continue;
    if (seen.has(playerId)) {
      throw new ApiResponseError('PlayRiftbound', 502, 'The public roster contains a duplicate player identity.');
    }
    seen.add(playerId);
    const participant = participantByPlayerId.get(playerId);
    const standing = participant?.esportsTeamId ? standingsByTeamId.get(participant.esportsTeamId) : undefined;
    output.push({
      id: playerId,
      name: names.get(playerId) ?? formatPlayerName(registrant.player) ?? 'Unknown player',
      status: registrationStatus(registrant.status, participant?.status, registrant.waitlistPosition),
      profileImageUrl: null,
      matchesWon: standing?.matchWins ?? 0,
      matchesLost: standing?.matchLosses ?? 0,
      matchesDrawn: standing?.matchDraws ?? 0,
      isGuest: false,
      finalPlaceInStandings: standing?.rank ?? null,
    });
  }
  return output;
}

function tallyGameOutcomes(match: RawMatch, teamIds: readonly [string, string]): {
  readonly score1: number | null;
  readonly score2: number | null;
  readonly gamesDrawn: number;
} {
  let score1 = 0;
  let score2 = 0;
  let hasOutcome = false;
  let gamesDrawn = 0;
  for (const game of match.games) {
    const outcomes = new Map((game.teamOutcomes ?? []).map((outcome) => [outcome.esportsTeamId, outcome.outcome.toUpperCase()]));
    const first = outcomes.get(teamIds[0]);
    const second = outcomes.get(teamIds[1]);
    if (first === 'WIN') {
      score1++;
      hasOutcome = true;
    }
    if (second === 'WIN') {
      score2++;
      hasOutcome = true;
    }
    if (first === 'TIE' && second === 'TIE') {
      gamesDrawn++;
      hasOutcome = true;
    }
  }
  return {
    score1: hasOutcome ? score1 : null,
    score2: hasOutcome ? score2 : null,
    gamesDrawn,
  };
}

function mapMatch(
  match: RawMatch,
  round: RawRound,
  names: ReadonlyMap<string, string>,
): EventPairing | null {
  const teams = match.teams;
  if (!teams || teams.length !== 2) return null;
  const firstTeam = teams[0];
  const secondTeam = teams[1];
  if (!firstTeam?.esportsTeamId || !secondTeam?.esportsTeamId) return null;
  const firstPlayer = firstTeam.players?.[0];
  const secondPlayer = secondTeam.players?.[0];
  if (!firstPlayer?.id || !secondPlayer?.id) return null;
  const player1 = names.get(firstPlayer.id) ?? formatPlayerName(firstPlayer) ?? 'Unknown player';
  const player2 = names.get(secondPlayer.id) ?? formatPlayerName(secondPlayer) ?? 'Unknown player';

  const outcomes = new Map((match.teamOutcomes ?? []).map((outcome) => [outcome.esportsTeamId, outcome.outcome.toUpperCase()]));
  const firstOutcome = outcomes.get(firstTeam.esportsTeamId);
  const secondOutcome = outcomes.get(secondTeam.esportsTeamId);
  let winnerId: string | null = null;
  let winner: string | null = null;
  let outcome: EventPairing['outcome'];
  if (firstOutcome === 'WIN' && (secondOutcome === 'LOSS' || secondOutcome === 'FORFEIT')) {
    winnerId = firstPlayer.id;
    winner = player1;
    outcome = 'win';
  } else if (secondOutcome === 'WIN' && (firstOutcome === 'LOSS' || firstOutcome === 'FORFEIT')) {
    winnerId = secondPlayer.id;
    winner = player2;
    outcome = 'win';
  } else if (firstOutcome === 'TIE' && secondOutcome === 'TIE') {
    outcome = 'draw';
  } else if ((match.teamOutcomes?.length ?? 0) > 0) {
    outcome = 'unavailable';
  } else if (round.status.toUpperCase() === 'FINALIZED') {
    const gameTally = tallyGameOutcomes(match, [firstTeam.esportsTeamId, secondTeam.esportsTeamId]);
    if (gameTally.score1 != null && gameTally.score1 > (gameTally.score2 ?? 0)) {
      winnerId = firstPlayer.id;
      winner = player1;
      outcome = 'win';
    } else if (gameTally.score2 != null && gameTally.score2 > (gameTally.score1 ?? 0)) {
      winnerId = secondPlayer.id;
      winner = player2;
      outcome = 'win';
    } else if (gameTally.gamesDrawn > 0 && gameTally.score1 === gameTally.score2) {
      outcome = 'draw';
    } else {
      outcome = 'unavailable';
    }
  } else {
    outcome = 'pending';
  }

  const gameTally = tallyGameOutcomes(match, [firstTeam.esportsTeamId, secondTeam.esportsTeamId]);
  return {
    tableNumber: match.tableNumber ?? 0,
    player1,
    player2,
    player1Id: firstPlayer.id,
    player2Id: secondPlayer.id,
    winnerId,
    score1: gameTally.score1,
    score2: gameTally.score2,
    isBye: false,
    status: match.status,
    outcome,
    winner,
    drawType: null,
    gamesDrawn: gameTally.gamesDrawn,
  };
}

function mapByes(
  round: RawRound,
  tournament: RawTournament,
  names: ReadonlyMap<string, string>,
): EventPairing[] {
  const playerByTeamId = new Map<string, RawPlayer>();
  for (const participant of tournament.tournamentParticipants) {
    if (participant.esportsTeamId && participant.player?.id) {
      playerByTeamId.set(participant.esportsTeamId, participant.player);
    }
  }
  return round.byeTeamIds.flatMap((teamId) => {
    const player = playerByTeamId.get(teamId);
    if (!player?.id) return [];
    const name = names.get(player.id) ?? formatPlayerName(player) ?? 'Unknown player';
    return [{
      tableNumber: 0,
      player1: name,
      player2: '',
      player1Id: player.id,
      score1: null,
      score2: null,
      isBye: true,
      status: round.status,
      outcome: 'bye' as const,
      winner: name,
      winnerId: player.id,
      drawType: null,
      gamesDrawn: 0,
    }];
  });
}

export function mapRoundPairings(
  round: RoundRef,
  tournament: RawTournament,
  names: ReadonlyMap<string, string>,
  trackingSupported: boolean,
): EventPairing[] {
  if (!trackingSupported) return [];
  const matches = round.raw.matches.flatMap((match) => {
    const pairing = mapMatch(match, round.raw, names);
    return pairing ? [pairing] : [];
  });
  return [...matches, ...mapByes(round.raw, tournament, names)];
}

export function mapTournamentToEventDetail(
  tournament: RawTournament,
  organizer: RawOrganizer,
  fetchedAt: string = new Date().toISOString(),
): EventDetail {
  const rounds = flattenRounds(tournament);
  const trackingSupported = isTrackingSupported(tournament, rounds);
  const event = mapTournamentToEvent(tournament, organizer, rounds);
  const currentRound = selectCurrentRound(rounds);
  const standingsRound = trackingSupported && currentRound ? selectStandingsRound(rounds, currentRound) : null;
  const names = playerNameLookup(tournament);
  const finalRound = [...rounds].reverse().find((round) => isFinalized(round.raw) && round.raw.endOfRoundStandings.length > 0) ?? null;
  const registrations = mapRegistrations(tournament, names, finalRound);
  const pairings = currentRound
    ? mapRoundPairings(currentRound, tournament, names, trackingSupported)
    : [];
  const standings = standingsRound && trackingSupported ? mapStandings(standingsRound, tournament, names) : [];

  return {
    event,
    currentRound: currentRound?.summary ?? null,
    registrations,
    pairings,
    standings,
    fetchedAt,
    ...(standingsRound ? {
      standingsRoundNumber: standingsRound.raw.roundNumber,
      standingsRoundId: standingsRound.id,
    } : {}),
  };
}
