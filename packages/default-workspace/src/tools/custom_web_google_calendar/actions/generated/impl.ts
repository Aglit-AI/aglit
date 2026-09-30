import {
  accountChooserUrl,
  buildFailureResult,
  normalizeAccountIndex,
  parseWaitMs,
  readString,
  readStringArray,
  resolveNavigationOverrides,
  resolveTargetFromInput,
  runSimpleNavigation,
} from './runtime';
import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const APP_ID = 'google_calendar';

const buildCalendarUrl = (accountIndex: number, view?: 'day' | 'week' | 'month'): string => {
  if (!view) return `https://calendar.google.com/calendar/u/${accountIndex}/r`;
  return `https://calendar.google.com/calendar/u/${accountIndex}/r/${view}`;
};

const buildSearchUrl = (accountIndex: number, query: string): string =>
  `${buildCalendarUrl(accountIndex)}?q=${encodeURIComponent(query)}`;

const buildTemplateUrl = (
  accountIndex: number,
  title: string | undefined,
  description: string | undefined,
  guests: string[]
): string => {
  const url = new URL('https://calendar.google.com/calendar/render');
  url.searchParams.set('action', 'TEMPLATE');
  url.searchParams.set('authuser', String(accountIndex));
  if (title) url.searchParams.set('text', title);
  if (description) url.searchParams.set('details', description);
  if (guests.length > 0) url.searchParams.set('add', guests.join(','));
  return url.toString();
};

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const runtime = { runTool, sleep, unwrapToolResult };
  let target = resolveTargetFromInput(context.input);
  const reasonPrefix = `${context.toolId}:${context.action}`;
  const waitMs = parseWaitMs(context.input, 900, 10_000);
  const navOverrides = resolveNavigationOverrides(context.input);
  const accountIndex = normalizeAccountIndex(context.input);

  const navigate = async (url: string, data?: Record<string, unknown>) => {
    const step = await runSimpleNavigation(
      context,
      runtime,
      target,
      APP_ID,
      url,
      reasonPrefix,
      navOverrides,
      waitMs,
      data
    );
    target = step.target;
    return step.result;
  };

  if (context.action === 'view_calendar') {
    return await navigate(buildCalendarUrl(accountIndex), { accountIndex });
  }

  if (context.action === 'view_day') {
    return await navigate(buildCalendarUrl(accountIndex, 'day'), { accountIndex, view: 'day' });
  }

  if (context.action === 'view_week') {
    return await navigate(buildCalendarUrl(accountIndex, 'week'), { accountIndex, view: 'week' });
  }

  if (context.action === 'view_month') {
    return await navigate(buildCalendarUrl(accountIndex, 'month'), { accountIndex, view: 'month' });
  }

  if (context.action === 'search_events') {
    const query = readString(context.input, ['query']);
    if (!query) {
      return buildFailureResult(
        context,
        APP_ID,
        target,
        'query is required for search_events action.'
      );
    }
    return await navigate(buildSearchUrl(accountIndex, query), {
      accountIndex,
      query,
    });
  }

  if (context.action === 'create_event') {
    const title = readString(context.input, ['title', 'eventTitle']);
    const description = readString(context.input, ['description', 'notes']);
    const guests = readStringArray(
      context.input,
      ['guestEmails', 'guests'],
      ['guestEmail', 'guest', 'to', 'guestsCsv', 'guestEmailsCsv']
    );

    return await navigate(buildTemplateUrl(accountIndex, title, description, guests), {
      accountIndex,
      title,
      description,
      guestCount: guests.length,
      guests,
      saveEvent: context.input.saveEvent === true,
      sendInvites: context.input.sendInvites === true,
    });
  }

  if (context.action === 'switch_account') {
    return await navigate(accountChooserUrl(buildCalendarUrl(accountIndex)), {
      accountIndex,
    });
  }

  return buildFailureResult(context, APP_ID, target, `Unsupported action "${context.action}".`);
};
