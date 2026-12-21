import { mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { writeHeartbeat } from './utils/health-heartbeat.js';
import { isHeartbeatFresh } from './healthcheck.js';

describe('health heartbeat', () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('writes a fresh heartbeat after verifying SQLite and detects staleness', () => {
    const dir = mkdtempSync(join(tmpdir(), 'riftbot-health-test-'));
    dirs.push(dir);
    const filePath = join(dir, 'heartbeat');
    const db = new Database(':memory:');

    expect(writeHeartbeat(db, filePath)).toBe(true);
    expect(isHeartbeatFresh(filePath, 120_000)).toBe(true);

    const staleTime = new Date(Date.now() - 180_000);
    utimesSync(filePath, staleTime, staleTime);
    expect(isHeartbeatFresh(filePath, 120_000)).toBe(false);

    db.close();
    expect(writeHeartbeat(db, filePath)).toBe(false);
  });
});
