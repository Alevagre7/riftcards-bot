// BoundedTtlMap provides an in-memory map with a maximum capacity and
// per-entry TTL expiration. Expired entries are pruned on write (and on
// demand via `prune()`), and when capacity is reached the least-recently
// written/inserted entry is evicted so long-running processes stay bounded.

export interface BoundedTtlMapOptions {
  readonly maxSize: number;
  readonly defaultTtlMs?: number;
  readonly clock?: () => number;
}

interface Entry<V> {
  readonly value: V;
  readonly expiresAt: number;
}

export class BoundedTtlMap<K, V> {
  private readonly entries = new Map<K, Entry<V>>();
  private readonly maxSize: number;
  private readonly defaultTtlMs: number | undefined;
  private readonly clock: () => number;

  constructor(options: BoundedTtlMapOptions) {
    if (!Number.isInteger(options.maxSize) || options.maxSize <= 0) {
      throw new Error('BoundedTtlMap maxSize must be a positive integer');
    }
    this.maxSize = options.maxSize;
    this.defaultTtlMs = options.defaultTtlMs;
    this.clock = options.clock ?? Date.now;
  }

  get size(): number {
    return this.entries.size;
  }

  get(key: K): V | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (this.clock() >= entry.expiresAt) {
      this.entries.delete(key);
      return undefined;
    }
    return entry.value;
  }

  has(key: K): boolean {
    return this.get(key) !== undefined;
  }

  set(key: K, value: V, ttlMs?: number): void {
    const ttl = ttlMs ?? this.defaultTtlMs;
    if (ttl === undefined) {
      throw new Error('BoundedTtlMap requires either defaultTtlMs or per-call ttlMs');
    }
    this.prune();
    // Re-insert so the key moves to the newest position in insertion order.
    if (this.entries.has(key)) {
      this.entries.delete(key);
    }
    while (this.entries.size >= this.maxSize) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    this.entries.set(key, { value, expiresAt: this.clock() + ttl });
  }

  delete(key: K): boolean {
    return this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  prune(): number {
    const now = this.clock();
    let removed = 0;
    for (const [key, entry] of this.entries) {
      if (now >= entry.expiresAt) {
        this.entries.delete(key);
        removed++;
      }
    }
    return removed;
  }
}
