import { describe, expect, it } from 'vitest';
import { formatRelative } from './format-relative.js';

describe('formatRelative', () => {
  const now = new Date('2026-10-17T12:00:00Z');

  it('clamps future timestamps to 0s ago', () => {
    expect(formatRelative('2026-10-17T12:00:30Z', now)).toBe('0s ago');
  });

  it('formats seconds, minutes, hours, and days', () => {
    expect(formatRelative('2026-10-17T11:59:15Z', now)).toBe('45s ago');
    expect(formatRelative('2026-10-17T11:55:00Z', now)).toBe('5m ago');
    expect(formatRelative('2026-10-17T09:00:00Z', now)).toBe('3h ago');
    expect(formatRelative('2026-10-15T12:00:00Z', now)).toBe('2d ago');
  });

  it('uses the empty label for null or invalid timestamps', () => {
    expect(formatRelative(null, now)).toBe('—');
    expect(formatRelative(null, now, 'never')).toBe('never');
    expect(formatRelative('not-a-date', now, 'never')).toBe('never');
  });
});
