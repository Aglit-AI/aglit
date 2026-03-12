import {
  buildFailureResult,
  buildSuccessResult,
  parseWaitMs,
  readString,
  resolveNavigationOverrides,
  resolveTargetFromInput,
  runSimpleNavigation,
  typeIntoSelectors,
  executeScript,
  toNonEmptyString,
} from './runtime';
import { runTool, sleep, unwrapToolResult } from '../../../../web-sdk';
import { maybeResolveGoogleAuthUx } from '../../../shared/google-auth-ux';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const APP_ID = 'google_analytics';
const BASE_URL = 'https://analytics.google.com/analytics/web/';

const buildAnalyticsUrl = (propertyId?: string): string => {
  if (!propertyId) return BASE_URL;
  const clean = propertyId.replace(/^p/i, '').trim();
  return clean ? `${BASE_URL}?p=${encodeURIComponent(clean)}` : BASE_URL;
};

const extractAdvisorText = async (
  runtime: { runTool: any; sleep: any; unwrapToolResult: any },
  target: { tabId?: string | number; appId?: string },
  reasonPrefix: string
): Promise<string> => {
  const payload = await executeScript(
    runtime,
    target,
    `(() => {
      const selectors = [
        'analytics-chat-panel [data-message-author-role]',
        'analytics-chat-panel [data-author-role]',
        'analytics-chat-panel [class*="assistant" i]',
        'analytics-chat-panel article',
        'main [data-response-id]',
        'main article',
      ];
      const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
      for (const selector of selectors) {
        const nodes = Array.from(document.querySelectorAll(selector));
        const node = nodes[nodes.length - 1];
        if (!node) continue;
        const text = normalize(node.textContent || '');
        if (text) return { text };
      }
      return { text: normalize(document.body?.innerText || '').slice(0, 2000) };
    })()`,
    `${reasonPrefix}: extract advisor text`,
    12_000
  ).catch(() => ({}));

  return toNonEmptyString(payload?.text) || '';
};

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const runtime = { runTool, sleep, unwrapToolResult };
  let target = resolveTargetFromInput(context.input);
  const reasonPrefix = `${context.toolId}:${context.action}`;
  const waitMs = parseWaitMs(context.input, 1_200, 8_000);
  const navOverrides = resolveNavigationOverrides(context.input);

  if (context.action !== 'ask') {
    return buildFailureResult(context, APP_ID, target, `Unsupported action "${context.action}".`);
  }

  const query = readString(context.input, ['query', 'prompt']);
  if (!query) {
    return buildFailureResult(context, APP_ID, target, 'query (or prompt) is required for ask action.');
  }

  const propertyId = readString(context.input, ['propertyId']);
  const explicitUrl = readString(context.input, ['url', 'targetUrl']);
  const openUrl =
    explicitUrl && (/^https?:\/\//i.test(explicitUrl) || /^data:/i.test(explicitUrl))
      ? explicitUrl
      : buildAnalyticsUrl(propertyId);
  const open = await runSimpleNavigation(
    context,
    runtime,
    target,
    APP_ID,
    openUrl,
    reasonPrefix,
    navOverrides,
    waitMs,
    {
      propertyId,
      query,
      openUrl,
    }
  );
  target = open.target;
  const authUx = await maybeResolveGoogleAuthUx({
    runtime,
    target,
    reasonPrefix,
    appName: 'Google Analytics',
    continueUrl: toNonEmptyString(open.result?.url) || openUrl,
    openOauthWhenLoginRequired: true,
  });
  if (authUx) {
    return buildSuccessResult(context, APP_ID, target, {
      ...open.result,
      needsUserAction: true,
      reason: authUx.reason,
      debugHint: authUx.debugHint,
      data: {
        ...(open.result.data || {}),
        ...(authUx.data || {}),
      },
    });
  }

  const typed = await typeIntoSelectors(
    runtime,
    target,
    [
      'textarea',
      'input[type="text"]',
      'div[contenteditable="true"]',
      '[role="textbox"]',
    ],
    query,
    `${reasonPrefix}: submit query`,
    true,
    false
  );

  await sleep(2_500);
  const responseText = await extractAdvisorText(runtime, target, reasonPrefix);

  return buildSuccessResult(context, APP_ID, target, {
    ...open.result,
    data: {
      ...(open.result.data || {}),
      querySubmitted: typed.typed,
      inputSelector: typed.selector,
      responseFound: Boolean(responseText),
      responseText,
    },
    ...(typed.typed
      ? {}
      : {
          needsUserAction: true,
          reason: 'analytics_input_not_found',
          debugHint: 'Opened Google Analytics but could not find a query input for Ask.',
        }),
  });
};
