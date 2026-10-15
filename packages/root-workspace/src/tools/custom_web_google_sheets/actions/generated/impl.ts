import type { P1BrowserViewInput } from '@aglit-ai/types';
import {
  parseGoogleBrowserNavigateResponse,
  readGoogleBrowserProof,
  type GoogleBrowserNavigateRequest,
} from '../../../shared/google-browser-navigation';
import {
  browserCall,
  buildFailureResult,
  buildSuccessResult,
  parseWaitMs,
  resolveNavigationOverrides,
  resolveTargetFromInput,
  runSimpleNavigation,
  toNonEmptyString,
  toTabId,
} from './runtime';
import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import {
  executeGoogleWorkspaceApiAction,
  type GoogleWorkspaceMethodCatalog,
} from '../../../shared/google-workspace-api';
import { recoverGoogleWorkspaceOauth } from '../../../shared/google-workspace-oauth-recovery';
import { GOOGLE_WORKSPACE_API_SPEC } from './google-workspace-api.generated';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const APP_ID = 'google_sheets';
const SHEETS_HOME_URL = 'https://docs.google.com/spreadsheets/u/0/';
const METHOD_CATALOG = GOOGLE_WORKSPACE_API_SPEC as unknown as GoogleWorkspaceMethodCatalog;
const INLINE_READ_ACTIONS = new Set([
  'sheets.spreadsheets.values.get',
  'sheets.spreadsheets.values.batchGet',
]);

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
  actionLabel?: string;
}): Record<string, unknown> => {
  const fields: Array<Record<string, unknown>> = [];
  fields.push({
    name: 'action',
    type: 'value',
    label: 'Action',
    value: params.actionLabel ?? 'Create Sheet',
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
    text:
      params.actionLabel === 'Create Sheet'
        ? params.title
          ? `Created sheet: ${params.title}`
          : 'Created sheet'
        : params.title
          ? `${params.actionLabel ?? 'Google Sheets'}: ${params.title}`
          : params.actionLabel ?? 'Google Sheets',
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
  const navigateRequest = {
    action: 'navigate',
    ...(params.target.tabId !== undefined ? { tabId: params.target.tabId } : {}),
    ...(params.navOverrides.browserType ? { browserType: params.navOverrides.browserType } : {}),
    ...(params.navOverrides.displayNumber !== undefined
      ? { displayNumber: params.navOverrides.displayNumber }
      : {}),
    url: params.url,
    openInBackground: params.openInBackground,
  } satisfies GoogleBrowserNavigateRequest;
  const navigationResult = parseGoogleBrowserNavigateResponse(
    await browserCall(
      params.runtime,
      navigateRequest.action,
      navigateRequest,
      `${params.reasonPrefix}: open sheet`,
      45_000
    )
  );

  const nextTarget = {
    tabId: toTabId(navigationResult?.tabId) ?? params.target.tabId,
    appId: toNonEmptyString(navigationResult?.appId) || params.target.appId || params.appId,
  };
  const pageUrl = toNonEmptyString(navigationResult?.url) || params.url;
  const pageTitle = toNonEmptyString(navigationResult?.title);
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
  const oauthRecovery = await recoverGoogleWorkspaceOauth({
    input: context.input,
    runtime,
    target,
    navOverrides,
    reasonPrefix,
    initialResult: initialApiResult,
    retryApiAction: () =>
      executeGoogleWorkspaceApiAction({
        context,
        appId: APP_ID,
        methodCatalog: METHOD_CATALOG,
      }),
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
                  agentRecoverableOauth: true,
                  oauthManualCompletionHint:
                    'Do not wait or ask the user. Use the opened browser tab and p1_passwords to complete the expected Google login, then retry this tool. If Google shows an unverified-app warning, click Advanced and continue to Aglit AI. If Google shows "You are signing back in to Aglit AI", click Continue. If Google shows permission checkboxes, select the requested permissions, scroll to the bottom, and click Continue.',
                }
              : {}),
          }
        : {}),
    };
    const failureMessage = oauthNeedsManualLogin
      ? 'Google OAuth login is required and recoverable by the agent. Do not wait or ask the user; use the opened browser tab and p1_passwords to complete the expected Google login, handle Google consent/interstitial Continue screens, then retry this Google Sheets tool.'
      : apiResult.error || `Google Sheets API action failed: ${context.action}`;
    return buildFailureResult(context, APP_ID, target, failureMessage, {
      reason: oauthNeedsManualLogin ? 'google_oauth_recoverable_by_agent' : apiResult.reason,
      needsUserAction: oauthNeedsManualLogin ? false : apiResult.needsUserAction,
      ...(typeof apiResult.status === 'number' ? { status: apiResult.status } : {}),
      ...(hasRecordEntries(failureData) ? { data: failureData } : {}),
      ...(oauthRecovery.oauthUrl ? { url: oauthRecovery.oauthUrl } : {}),
      ...(oauthNeedsManualLogin
        ? {
            debugHint:
              'Opened Google OAuth in browser and captured native browser proof on that tab for live context. Use p1_passwords for the configured Google credentials. Click through Google unverified-app and signing-back-in Continue screens, select requested permission checkboxes if present, complete the login in-browser, then retry.',
          }
        : {}),
    });
  }

  const spreadsheetId = resolveSpreadsheetId(context.input, apiResult.data);
  const viewUrl = spreadsheetId ? toSpreadsheetUrl(spreadsheetId) : SHEETS_HOME_URL;

  // Ordinary Sheets API calls already have an authoritative result. Opening and polling a
  // browser tab for every read/write adds latency and can stall an otherwise successful call.
  const needsLiveView = context.input.openLiveView === true;
  if (!needsLiveView) {
    const apiResponse = extractApiResponse(apiResult.data);
    const resultTitle = toNonEmptyString(
      apiResponse?.properties && isObjectRecord(apiResponse.properties)
        ? apiResponse.properties.title
        : undefined
    );
    const actionLabel =
      context.action === SHEET_CREATE_ACTION
        ? 'Create Sheet'
        : context.action === 'sheets.spreadsheets.get'
          ? 'Get Sheet'
          : context.action === 'sheets.spreadsheets.values.get'
            ? 'Read Values'
            : context.action === 'sheets.spreadsheets.values.update'
              ? 'Update Values'
              : context.action === 'sheets.spreadsheets.batchUpdate'
                ? 'Update Sheet'
                : 'Google Sheets';
    const previewPayload = buildSheetPreviewPayload({
      title: resultTitle,
      url: viewUrl,
      spreadsheetId: spreadsheetId || undefined,
      actionLabel,
    });
    return buildSuccessResult(context, APP_ID, target, {
      ...(typeof apiResult.status === 'number' ? { status: apiResult.status } : {}),
      url: viewUrl,
      ...(resultTitle ? { title: resultTitle } : {}),
      ...(previewPayload ? { previewPayload } : {}),
      data: {
        openedVia: 'google_workspace_api',
        liveViewUrl: viewUrl,
        ...(INLINE_READ_ACTIONS.has(context.action)
          ? extractInlineReadPayload(apiResult.data)
          : { api: apiResult.data }),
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
            openInBackground: true,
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

    // Navigate may return no frame or an early loading frame. Capture the final
    // sheet through the same audited p1_codex_browser surface, scoped to this exact tab.
    let proof: ReturnType<typeof readGoogleBrowserProof> = {};
    if (target.tabId !== undefined) {
      try {
        proof = readGoogleBrowserProof(
          await browserCall(
            runtime,
            'view',
            { action: 'view', tabId: target.tabId } satisfies P1BrowserViewInput,
            `${reasonPrefix}: capture spreadsheet preview`,
            30_000
          )
        );
      } catch {
        // The API result remains valid if browser proof is temporarily unavailable.
      }
    }
    const navData = isObjectRecord(step.result.data) ? step.result.data : {};
    const apiResponse = extractApiResponse(apiResult.data);
    const resultTitle =
      toNonEmptyString(
        apiResponse?.properties && isObjectRecord(apiResponse.properties)
          ? apiResponse.properties.title
          : undefined
      ) || toNonEmptyString(step.result.title);
    const resultUrl = toNonEmptyString(step.result.url) || viewUrl;
    const resultScreenshotPath =
      proof.screenshotPath ||
      toNonEmptyString(step.result.screenshotPath) ||
      toNonEmptyString(step.result.capturePath);
    const previewPayload =
      context.action === SHEET_CREATE_ACTION
        ? buildSheetPreviewPayload({
            title: resultTitle,
            url: resultUrl,
            spreadsheetId: spreadsheetId || undefined,
            screenshotPath: resultScreenshotPath,
            actionLabel: 'Create Sheet',
          })
        : context.action === 'sheets.spreadsheets.get'
          ? buildSheetPreviewPayload({
              title: resultTitle,
              url: resultUrl,
              spreadsheetId: spreadsheetId || undefined,
              screenshotPath: resultScreenshotPath,
              actionLabel: 'Get Sheet',
            })
          : undefined;
    return buildSuccessResult(context, APP_ID, target, {
      ...step.result,
      ...(resultScreenshotPath ? { screenshotPath: resultScreenshotPath } : {}),
      ...(proof.sessionAssetUri ? { sessionAssetUri: proof.sessionAssetUri } : {}),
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
