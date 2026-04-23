import {
  browserCall,
  buildFailureResult,
  buildSuccessResult,
  maybeSleep,
  parseWaitMs,
  resolveNavigationOverrides,
  resolveTargetFromInput,
  runSimpleNavigation,
  toNonEmptyString,
  toTabId,
  waitForPageReady,
} from './runtime';
import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import {
  executeGoogleWorkspaceApiAction,
  type GoogleWorkspaceMethodCatalog,
  type GoogleWorkspaceActionResult,
} from '../../../shared/google-workspace-api';
import { GOOGLE_WORKSPACE_API_SPEC } from './google-workspace-api.generated';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const APP_ID = 'google_sheets';
const SHEETS_HOME_URL = 'https://docs.google.com/spreadsheets/u/0/';
const METHOD_CATALOG = GOOGLE_WORKSPACE_API_SPEC as unknown as GoogleWorkspaceMethodCatalog;
const OAUTH_RECOVERY_REASONS = new Set(['google_oauth_required', 'google_scope_missing']);
const INLINE_READ_ACTIONS = new Set([
  'sheets.spreadsheets.values.get',
  'sheets.spreadsheets.values.batchGet',
]);
const DEFAULT_OAUTH_RECOVERY_WAIT_MS = 120_000;
const DEFAULT_OAUTH_RECOVERY_POLL_MS = 3_000;
const MAX_OAUTH_RECOVERY_WAIT_MS = 600_000;
const MAX_OAUTH_RECOVERY_POLL_MS = 15_000;

const isObjectRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const toDataRecord = (value: unknown): Record<string, unknown> | undefined => {
  if (typeof value === 'undefined') return undefined;
  if (isObjectRecord(value)) return value;
  return { value };
};

const hasRecordEntries = (value: Record<string, unknown> | undefined): boolean =>
  Boolean(value) && Object.keys(value!).length > 0;

const extractInlineReadPayload = (apiData: unknown): Record<string, unknown> => {
  const payload = toDataRecord(apiData) || {};
  const response = toDataRecord(payload.response) || {};
  const extracted: Record<string, unknown> = {};

  for (const key of ['spreadsheetId', 'range', 'majorDimension', 'values', 'valueRanges']) {
    if (response[key] !== undefined) {
      extracted[key] = response[key];
    }
  }

  return {
    ...extracted,
    api: payload,
  };
};

const readBoundedMs = (
  input: Record<string, unknown>,
  keys: string[],
  fallbackMs: number,
  maxMs: number
): number => {
  for (const key of keys) {
    const raw = input[key];
    const parsed =
      typeof raw === 'number' && Number.isFinite(raw)
        ? raw
        : typeof raw === 'string' && raw.trim().length > 0
          ? Number(raw)
          : NaN;
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.min(maxMs, Math.max(500, Math.trunc(parsed)));
    }
  }
  return fallbackMs;
};

const isOauthRecoveryNeeded = (result: GoogleWorkspaceActionResult): boolean => {
  const reason = toNonEmptyString(result.reason);
  return result.needsUserAction === true && Boolean(reason && OAUTH_RECOVERY_REASONS.has(reason));
};

const resolveOauthUrl = (result: GoogleWorkspaceActionResult): string | undefined => {
  const data = toDataRecord(result.data);
  return toNonEmptyString(data?.oauthUrl);
};

type OauthRecoveryResult = {
  apiResult: GoogleWorkspaceActionResult;
  attempted: boolean;
  recovered: boolean;
  oauthUrl?: string;
  oauthTabId?: string | number;
  oauthViewStarted?: boolean;
  retries: number;
};

const attemptOauthRecovery = async (params: {
  context: GeneratedActionContext;
  runtime: {
    runTool: typeof runTool;
    sleep: typeof sleep;
    unwrapToolResult: typeof unwrapToolResult;
  };
  target: { tabId?: string | number; appId?: string };
  navOverrides: { browserType?: string; displayNumber?: number };
  reasonPrefix: string;
  appId: string;
  initialResult: GoogleWorkspaceActionResult;
}): Promise<OauthRecoveryResult> => {
  if (!isOauthRecoveryNeeded(params.initialResult)) {
    return {
      apiResult: params.initialResult,
      attempted: false,
      recovered: false,
      retries: 0,
    };
  }

  const oauthUrl = resolveOauthUrl(params.initialResult);
  if (!oauthUrl) {
    return {
      apiResult: params.initialResult,
      attempted: false,
      recovered: false,
      retries: 0,
    };
  }

  let oauthTabId: string | number | undefined = params.target.tabId;
  const navigateResult = await browserCall(
    params.runtime,
    'navigate',
    {
      ...(params.target.tabId !== undefined ? { tabId: params.target.tabId } : {}),
      ...(params.navOverrides.browserType ? { browserType: params.navOverrides.browserType } : {}),
      ...(params.navOverrides.displayNumber !== undefined
        ? { displayNumber: params.navOverrides.displayNumber }
        : {}),
      url: oauthUrl,
      openInBackground: false,
      background: false,
      active: true,
      ...(params.target.tabId === undefined ? { openInNewTab: true } : {}),
    },
    `${params.reasonPrefix}: open oauth consent`,
    45_000
  ).catch(() => null);
  if (isObjectRecord(navigateResult)) {
    const navigatedTabId = toTabId(navigateResult.tabId);
    if (navigatedTabId !== undefined) {
      oauthTabId = navigatedTabId;
    }
  }

  let oauthViewStarted = false;
  if (oauthTabId !== undefined) {
    const viewResult = await browserCall(
      params.runtime,
      'view',
      { tabId: oauthTabId },
      `${params.reasonPrefix}: view oauth tab`,
      45_000
    ).catch(() => null);
    oauthViewStarted = Boolean(viewResult);
  }

  const maxWaitMs = readBoundedMs(
    params.context.input,
    ['oauthWaitMs', 'oauthRetryTimeoutMs', 'oauthTimeoutMs'],
    DEFAULT_OAUTH_RECOVERY_WAIT_MS,
    MAX_OAUTH_RECOVERY_WAIT_MS
  );
  const pollMs = readBoundedMs(
    params.context.input,
    ['oauthPollMs', 'oauthRetryPollMs'],
    DEFAULT_OAUTH_RECOVERY_POLL_MS,
    MAX_OAUTH_RECOVERY_POLL_MS
  );

  const deadline = Date.now() + maxWaitMs;
  let latest = params.initialResult;
  let retries = 0;

  while (Date.now() < deadline) {
    retries += 1;
    await maybeSleep(params.runtime, pollMs);

    const retried = await executeGoogleWorkspaceApiAction({
      context: params.context,
      appId: params.appId,
      methodCatalog: METHOD_CATALOG,
    });
    latest = retried;

    if (retried.success) {
      return {
        apiResult: retried,
        attempted: true,
        recovered: true,
        oauthUrl,
        oauthTabId,
        oauthViewStarted,
        retries,
      };
    }

    if (!isOauthRecoveryNeeded(retried)) {
      break;
    }
  }

  return {
    apiResult: latest,
    attempted: true,
    recovered: false,
    oauthUrl,
    oauthTabId,
    oauthViewStarted,
    retries,
  };
};

const extractApiResponse = (value: unknown): Record<string, unknown> | undefined => {
  if (isObjectRecord(value) && isObjectRecord(value.response)) {
    return value.response;
  }
  if (isObjectRecord(value)) {
    return value;
  }
  return undefined;
};

const extractPathParams = (input: Record<string, unknown>): Record<string, unknown> =>
  isObjectRecord(input.pathParams) ? input.pathParams : {};

const resolveSpreadsheetId = (
  input: Record<string, unknown>,
  apiData: unknown
): string | undefined => {
  const pathParams = extractPathParams(input);
  const fromPath = toNonEmptyString(pathParams.spreadsheetId);
  if (fromPath) return fromPath;

  const response = extractApiResponse(apiData);
  return toNonEmptyString(response?.spreadsheetId);
};

const toSpreadsheetUrl = (spreadsheetId: string): string =>
  `https://docs.google.com/spreadsheets/d/${encodeURIComponent(spreadsheetId)}/edit`;

const SHEET_CREATE_ACTION = 'sheets.spreadsheets.create';

const buildSheetPreviewPayload = (params: {
  title?: string;
  url?: string;
  spreadsheetId?: string;
  screenshotPath?: string;
}): Record<string, unknown> => {
  const fields: Array<Record<string, unknown>> = [];
  fields.push({
    name: 'action',
    type: 'value',
    label: 'Action',
    value: 'Create Sheet',
  });
  if (params.title) {
    fields.push({
      name: 'title',
      type: 'text',
      label: 'Sheet',
      value: params.title,
    });
  }
  if (params.url) {
    fields.push({
      name: 'url',
      type: 'link',
      label: 'Open Sheet',
      value: params.url,
    });
  }
  if (params.spreadsheetId) {
    fields.push({
      name: 'spreadsheetId',
      type: 'value',
      label: 'Spreadsheet ID',
      value: params.spreadsheetId,
    });
  }

  const previewPayload: Record<string, unknown> = {
    previewMode: 'message',
    text: params.title ? `Created sheet: ${params.title}` : 'Created sheet',
    fields,
  };

  if (params.screenshotPath) {
    previewPayload.asset = {
      kind: 'image',
      url: params.screenshotPath,
      label: 'Sheet preview',
    };
  }

  return previewPayload;
};

const openSpreadsheetView = async (params: {
  context: GeneratedActionContext;
  runtime: {
    runTool: typeof runTool;
    sleep: typeof sleep;
    unwrapToolResult: typeof unwrapToolResult;
  };
  target: { tabId?: string | number; appId?: string };
  appId: string;
  url: string;
  reasonPrefix: string;
  navOverrides: { browserType?: string; displayNumber?: number };
  waitMs: number;
  openInBackground: boolean;
  data?: Record<string, unknown>;
}): Promise<{
  target: { tabId?: string | number; appId?: string };
  result: GeneratedActionResult;
}> => {
  const navigationResult = await browserCall(
    params.runtime,
    'navigate',
    {
      ...(params.target.tabId !== undefined ? { tabId: params.target.tabId } : {}),
      ...(params.navOverrides.browserType ? { browserType: params.navOverrides.browserType } : {}),
      ...(params.navOverrides.displayNumber !== undefined
        ? { displayNumber: params.navOverrides.displayNumber }
        : {}),
      url: params.url,
      openInBackground: params.openInBackground,
      background: params.openInBackground,
      active: !params.openInBackground,
      ...(params.target.tabId === undefined ? { openInNewTab: true } : {}),
    },
    `${params.reasonPrefix}: open sheet`,
    45_000
  );

  let nextTarget = {
    tabId: toTabId(navigationResult?.tabId) ?? params.target.tabId,
    appId: toNonEmptyString(navigationResult?.appId) || params.target.appId || params.appId,
  };
  await maybeSleep(params.runtime, params.waitMs);
  const ready = await waitForPageReady(
    params.runtime,
    nextTarget,
    params.reasonPrefix,
    params.url,
    20_000
  );
  nextTarget = {
    tabId: ready.target.tabId,
    appId: ready.target.appId || nextTarget.appId,
  };
  const parsedPage = ready.page;
  const pageUrl =
    toNonEmptyString(parsedPage?.url) || toNonEmptyString(navigationResult?.url) || params.url;
  const pageTitle =
    toNonEmptyString(parsedPage?.title) || toNonEmptyString(navigationResult?.title);
  const screenshotPath =
    toNonEmptyString(navigationResult?.capturePath) ||
    toNonEmptyString(navigationResult?.screenshotPath);

  return {
    target: nextTarget,
    result: buildSuccessResult(params.context, params.appId, nextTarget, {
      url: pageUrl,
      title: pageTitle,
      capturePath: toNonEmptyString(navigationResult?.capturePath),
      screenshotPath,
      ...(params.data ? { data: params.data } : {}),
    }),
  };
};

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const runtime = { runTool, sleep, unwrapToolResult };
  let target = resolveTargetFromInput(context.input);
  const reasonPrefix = `${context.toolId}:${context.action}`;
  const waitMs = parseWaitMs(context.input, 900, 10_000);
  const navOverrides = resolveNavigationOverrides(context.input);

  const initialApiResult = await executeGoogleWorkspaceApiAction({
    context,
    appId: APP_ID,
    methodCatalog: METHOD_CATALOG,
  });
  const oauthRecovery = await attemptOauthRecovery({
    context,
    runtime,
    target,
    navOverrides,
    reasonPrefix,
    appId: APP_ID,
    initialResult: initialApiResult,
  });
  const apiResult = oauthRecovery.apiResult;

  if (!apiResult.success) {
    const oauthNeedsManualLogin = oauthRecovery.attempted && !oauthRecovery.recovered;
    const failureData = {
      ...(toDataRecord(apiResult.data) || {}),
      ...(oauthRecovery.attempted
        ? {
            oauthAutoOpened: true,
            oauthRecovered: oauthRecovery.recovered,
            oauthRetryCount: oauthRecovery.retries,
            ...(oauthRecovery.oauthTabId !== undefined
              ? { oauthTabId: String(oauthRecovery.oauthTabId) }
              : {}),
            oauthViewStarted: oauthRecovery.oauthViewStarted === true,
            ...(oauthNeedsManualLogin
              ? {
                  oauthManualCompletionHint:
                    'Use p1_system action="request_clarification" and ask the user to finish Google OAuth in the opened browser tab, then confirm when done.',
                }
              : {}),
          }
        : {}),
    };
    return buildFailureResult(
      context,
      APP_ID,
      target,
      apiResult.error || `Google Sheets API action failed: ${context.action}`,
      {
        reason: apiResult.reason,
        needsUserAction: oauthNeedsManualLogin || apiResult.needsUserAction,
        ...(typeof apiResult.status === 'number' ? { status: apiResult.status } : {}),
        ...(hasRecordEntries(failureData) ? { data: failureData } : {}),
        ...(oauthRecovery.oauthUrl ? { url: oauthRecovery.oauthUrl } : {}),
        ...(oauthNeedsManualLogin
          ? {
              debugHint:
                'Opened Google OAuth in browser and ran p1_browser view on that tab for live context. Use p1_system request_clarification so the user can complete sign-in, then retry.',
            }
          : {}),
      }
    );
  }

  const spreadsheetId = resolveSpreadsheetId(context.input, apiResult.data);
  const viewUrl = spreadsheetId ? toSpreadsheetUrl(spreadsheetId) : SHEETS_HOME_URL;

  if (INLINE_READ_ACTIONS.has(context.action)) {
    return buildSuccessResult(context, APP_ID, target, {
      ...(typeof apiResult.status === 'number' ? { status: apiResult.status } : {}),
      url: viewUrl,
      data: {
        openedVia: 'google_workspace_api',
        liveViewUrl: viewUrl,
        ...extractInlineReadPayload(apiResult.data),
        spreadsheetId: spreadsheetId || null,
        browserResult: {
          tabId: target.tabId !== undefined ? String(target.tabId) : '',
          title: null,
          url: viewUrl,
          screenshotPath: null,
        },
      },
    });
  }

  try {
    const step =
      context.action === SHEET_CREATE_ACTION
        ? await openSpreadsheetView({
            context,
            runtime,
            target,
            appId: APP_ID,
            url: viewUrl,
            reasonPrefix,
            navOverrides,
            waitMs,
            openInBackground: false,
            data: {
              openedVia: 'google_workspace_api',
              liveViewUrl: viewUrl,
            },
          })
        : await runSimpleNavigation(
            context,
            runtime,
            target,
            APP_ID,
            viewUrl,
            reasonPrefix,
            navOverrides,
            waitMs,
            {
              openedVia: 'google_workspace_api',
              liveViewUrl: viewUrl,
            }
          );
    target = step.target;

    const navData = isObjectRecord(step.result.data) ? step.result.data : {};
    const resultTitle = toNonEmptyString(step.result.title);
    const resultUrl = toNonEmptyString(step.result.url) || viewUrl;
    const resultScreenshotPath =
      toNonEmptyString(step.result.screenshotPath) || toNonEmptyString(step.result.capturePath);
    const previewPayload =
      context.action === SHEET_CREATE_ACTION
        ? buildSheetPreviewPayload({
            title: resultTitle,
            url: resultUrl,
            spreadsheetId: spreadsheetId || undefined,
            screenshotPath: resultScreenshotPath,
          })
        : undefined;
    return buildSuccessResult(context, APP_ID, target, {
      ...step.result,
      ...(typeof apiResult.status === 'number' ? { status: apiResult.status } : {}),
      ...(previewPayload ? { previewPayload } : {}),
      data: {
        ...navData,
        api: apiResult.data,
        spreadsheetId: spreadsheetId || null,
        browserResult: {
          tabId: target.tabId !== undefined ? String(target.tabId) : '',
          title: resultTitle || null,
          url: resultUrl,
          screenshotPath: resultScreenshotPath || null,
        },
        ...(oauthRecovery.attempted
          ? {
              oauthRecovery: {
                attempted: true,
                recovered: oauthRecovery.recovered,
                retries: oauthRecovery.retries,
                ...(oauthRecovery.oauthTabId !== undefined
                  ? { oauthTabId: String(oauthRecovery.oauthTabId) }
                  : {}),
                oauthViewStarted: oauthRecovery.oauthViewStarted === true,
              },
            }
          : {}),
      },
    });
  } catch (error) {
    return buildSuccessResult(context, APP_ID, target, {
      ...(typeof apiResult.status === 'number' ? { status: apiResult.status } : {}),
      reason: 'sheets_live_view_failed',
      debugHint:
        error instanceof Error
          ? error.message
          : 'Google Sheets API succeeded, but opening the live browser view failed.',
      data: {
        api: apiResult.data,
        liveViewUrl: viewUrl,
        spreadsheetId: spreadsheetId || null,
        browserResult: {
          tabId: target.tabId !== undefined ? String(target.tabId) : '',
          title: null,
          url: viewUrl,
          screenshotPath: null,
        },
      },
    });
  }
};
