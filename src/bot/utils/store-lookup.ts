import type { Event } from '../../core/entities/event.js';
import { MytableLookupError } from '../../core/errors/index.js';
import type { NexusTableStoreLookup } from '../../core/ports/nexus-table-repository.js';

const UUID_RE = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

export function isValidTimezone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

export function canSaveEventStore(event: Event): boolean {
  return (
    UUID_RE.test(String(event.store.id)) &&
    Number.isFinite(event.store.latitude) &&
    Number.isFinite(event.store.longitude)
  );
}

export function storeLookupFromEvent(
  event: Event,
  requestedTimezone?: string,
): NexusTableStoreLookup {
  const organizerId = String(event.store.id);
  if (!UUID_RE.test(organizerId)) {
    throw new MytableLookupError(
      'This official event did not include a Riot organizer ID, so it cannot be saved as a /mytable store.',
    );
  }
  if (!Number.isFinite(event.store.latitude) || !Number.isFinite(event.store.longitude)) {
    throw new MytableLookupError(
      'This official event did not include store coordinates, so it cannot be saved for /mytable.',
    );
  }

  const timezone = requestedTimezone ?? event.store.timezone ?? event.timezone ?? 'UTC';
  if (!isValidTimezone(timezone)) {
    throw new MytableLookupError(
      `"${timezone}" is not a valid IANA timezone. Example: Europe/Madrid.`,
    );
  }
  return {
    organizerId,
    name: event.store.name,
    latitude: event.store.latitude,
    longitude: event.store.longitude,
    timezone,
  };
}
