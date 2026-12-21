import { describe, expect, it } from 'vitest';
import { eventTimezone } from './event-timezone.js';

describe('eventTimezone', () => {
  it('resolves known coordinates to valid IANA timezones', () => {
    expect(eventTimezone(37.39, -5.99)).toBe('Europe/Madrid');
    expect(eventTimezone(40.7128, -74.006)).toBe('America/New_York');
  });

  it('falls back to UTC on invalid coordinates', () => {
    expect(eventTimezone(Number.NaN, 0)).toBe('UTC');
    expect(eventTimezone(999, 999)).toBe('UTC');
  });
});
