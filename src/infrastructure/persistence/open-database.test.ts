import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from './open-database.js';

function readMigration(name: string): string {
  return readFileSync(fileURLToPath(new URL(`./migrations/${name}`, import.meta.url)), 'utf8');
}

describe('openDatabase migrations', () => {
  it('applies the full 001→008 migration chain cleanly on an in-memory database', () => {
    const db = openDatabase(':memory:');
    try {
      const applied = (db.prepare('SELECT name FROM schema_migrations ORDER BY name').all() as Array<{ name: string }>)
        .map((r) => r.name);
      expect(applied).toEqual([
        '001_init.sql',
        '002_nexus_username.sql',
        '004_event_watches.sql',
        '005_event_watch_health.sql',
        '006_event_watch_provider_ids.sql',
        '007_mytable_store.sql',
        '008_multi_event_watch.sql',
      ]);

      const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>)
        .map((r) => r.name);
      expect(tables).toEqual(expect.arrayContaining([
        'user_locations',
        'user_nexus_usernames',
        'user_event_watches',
        'user_mytable_stores',
      ]));
    } finally {
      db.close();
    }
  });

  it('preserves live rows across 008_multi_event_watch.sql and is idempotent on reopen', () => {
    const dir = mkdtempSync(join(tmpdir(), 'riftbot-mig-'));
    const dbPath = join(dir, 'nested', 'test.db');
    try {
      // Simulate a pre-008 database at migration 007 with a live watch row.
      mkdirSync(join(dir, 'nested'), { recursive: true });
      const seed = new Database(dbPath);
      seed.exec(`
        CREATE TABLE schema_migrations (
          name       TEXT PRIMARY KEY,
          applied_at TEXT NOT NULL
        );
      `);
      for (const name of [
        '001_init.sql',
        '002_nexus_username.sql',
        '004_event_watches.sql',
        '005_event_watch_health.sql',
        '006_event_watch_provider_ids.sql',
        '007_mytable_store.sql',
      ]) {
        seed.exec(readMigration(name));
        seed.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run(name, '2026-12-01T00:00:00Z');
      }
      seed.prepare(`
        INSERT INTO user_event_watches (
          telegram_id, event_id, event_id_kind, event_name, event_username,
          revision, registration_id, registration_id_kind, has_observed_pairing,
          last_seen_round, last_seen_round_id, last_seen_round_id_kind,
          last_seen_table, last_seen_opponent, last_seen_result,
          created_at, updated_at, last_checked_at, consecutive_failures, consecutive_missing
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        101, '12345', 'riot', 'Regional', 'Alice#EUW',
        'rev-existing', 'uuid-1', 'string', 1,
        3, 'round-3', 'string',
        5, 'Bob#EUW', 'win',
        '2026-12-20T10:00:00Z', '2026-12-20T12:00:00Z', '2026-12-20T12:01:00Z', 1, 0,
      );
      seed.close();

      // Upgrade via openDatabase (creates 008).
      const upgraded = openDatabase(dbPath);
      const rows = upgraded.prepare('SELECT * FROM user_event_watches').all() as Array<Record<string, unknown>>;
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        telegram_id: 101,
        event_id: '12345',
        event_id_kind: 'riot',
        event_name: 'Regional',
        event_username: 'Alice#EUW',
        revision: 'rev-existing',
        registration_id: 'uuid-1',
        registration_id_kind: 'string',
        has_observed_pairing: 1,
        last_seen_round: 3,
        last_seen_round_id: 'round-3',
        last_seen_table: 5,
        last_seen_opponent: 'Bob#EUW',
        last_seen_result: 'win',
        consecutive_failures: 1,
      });

      // Verify a second watch on a different event for the same user now succeeds.
      upgraded.prepare(`
        INSERT INTO user_event_watches (
          revision, telegram_id, event_id, event_id_kind, event_name, event_username,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run('rev-second', 101, '67890', 'riot', 'Local', 'Alice#EUW', '2026-12-21T00:00:00Z', '2026-12-21T00:00:00Z');
      expect((upgraded.prepare('SELECT COUNT(*) AS n FROM user_event_watches').get() as { n: number }).n).toBe(2);

      // Verify duplicate (telegram_id, event_id_kind, event_id) is rejected.
      expect(() => {
        upgraded.prepare(`
          INSERT INTO user_event_watches (
            revision, telegram_id, event_id, event_id_kind, event_name, event_username,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run('rev-dup', 101, '12345', 'riot', 'Regional', 'Other', '2026-12-21T00:00:00Z', '2026-12-21T00:00:00Z');
      }).toThrow();
      upgraded.close();

      // Reopen is idempotent.
      const reopened = openDatabase(dbPath);
      expect((reopened.prepare('SELECT COUNT(*) AS n FROM user_event_watches').get() as { n: number }).n).toBe(2);
      reopened.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
