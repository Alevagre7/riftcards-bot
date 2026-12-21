import { Context } from 'telegraf';
import type { EventId } from '../../../core/entities/event-id.js';
import { MytableLookupError } from '../../../core/errors/index.js';
import { resolveEventLocation } from '../../commands/events.js';
import { storeLookupFromEvent } from '../../utils/store-lookup.js';
import type { EventActionDeps } from './types.js';

export async function handleSetMytableStore(
  ctx: Context,
  deps: EventActionDeps,
  eventId: EventId,
): Promise<void> {
  if (ctx.chat?.type !== 'private') {
    await ctx.reply('Store selection is available in a private chat with me.');
    return;
  }
  const userId = ctx.from?.id;
  if (userId == null) {
    await ctx.reply('Could not identify your account.');
    return;
  }

  const location = await resolveEventLocation(userId, deps);
  const detail = await deps.eventRepository.getEventDetail(eventId, location);
  if (!detail) {
    await ctx.reply('Event not found.');
    return;
  }

  try {
    const store = storeLookupFromEvent(detail.event);
    await deps.userSettingsRepository.setMytableStore(userId, store);
    await ctx.reply(
      `Saved ${store.name} as your /mytable store. Store-day lookups use ${store.timezone}.`,
    );
  } catch (error) {
    if (error instanceof MytableLookupError) {
      await ctx.reply(error.message);
      return;
    }
    throw error;
  }
}
