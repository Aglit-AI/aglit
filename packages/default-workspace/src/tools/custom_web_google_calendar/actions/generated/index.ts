import type { GeneratedActionHandler } from './types';
import { runViewCalendarAction } from './view-calendar';
import { runViewDayAction } from './view-day';
import { runViewWeekAction } from './view-week';
import { runViewMonthAction } from './view-month';
import { runSearchEventsAction } from './search-events';
import { runCreateEventAction } from './create-event';
import { runSwitchAccountAction } from './switch-account';

export const GENERATED_ACTION_IDS = [
  'view_calendar',
  'view_day',
  'view_week',
  'view_month',
  'search_events',
  'create_event',
  'switch_account',
] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  view_calendar: runViewCalendarAction,
  view_day: runViewDayAction,
  view_week: runViewWeekAction,
  view_month: runViewMonthAction,
  search_events: runSearchEventsAction,
  create_event: runCreateEventAction,
  switch_account: runSwitchAccountAction,
};
