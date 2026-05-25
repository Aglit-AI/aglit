import {
  buildFailureResult,
  buildSuccessResult,
  parseWaitMs,
  resolveNavigationOverrides,
  resolveTargetFromInput,
  runSimpleNavigation,
  toNonEmptyString,
} from './runtime';
import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import {
  executeGoogleWorkspaceApiAction,
  type GoogleWorkspaceMethodCatalog,
} from '../../../shared/google-workspace-api';
import { recoverGoogleWorkspaceOauth } from '../../../shared/google-workspace-oauth-recovery';
import { GOOGLE_WORKSPACE_API_SPEC } from './google-workspace-api.generated';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const APP_ID = 'google_slides';
const SLIDES_HOME_URL = 'https://docs.google.com/presentation/u/0/';
const METHOD_CATALOG = GOOGLE_WORKSPACE_API_SPEC as unknown as GoogleWorkspaceMethodCatalog;

const isObjectRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const toDataRecord = (value: unknown): Record<string, unknown> | undefined => {
  if (typeof value === 'undefined') return undefined;
  if (isObjectRecord(value)) return value;
  return { value };
};

const hasRecordEntries = (value: Record<string, unknown> | undefined): boolean =>
  Boolean(value) && Object.keys(value!).length > 0;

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
      ? 'Google OAuth login is required and recoverable by the agent. Do not wait or ask the user; use the opened browser tab and p1_passwords to complete the expected Google login, handle Google consent/interstitial Continue screens, then retry this Google Slides tool.'
      : apiResult.error || `Google Slides API action failed: ${context.action}`;
    return buildFailureResult(
      context,
      APP_ID,
      target,
      failureMessage,
      {
        reason: oauthNeedsManualLogin ? 'google_oauth_recoverable_by_agent' : apiResult.reason,
        needsUserAction: oauthNeedsManualLogin ? false : apiResult.needsUserAction,
        ...(typeof apiResult.status === 'number' ? { status: apiResult.status } : {}),
        ...(hasRecordEntries(failureData) ? { data: failureData } : {}),
        ...(oauthRecovery.oauthUrl ? { url: oauthRecovery.oauthUrl } : {}),
        ...(oauthNeedsManualLogin
          ? {
              debugHint:
                'Opened Google OAuth in browser and ran p1_browser view on that tab for live context. Do not call wait_for_message. Use p1_passwords for the configured Google credentials. Click through Google unverified-app and signing-back-in Continue screens, select requested permission checkboxes if present, complete the login in-browser, then retry.',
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
