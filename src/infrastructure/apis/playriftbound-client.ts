// PlayRiftboundClient — deep GraphQL transport module for Riot's public
// PlayRiftbound events endpoint. Owns Zod wire schemas, persisted-query
// discovery/hash recovery, in-flight request deduplication, and bounded
// 30-second TTL caching.

import { z } from 'zod';
import { ApiResponseError, ApiTimeoutError } from '../../core/errors/index.js';
import { DomainError } from '../../core/errors/base-error.js';
import { fetchWithRetry } from '../../utils/api-client.js';
import { BoundedTtlMap } from '../../utils/bounded-ttl-map.js';

export const DEFAULT_PLAYRIFTBOUND_BASE_URL = 'https://events.playriftbound.com';
const API_PATH = '/api/gql';
const CLIENT_NAME = 'Esports Web';
const CLIENT_VERSION = 'b3891f6';
const SEARCH_PAGE_SIZE = 20;
const MAX_SEARCH_PAGES = 50;
const MAX_DISCOVERY_BUNDLES = 40;
const CACHE_TTL_MS = 30_000;
const MAX_CACHE_SIZE = 100;

export type OperationName =
  | 'CompeteTournamentSearch'
  | 'GetCompeteTournamentForRiftboundPlayer'
  | 'OrganizerSummary';

const INITIAL_HASHES: Readonly<Record<OperationName, string>> = {
  CompeteTournamentSearch: '7791f530b0e27f81a3ef1c8571099cb6a96e0bfb9fadd4ff66bfd4929a323e86',
  GetCompeteTournamentForRiftboundPlayer: 'e56d6d93e4f8fa287557521535544350e5cc9baafd78ba69f9f592873b090e57',
  OrganizerSummary: '9142e18241bb86a3b4c2692d899b31aaf61d11065ca8a259191aa9cc0a06ed57',
};

const GraphqlErrorSchema = z.object({
  message: z.string().optional(),
  extensions: z.object({ code: z.string().optional() }).passthrough().optional(),
}).passthrough();

const GraphqlEnvelopeSchema = z.object({
  data: z.unknown().optional(),
  errors: z.array(GraphqlErrorSchema).optional(),
}).passthrough();

const PlayerSchema = z.object({
  id: z.uuid().transform((value) => value.toLowerCase()).nullable(),
  displayName: z.string().nullable(),
  tagLine: z.string().nullable().optional(),
}).passthrough();

const RegistrantPlayerSchema = PlayerSchema.extend({ tagLine: z.string().nullable() });

const SearchRegistrantCountSchema = z.object({
  status: z.string(),
  count: z.number().int().nonnegative(),
}).passthrough();

const SearchTournamentSchema = z.object({
  id: z.string().regex(/^\d+$/),
  name: z.string(),
  startsAt: z.string(),
  pricing: z.string().nullable(),
  entryFee: z.object({ currency: z.string(), minorUnits: z.number() }).nullable(),
  registrantCounts: z.array(SearchRegistrantCountSchema),
  config: z.object({
    tournamentType: z.string().nullable(),
    format: z.string().nullable(),
    playerFormat: z.string().nullable(),
    participantCapacity: z.number().int().nullable(),
  }).nullable(),
}).passthrough();

const SearchAddressSchema = z.object({
  city: z.string().nullable(),
  adminArea1: z.string().nullable(),
  formattedAddress: z.string().nullable(),
  latitude: z.number().nullable(),
  longitude: z.number().nullable(),
}).passthrough().nullable();

const SearchOrganizerSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  physicalAddress: SearchAddressSchema,
}).passthrough();

export const SearchNodeSchema = z.object({
  __typename: z.string(),
  distanceMeters: z.number().nonnegative(),
  organizer: SearchOrganizerSchema,
  tournament: SearchTournamentSchema,
}).passthrough();

const SearchDataSchema = z.object({
  competeTournamentSearch: z.object({
    edges: z.array(z.object({
      cursor: z.string().nullable(),
      node: SearchNodeSchema,
    }).passthrough()),
    pageInfo: z.object({
      endCursor: z.string().nullable(),
      hasNextPage: z.boolean(),
    }).passthrough(),
  }).passthrough(),
}).passthrough();

const RegistrantSchema = z.object({
  id: z.string().min(1),
  player: RegistrantPlayerSchema.nullable(),
  status: z.string(),
  team: z.object({ id: z.string().min(1) }).passthrough().nullable(),
  waitlistPosition: z.number().int().nullable(),
}).passthrough();

const ParticipantSchema = z.object({
  id: z.string().min(1),
  esportsTeamId: z.string().min(1).nullable(),
  player: PlayerSchema.nullable(),
  status: z.string(),
}).passthrough();

const TeamOutcomeSchema = z.object({
  esportsTeamId: z.string().min(1),
  outcome: z.string(),
}).passthrough();

const TeamSchema = z.object({
  esportsTeamId: z.string().min(1).nullable(),
  players: z.array(PlayerSchema).nullable(),
}).passthrough();

const GameSchema = z.object({
  number: z.number().int(),
  teamOutcomes: z.array(TeamOutcomeSchema).nullable(),
}).passthrough();

const MatchSchema = z.object({
  esportsMatchId: z.string().min(1),
  tableNumber: z.number().int().nullable(),
  status: z.string(),
  games: z.array(GameSchema),
  teamOutcomes: z.array(TeamOutcomeSchema).nullable(),
  teams: z.array(TeamSchema).nullable(),
}).passthrough();

const PercentageSchema = z.union([z.number(), z.string()])
  .transform((value) => Number(value))
  .refine(Number.isFinite, 'percentage must be finite');

const StandingSchema = z.object({
  esportsTeamId: z.string().min(1),
  rank: z.number().int(),
  matchPoints: z.number(),
  matchWins: z.number().int(),
  matchLosses: z.number().int(),
  matchDraws: z.number().int(),
  opponentMatchWinPercentage: PercentageSchema,
  gameWinPercentage: PercentageSchema,
  opponentGameWinPercentage: PercentageSchema,
}).passthrough();

const RoundSchema = z.object({
  roundNumber: z.number().int().positive(),
  status: z.string(),
  byeTeamIds: z.array(z.string().min(1)),
  matches: z.array(MatchSchema),
  endOfRoundStandings: z.array(StandingSchema).nullable().transform((rows) => rows ?? []),
}).passthrough();

const SectionSchema = z.object({
  esportsSectionId: z.string().min(1),
  rounds: z.array(RoundSchema),
}).passthrough();

const StageSchema = z.object({
  esportsStageId: z.string().min(1),
  name: z.string().nullable(),
  sections: z.array(SectionSchema),
}).passthrough();

export const TournamentSchema = z.object({
  id: z.string().regex(/^\d+$/),
  name: z.string(),
  description: z.string().nullable(),
  startsAt: z.string(),
  endsAt: z.string().nullable(),
  organizerId: z.string().min(1),
  pricing: z.string().nullable(),
  entryFee: z.object({ currency: z.string(), minorUnits: z.number() }).nullable(),
  registrationPolicy: z.string().nullable(),
  visibility: z.string().nullable(),
  registrantCounts: z.array(SearchRegistrantCountSchema),
  config: z.object({
    format: z.string().nullable(),
    playerFormat: z.string().nullable(),
    participantCapacity: z.number().int().nullable(),
    roundCount: z.number().int().nullable(),
    tournamentType: z.string().nullable(),
  }).nullable(),
  stages: z.array(StageSchema),
  tournamentParticipants: z.array(ParticipantSchema),
  tournamentRegistrants: z.array(RegistrantSchema),
}).passthrough();

const TournamentDataSchema = z.object({
  competeTournaments: z.array(TournamentSchema),
}).passthrough();

const OrganizerDataSchema = z.object({
  organizerSummary: z.object({
    id: z.string().min(1),
    name: z.string(),
    physicalAddress: z.object({
      formattedAddress: z.string().nullable(),
      latitude: z.number().nullable(),
      longitude: z.number().nullable(),
    }).passthrough().nullable(),
  }).passthrough().nullable(),
}).passthrough();

export type RawSearchNode = z.infer<typeof SearchNodeSchema>;
export type RawTournament = z.infer<typeof TournamentSchema>;
export type RawStage = z.infer<typeof StageSchema>;
export type RawSection = z.infer<typeof SectionSchema>;
export type RawRound = z.infer<typeof RoundSchema>;
export type RawMatch = z.infer<typeof MatchSchema>;
export type RawPlayer = z.infer<typeof PlayerSchema>;
export type RawParticipant = z.infer<typeof ParticipantSchema>;
export type RawStanding = z.infer<typeof StandingSchema>;
export type RawOrganizer = NonNullable<z.infer<typeof OrganizerDataSchema>['organizerSummary']>;

export interface PlayRiftboundClientOptions {
  readonly baseUrl?: string;
  readonly timeoutMs: number;
  readonly retryAttempts: number;
}

export interface SearchCoords {
  readonly latitude: number;
  readonly longitude: number;
  readonly distanceMeters: number;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getGraphqlErrorCode(error: z.infer<typeof GraphqlErrorSchema>): string {
  return error.extensions?.code?.toUpperCase() ?? '';
}

function isPersistedHashError(errors: readonly z.infer<typeof GraphqlErrorSchema>[]): boolean {
  return errors.some((error) => {
    const code = getGraphqlErrorCode(error);
    const message = error.message?.toUpperCase() ?? '';
    return code.includes('PERSISTED_QUERY_NOT_FOUND') ||
      code.includes('PERSISTED_QUERY_NOT_IN_LIST') ||
      message.includes('PERSISTED_QUERY_NOT_FOUND') ||
      message.includes('PERSISTED_QUERY_NOT_IN_LIST');
  });
}

function parseIsoTime(value: string, field: string): number {
  const parsed = new Date(value).getTime();
  if (!Number.isFinite(parsed)) {
    throw new ApiResponseError('PlayRiftbound', 502, `Invalid ${field} timestamp.`);
  }
  return parsed;
}

function findPersistedHash(source: string, operationName: string): string | null {
  const normalized = source.replace(/\\\//g, '/').replace(/\\+"/g, '"');
  const operation = escapeRegExp(operationName);
  const patterns = [
    new RegExp(`"id"\\s*:\\s*"([a-f0-9]{64})"\\s*,\\s*"name"\\s*:\\s*"${operation}"`),
    new RegExp(`id\\?"?\\s*:\\s*\\?"([a-f0-9]{64})\\?"?\\s*,\\s*name\\?"?\\s*:\\s*\\?"${operation}\\?"?`),
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(normalized);
    if (match?.[1]) return match[1];
  }
  return null;
}

function extractBundleUrls(source: string, baseUrl: string): string[] {
  const normalized = source.replace(/\\\//g, '/');
  const found = normalized.match(/(?:https?:\/\/[^"'\\\s]+)?\/_next\/static\/chunks\/[^"'\\\s]+?\.js(?:\?[^"'\\\s]*)?/g) ?? [];
  const loaderRelative = [...normalized.matchAll(/(?:^|[\s"'`(])(?:\.\/)?static\/chunks\/([^"'`\\\s)]+?\.js)(?:\?[^"'`\\\s)]*)?/g)]
    .map((match) => `/_next/static/chunks/${match[1]}`);
  const output = new Set<string>();
  const origin = new URL(baseUrl).origin;
  for (const candidate of [...found, ...loaderRelative]) {
    try {
      const url = new URL(candidate, origin);
      if (url.origin === origin && url.pathname.startsWith('/_next/static/chunks/') && url.pathname.endsWith('.js')) {
        output.add(url.toString());
      }
    } catch {
      // Ignore malformed bundle references from the public page.
    }
  }
  return [...output];
}

async function readLimitedText(response: Response, maxBytes: number): Promise<string> {
  const body = response.body;
  if (!body) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      throw new ApiResponseError('PlayRiftbound', 502, 'Public discovery response exceeded the size limit.');
    }
    return text;
  }

  const reader = body.getReader();
  const decoder = new TextDecoder();
  let byteCount = 0;
  let text = '';
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      byteCount += chunk.value.byteLength;
      if (byteCount > maxBytes) {
        await reader.cancel();
        throw new ApiResponseError('PlayRiftbound', 502, 'Public discovery response exceeded the size limit.');
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    text += decoder.decode();
    return text;
  } finally {
    reader.releaseLock();
  }
}

export class PlayRiftboundClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly retryAttempts: number;
  private readonly hashes: Record<OperationName, string>;
  private readonly hashRecoveryRequests = new Map<OperationName, Promise<string>>();
  private readonly tournamentCache = new BoundedTtlMap<string, RawTournament | null>({
    maxSize: MAX_CACHE_SIZE,
    defaultTtlMs: CACHE_TTL_MS,
  });
  private readonly organizerCache = new BoundedTtlMap<string, RawOrganizer>({
    maxSize: MAX_CACHE_SIZE,
    defaultTtlMs: CACHE_TTL_MS,
  });
  private readonly tournamentRequests = new Map<string, Promise<RawTournament | null>>();
  private readonly organizerRequests = new Map<string, Promise<RawOrganizer>>();

  constructor(options: PlayRiftboundClientOptions) {
    this.baseUrl = new URL(options.baseUrl ?? DEFAULT_PLAYRIFTBOUND_BASE_URL).origin;
    this.timeoutMs = options.timeoutMs;
    this.retryAttempts = options.retryAttempts;
    this.hashes = { ...INITIAL_HASHES };
  }

  async searchTournaments(
    startAfter: Date,
    startBefore: Date,
    coords: SearchCoords,
  ): Promise<RawSearchNode[]> {
    const allNodes: RawSearchNode[] = [];
    const seenCursors = new Set<string>();
    let after: string | null = null;
    let pageCount = 0;
    let hasMorePages = false;
    let previousStart = Number.NEGATIVE_INFINITY;
    let reachedUpperBound = false;
    const startUpper = startBefore.getTime();

    while (pageCount < MAX_SEARCH_PAGES) {
      const variables: Record<string, unknown> = {
        sport: 'rb',
        first: SEARCH_PAGE_SIZE,
        filter: {
          rb: {
            coords: { latitude: coords.latitude, longitude: coords.longitude },
            startDate: startAfter.toISOString(),
            distanceMeters: coords.distanceMeters,
          },
        },
        sortBy: { rb: 'DATE' },
      };
      if (after != null) variables.after = after;

      const data = await this.graphqlData('CompeteTournamentSearch', variables);
      const parsed = this.parse(SearchDataSchema, data, 'CompeteTournamentSearch');
      const connection = parsed.competeTournamentSearch;
      for (const edge of connection.edges) {
        const start = parseIsoTime(edge.node.tournament.startsAt, 'start');
        if (start < previousStart) {
          throw new ApiResponseError('PlayRiftbound', 502, 'Search results were not ordered by event start time.');
        }
        previousStart = start;
        allNodes.push(edge.node);
        if (start > startUpper) reachedUpperBound = true;
      }
      pageCount++;
      if (reachedUpperBound) {
        hasMorePages = false;
        break;
      }
      if (!connection.pageInfo.hasNextPage) {
        hasMorePages = false;
        break;
      }

      hasMorePages = true;
      const nextCursor = connection.pageInfo.endCursor;
      if (!nextCursor || seenCursors.has(nextCursor)) {
        throw new ApiResponseError('PlayRiftbound', 502, 'Search pagination returned a missing or repeated cursor.');
      }
      seenCursors.add(nextCursor);
      after = nextCursor;
    }

    if (pageCount === MAX_SEARCH_PAGES && hasMorePages) {
      throw new ApiResponseError('PlayRiftbound', 502, 'Search pagination exceeded the safe page limit.');
    }

    return allNodes;
  }

  async getTournament(rawId: string, fresh = false): Promise<RawTournament | null> {
    if (!fresh) {
      const cached = this.tournamentCache.get(rawId);
      if (cached !== undefined) return cached;
    }
    const requestKey = `${fresh ? 'fresh:' : 'cached:'}${rawId}`;
    const inFlight = this.tournamentRequests.get(requestKey);
    if (inFlight) return inFlight;

    const request = (async () => {
      const data = await this.graphqlData('GetCompeteTournamentForRiftboundPlayer', { tournamentId: rawId });
      const parsed = this.parse(TournamentDataSchema, data, 'GetCompeteTournamentForRiftboundPlayer');
      if (parsed.competeTournaments.length === 0) return null;
      if (parsed.competeTournaments.length !== 1) {
        throw new ApiResponseError('PlayRiftbound', 502, 'Tournament lookup returned an unexpected number of records.');
      }
      const tournament = parsed.competeTournaments[0]!;
      if (tournament.id !== rawId) {
        throw new ApiResponseError('PlayRiftbound', 502, 'Tournament lookup returned a different event ID.');
      }
      return tournament;
    })();
    this.tournamentRequests.set(requestKey, request);
    try {
      const value = await request;
      if (!fresh) {
        this.tournamentCache.set(rawId, value);
      }
      return value;
    } finally {
      this.tournamentRequests.delete(requestKey);
    }
  }

  async getOrganizer(id: string, fresh = false): Promise<RawOrganizer> {
    if (!fresh) {
      const cached = this.organizerCache.get(id);
      if (cached !== undefined) return cached;
    }
    const requestKey = `${fresh ? 'fresh:' : 'cached:'}${id}`;
    const inFlight = this.organizerRequests.get(requestKey);
    if (inFlight) return inFlight;

    const request = (async () => {
      const data = await this.graphqlData('OrganizerSummary', { id });
      const parsed = this.parse(OrganizerDataSchema, data, 'OrganizerSummary');
      const organizer = parsed.organizerSummary;
      if (!organizer) {
        throw new ApiResponseError('PlayRiftbound', 502, 'Organizer summary is missing from the public response.');
      }
      if (organizer.id !== id) {
        throw new ApiResponseError('PlayRiftbound', 502, 'Organizer lookup returned a different organizer ID.');
      }
      return organizer;
    })();
    this.organizerRequests.set(requestKey, request);
    try {
      const value = await request;
      if (!fresh) {
        this.organizerCache.set(id, value);
      }
      return value;
    } finally {
      this.organizerRequests.delete(requestKey);
    }
  }

  private async graphqlData(operationName: OperationName, variables: Record<string, unknown>): Promise<unknown> {
    const hash = this.hashes[operationName];
    const first = await this.postGraphql(operationName, variables, hash);
    if (!first.hashError) return first.data;

    const discoveredHash = this.hashes[operationName] !== hash
      ? this.hashes[operationName]
      : await this.recoverPersistedHash(operationName);
    this.hashes[operationName] = discoveredHash;
    const second = await this.postGraphql(operationName, variables, discoveredHash);
    if (second.hashError) {
      throw new ApiResponseError('PlayRiftbound', 502, `The public persisted query for ${operationName} is no longer accepted.`);
    }
    return second.data;
  }

  private async postGraphql(
    operationName: OperationName,
    variables: Record<string, unknown>,
    hash: string,
  ): Promise<{ readonly data: unknown; readonly hashError: false } | { readonly data: null; readonly hashError: true }> {
    const url = new URL(API_PATH, this.baseUrl).toString();
    let response: Response;
    try {
      response = await fetchWithRetry(url, {
        method: 'POST',
        timeout: this.timeoutMs,
        retries: this.retryAttempts,
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'apollographql-client-name': CLIENT_NAME,
          'apollographql-client-version': CLIENT_VERSION,
        },
        body: JSON.stringify({
          operationName,
          variables,
          extensions: { persistedQuery: { version: 1, sha256Hash: hash } },
        }),
      });
    } catch (error) {
      if (error instanceof DomainError) throw error;
      throw new ApiTimeoutError('PlayRiftbound');
    }

    const json: unknown = await response.json().catch(() => null);
    if (json != null) {
      const envelopeResult = GraphqlEnvelopeSchema.safeParse(json);
      if (envelopeResult.success) {
        const envelope = envelopeResult.data;
        if (envelope.errors?.length) {
          if (isPersistedHashError(envelope.errors)) return { data: null, hashError: true };
          const error = envelope.errors[0];
          const code = error ? getGraphqlErrorCode(error) : '';
          throw new ApiResponseError('PlayRiftbound', response.status || 502, `GraphQL ${code || 'error'}: ${error?.message ?? 'request failed'}`);
        }
        if (!response.ok) throw new ApiResponseError('PlayRiftbound', response.status);
        if (!('data' in envelope)) {
          throw new ApiResponseError('PlayRiftbound', 502, 'GraphQL response did not include data.');
        }
        return { data: envelope.data, hashError: false };
      }
    }

    if (!response.ok) throw new ApiResponseError('PlayRiftbound', response.status);
    throw new ApiResponseError('PlayRiftbound', 502, 'GraphQL response was not valid JSON.');
  }

  private parse<T>(schema: z.ZodType<T>, data: unknown, operationName: string): T {
    const result = schema.safeParse(data);
    if (!result.success) {
      const details = result.error.message.slice(0, 240);
      throw new ApiResponseError('PlayRiftbound', 502, `Invalid ${operationName} response: ${details}`);
    }
    return result.data;
  }

  private async recoverPersistedHash(operationName: OperationName): Promise<string> {
    let request = this.hashRecoveryRequests.get(operationName);
    if (!request) {
      request = this.discoverPersistedHash(operationName);
      this.hashRecoveryRequests.set(operationName, request);
    }
    try {
      return await request;
    } finally {
      if (this.hashRecoveryRequests.get(operationName) === request) {
        this.hashRecoveryRequests.delete(operationName);
      }
    }
  }

  private async discoverPersistedHash(operationName: OperationName): Promise<string> {
    const pageUrl = new URL('/en-US/events/', this.baseUrl).toString();
    const html = await this.getDiscoveryText(pageUrl, 'text/html');
    const seen = new Set<string>();
    let pending = extractBundleUrls(html, this.baseUrl);
    let checked = 0;
    let depth = 0;
    while (pending.length > 0 && checked < MAX_DISCOVERY_BUNDLES && depth < 3) {
      const level = pending.filter((url) => !seen.has(url)).slice(0, MAX_DISCOVERY_BUNDLES - checked);
      if (level.length === 0) break;
      for (const url of level) seen.add(url);
      checked += level.length;
      const next = new Set<string>();
      for (let offset = 0; offset < level.length; offset += 5) {
        const batch = level.slice(offset, offset + 5);
        const results = await Promise.all(batch.map(async (url) => {
          try {
            return { url, body: await this.getDiscoveryText(url, 'application/javascript') };
          } catch {
            return { url, body: null };
          }
        }));
        for (const result of results) {
          if (!result.body) continue;
          const hash = findPersistedHash(result.body, operationName);
          if (hash) {
            for (const name of Object.keys(INITIAL_HASHES) as OperationName[]) {
              const discovered = findPersistedHash(result.body, name);
              if (discovered) this.hashes[name] = discovered;
            }
            return hash;
          }
          for (const nested of extractBundleUrls(result.body, this.baseUrl)) {
            if (!seen.has(nested)) next.add(nested);
          }
        }
      }
      pending = [...next];
      depth++;
    }
    throw new ApiResponseError('PlayRiftbound', 502, `Could not discover the current public query hash for ${operationName}.`);
  }

  private async getDiscoveryText(url: string, accept: string): Promise<string> {
    let response: Response;
    try {
      response = await fetchWithRetry(url, {
        timeout: this.timeoutMs,
        retries: this.retryAttempts,
        headers: { Accept: accept },
      });
    } catch {
      throw new ApiTimeoutError('PlayRiftbound');
    }
    if (!response.ok) throw new ApiResponseError('PlayRiftbound', response.status);
    return readLimitedText(response, accept === 'text/html' ? 2_000_000 : 8_000_000);
  }
}
