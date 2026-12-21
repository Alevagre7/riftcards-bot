import { statSync } from 'node:fs';
import { HEALTH_HEARTBEAT_PATH } from './utils/health-heartbeat.js';

const MAX_HEARTBEAT_AGE_MS = 120_000;

export function isHeartbeatFresh(
  filePath: string = HEALTH_HEARTBEAT_PATH,
  maxAgeMs: number = MAX_HEARTBEAT_AGE_MS,
  nowMs: number = Date.now(),
): boolean {
  try {
    const stat = statSync(filePath);
    return nowMs - stat.mtimeMs < maxAgeMs;
  } catch {
    return false;
  }
}

const isEntrypoint = process.argv[1]?.endsWith('healthcheck.js') || process.argv[1]?.endsWith('healthcheck.ts');
if (isEntrypoint) {
  process.exit(isHeartbeatFresh() ? 0 : 1);
}
