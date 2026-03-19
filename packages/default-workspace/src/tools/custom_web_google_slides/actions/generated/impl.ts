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
} from './runtime';
import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import {
  executeGoogleWorkspaceApiAction,
  type GoogleWorkspaceMethodCatalog,
  type GoogleWorkspaceActionResult,
} from '../../../shared/google-workspace-api';
import { GOOGLE_WORKSPACE_API_SPEC } from './google-workspace-api.generated';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const APP_ID = 'google_slides';
const SLIDES_HOME_URL = 'https://docs.google.com/presentation/u/0/';
const METHOD_CATALOG = GOOGLE_WORKSPACE_API_SPEC as unknown as GoogleWorkspaceMethodCatalog;
const OAUTH_RECOVERY_REASONS = new Set(['google_oauth_required', 'google_scope_missing']);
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

const resolvePresentationId = (
  input: Record<string, unknown>,
  apiData: unknown
): string | undefined => {
  const pathParams = extractPathParams(input);
  const fromPath = toNonEmptyString(pathParams.presentationId);
  if (fromPath) return fromPath;

  const response = extractApiResponse(apiData);
  return toNonEmptyString(response?.presentationId);
};

const toPresentationUrl = (presentationId: string): string =>
  `https://docs.google.com/presentation/d/${encodeURIComponent(presentationId)}/edit`;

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
      apiResult.error || `Google Slides API action failed: ${context.action}`,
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

  const presentationId = resolvePresentationId(context.input, apiResult.data);
  const viewUrl = presentationId ? toPresentationUrl(presentationId) : SLIDES_HOME_URL;

  try {
    const step = await runSimpleNavigation(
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
    return buildSuccessResult(context, APP_ID, target, {
      ...step.result,
      ...(typeof apiResult.status === 'number' ? { status: apiResult.status } : {}),
      data: {
        ...navData,
        api: apiResult.data,
        presentationId: presentationId || null,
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
      needsUserAction: true,
      reason: 'slides_live_view_failed',
      debugHint:
        error instanceof Error
          ? error.message
          : 'Google Slides API succeeded, but opening the live browser view failed.',
      data: {
        api: apiResult.data,
        liveViewUrl: viewUrl,
        presentationId: presentationId || null,
      },
    });
  }
};
