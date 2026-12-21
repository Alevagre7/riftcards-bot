import { describe, expect, it } from 'vitest';
import { BoundedTtlMap } from './bounded-ttl-map.js';

describe('BoundedTtlMap', () => {
  it('expires entries based on TTL and prunes on write', () => {
    let now = 1_000;
    const map = new BoundedTtlMap<string, number>({
      maxSize: 3,
      defaultTtlMs: 100,
      clock: () => now,
    });

    map.set('a', 1);
    map.set('b', 2);
    expect(map.get('a')).toBe(1);

    now += 100;
    expect(map.get('a')).toBeUndefined();

    // Writing prunes expired 'b' before checking capacity.
    map.set('c', 3);
    expect(map.size).toBe(1);
    expect(map.get('c')).toBe(3);
  });

  it('evicts the oldest entry when maxSize is reached', () => {
    const map = new BoundedTtlMap<string, number>({
      maxSize: 2,
      defaultTtlMs: 1_000,
      clock: () => 0,
    });

    map.set('a', 1);
    map.set('b', 2);
    map.set('c', 3);

    expect(map.size).toBe(2);
    expect(map.get('a')).toBeUndefined();
    expect(map.get('b')).toBe(2);
    expect(map.get('c')).toBe(3);
  });

  it('supports per-entry TTL overrides', () => {
    let now = 0;
    const map = new BoundedTtlMap<string, string>({
      maxSize: 5,
      defaultTtlMs: 1_000,
      clock: () => now,
    });

    map.set('short', 'x', 50);
    map.set('long', 'y', 500);
    now = 100;

    expect(map.get('short')).toBeUndefined();
    expect(map.get('long')).toBe('y');
  });
});
