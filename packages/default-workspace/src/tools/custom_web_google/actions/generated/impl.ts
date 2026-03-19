import {
  accountChooserUrl,
  buildFailureResult,
  buildSuccessResult,
  normalizeAccountIndex,
  parseWaitMs,
  readPageInfo,
  readString,
  resolveNavigationOverrides,
  resolveTargetFromInput,
  runSimpleNavigation,
  toNonEmptyString,
  typeIntoSelectors,
  clickElementByText,
} from './runtime';
import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const APP_ID = 'google';
const BASE_URL = 'https://www.google.com';
const NEWS_TOP_STORIES_URL = 'https://news.google.com/topstories';

const buildSearchUrl = (query: string): string =>
  `https://www.google.com/search?q=${encodeURIComponent(query)}`;

const buildImageSearchUrl = (query: string): string =>
  `https://www.google.com/search?tbm=isch&q=${encodeURIComponent(query)}`;

const buildNewsSearchUrl = (query: string): string =>
  `https://www.google.com/search?tbm=nws&q=${encodeURIComponent(query)}`;

const buildMapsSearchUrl = (query: string): string =>
  `https://www.google.com/maps/search/${encodeURIComponent(query)}`;

const buildGmailUrl = (accountIndex: number): string =>
  `https://mail.google.com/mail/u/${accountIndex}/#inbox`;

const buildCalendarUrl = (accountIndex: number): string =>
  `https://calendar.google.com/calendar/u/${accountIndex}/r`;

const looksLikeAbsoluteUrl = (value: string): boolean =>
  /^https?:\/\//i.test(value) || /^data:/i.test(value) || /^about:/i.test(value);

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const runtime = { runTool, sleep, unwrapToolResult };
  let target = resolveTargetFromInput(context.input);
  const reasonPrefix = `${context.toolId}:${context.action}`;
  const waitMs = parseWaitMs(context.input, 800, 10_000);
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

  if (context.action === 'view_home') {
    const explicitUrl = readString(context.input, ['url', 'targetUrl', 'docUrl']);
    const query = readString(context.input, ['query']);
    const targetUrl =
      (explicitUrl && looksLikeAbsoluteUrl(explicitUrl) ? explicitUrl : undefined) ||
      (query && looksLikeAbsoluteUrl(query) ? query : undefined) ||
      BASE_URL;

    const result = await navigate(targetUrl);

    const maybeWriteText = readString(context.input, ['body', 'text', 'prompt']);
    const currentUrl = toNonEmptyString(result.url) || targetUrl;

    if (maybeWriteText) {
      const typed = await typeIntoSelectors(
        runtime,
        target,
        [
          'div.kix-appview-editor',
          'div[role="textbox"]',
          'textarea',
          'input[type="text"]',
          'div[contenteditable="true"]',
          'body',
        ],
        maybeWriteText,
        `${reasonPrefix}: write text`,
        false,
        false
      );

      return buildSuccessResult(context, APP_ID, target, {
        ...result,
        data: {
          wroteText: typed.typed,
          selector: typed.selector,
          chars: maybeWriteText.length,
          url: currentUrl,
        },
        debugHint: typed.typed
          ? 'Wrote text into the page editor surface.'
          : 'Opened page but could not locate editable surface.',
      });
    }

    return result;
  }

  if (context.action === 'search') {
    const query = readString(context.input, ['query']);
    if (!query) {
      return buildFailureResult(context, APP_ID, target, 'query is required for search action.');
    }
    return await navigate(buildSearchUrl(query), { query });
  }

  if (context.action === 'search_images') {
    const query = readString(context.input, ['query']);
    if (!query) {
      return buildFailureResult(
        context,
        APP_ID,
        target,
        'query is required for search_images action.'
      );
    }
    return await navigate(buildImageSearchUrl(query), { query });
  }

  if (context.action === 'search_news') {
    const query = readString(context.input, ['query']);
    if (!query) {
      return buildFailureResult(
        context,
        APP_ID,
        target,
        'query is required for search_news action.'
      );
    }
    return await navigate(buildNewsSearchUrl(query), { query });
  }

  if (context.action === 'latest_news') {
    return await navigate(NEWS_TOP_STORIES_URL);
  }

  if (context.action === 'search_maps') {
    const query = readString(context.input, ['query']);
    if (!query) {
      return buildFailureResult(
        context,
        APP_ID,
        target,
        'query is required for search_maps action.'
      );
    }
    return await navigate(buildMapsSearchUrl(query), { query });
  }

  if (context.action === 'view_gmail') {
    return await navigate(buildGmailUrl(accountIndex), { accountIndex });
  }

  if (context.action === 'view_calendar') {
    return await navigate(buildCalendarUrl(accountIndex), { accountIndex });
  }

  if (context.action === 'switch_account') {
    return await navigate(accountChooserUrl(BASE_URL));
  }

  if (context.action === 'google_login_assist') {
    const continueUrl = readString(context.input, ['continueUrl']) || BASE_URL;
    return await navigate(accountChooserUrl(continueUrl), { continueUrl });
  }

  if (context.action === 'click_continue_with_google') {
    if (target.tabId === undefined) {
      return buildFailureResult(
        context,
        APP_ID,
        target,
        'tabId is required for click_continue_with_google action.'
      );
    }

    const click = await clickElementByText(
      runtime,
      target,
      ['continue with google', 'sign in with google', 'login with google'],
      reasonPrefix
    );
    const page = await readPageInfo(runtime, target, reasonPrefix).catch(
      (): { url?: string; title?: string } => ({})
    );

    if (!click.clicked) {
      return buildFailureResult(
        context,
        APP_ID,
        target,
        'Could not find a Continue with Google button.',
        {
          needsUserAction: true,
          reason: 'continue_with_google_button_not_found',
          url: page.url,
          title: page.title,
        }
      );
    }

    return buildSuccessResult(context, APP_ID, target, {
      url: page.url,
      title: page.title,
      data: {
        clicked: true,
        label: click.label,
      },
    });
  }

  return buildFailureResult(context, APP_ID, target, `Unsupported action "${context.action}".`);
};
