import { renameSync, writeFileSync } from 'node:fs';
import type Database from 'better-sqlite3';
import { logger } from './logger.js';

export const HEALTH_HEARTBEAT_PATH = '/tmp/riftbot-health';
export const HEALTH_HEARTBEAT_INTERVAL_MS = 30_000;

export function writeHeartbeat(
  db: Database.Database,
  filePath: string = HEALTH_HEARTBEAT_PATH,
): boolean {
  try {
    db.prepare('SELECT 1').get();
    const tmpPath = `${filePath}.tmp`;
    writeFileSync(tmpPath, `${new Date().toISOString()}\n`, 'utf8');
    renameSync(tmpPath, filePath);
    return true;
  } catch (error) {
    logger.error('[health] heartbeat check failed', { error: String(error) });
    return false;
  }
}

export function startHealthHeartbeat(
  db: Database.Database,
  intervalMs: number = HEALTH_HEARTBEAT_INTERVAL_MS,
  filePath: string = HEALTH_HEARTBEAT_PATH,
): () => void {
  writeHeartbeat(db, filePath);
  const timer = setInterval(() => {
    writeHeartbeat(db, filePath);
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
