import type { EventLocation, IEventRepository } from '../../../core/ports/event-repository.js';
import type { IEventListingRepository } from '../../../core/ports/event-listing-repository.js';
import type { IUserSettingsRepository } from '../../../core/ports/user-settings-repository.js';
import type { IEventWatchManager } from '../../services/event-watch-manager.js';
import type { IEventNavigationContext } from '../../state/event-navigation-context.js';

export interface EventActionDeps {
  eventRepository: IEventRepository;
  eventListingRepository: IEventListingRepository;
  watchManager: IEventWatchManager;
  userSettingsRepository: IUserSettingsRepository;
  eventNavigationContext: IEventNavigationContext;
  defaultLocation: EventLocation;
  daysAhead: number;
  adminTelegramIds: number[];
}
