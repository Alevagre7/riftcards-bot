// setup-flow: bounded, ephemeral in-memory state for interactive setup flows.
//
// Flows expire automatically via BoundedTtlMap and are abandoned on restart;
// durable preferences live in SQLite (see IUserSettingsRepository / ADR-0006).

import { BoundedTtlMap } from '../../utils/bounded-ttl-map.js';

const DEFAULT_TTL_MS = 5 * 60 * 1000;
const DEFAULT_MAX_SIZE = 1000;

export type FlowKind = 'events-set-location' | 'mytable-set-username';

export interface SetupFlowOptions {
  readonly ttlMs?: number;
  readonly maxSize?: number;
  readonly clock?: () => number;
}

export class SetupFlow {
  private readonly pending: BoundedTtlMap<number, FlowKind>;
  private readonly defaultTtlMs: number;

  constructor(options: SetupFlowOptions = {}) {
    this.defaultTtlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.pending = new BoundedTtlMap<number, FlowKind>({
      maxSize: options.maxSize ?? DEFAULT_MAX_SIZE,
      defaultTtlMs: this.defaultTtlMs,
      ...(options.clock ? { clock: options.clock } : {}),
    });
  }

  start(telegramId: number, kind: FlowKind, ttlMs: number = this.defaultTtlMs): void {
    this.pending.set(telegramId, kind, ttlMs);
  }

  peek(telegramId: number): FlowKind | null {
    return this.pending.get(telegramId) ?? null;
  }

  // consume returns the flow kind if `telegramId` has a live pending flow,
  // and clears it (one-shot). Returns null if absent or expired.
  consume(telegramId: number): FlowKind | null {
    const kind = this.pending.get(telegramId);
    if (!kind) return null;
    this.pending.delete(telegramId);
    return kind;
  }

  // cancel removes any pending flow for a user (e.g. on /events clear).
  cancel(telegramId: number): void {
    this.pending.delete(telegramId);
  }

  prune(): number {
    return this.pending.prune();
  }
}

export function createSetupFlow(options: SetupFlowOptions = {}): SetupFlow {
  return new SetupFlow(options);
}
