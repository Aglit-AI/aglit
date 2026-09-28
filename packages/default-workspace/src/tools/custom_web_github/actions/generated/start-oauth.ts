import { runTool, unwrapToolResult } from '../../../web-sdk';

import type { GeneratedActionContext, GeneratedActionResult } from './types';
import {
  checkGitHubAuthStatus,
  resolveWorkingDirectory,
  runGitHubOauthLogin,
  toBoolean,
} from './common';

const GITHUB_OAUTH_START_URL = 'https://github.com/login/device';
const GITHUB_CLI_DOWNLOAD_URL = 'https://cli.github.com';

const openAssistTab = async (url: string): Promise<{ windowId?: string; tabId?: string }> => {
  const navResponse = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'navigate',
      openInNewTab: true,
      openInBackground: true,
      background: true,
      active: false,
      url,
    },
    reason: 'custom_web_github:start_oauth:assist_navigate',
    timeoutMs: 30_000,
    hiddenFromConversation: true,
  }).catch(() => null);

  const navResult = navResponse ? unwrapToolResult(navResponse) : null;
  const tabId = navResult?.tabId;
  const windowId = navResult?.windowId;

  return {
    ...(tabId !== undefined ? { tabId: String(tabId) } : {}),
    ...(windowId !== undefined ? { windowId: String(windowId) } : {}),
  };
};

export const runStartOauthAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const workingDirectory = resolveWorkingDirectory(context.input);
  const autoInstallGh = toBoolean(context.input.autoInstallGh, true);
  const status = await checkGitHubAuthStatus(workingDirectory, {
    autoInstallIfMissing: autoInstallGh,
  });

  if (status.authenticated) {
    return {
      success: true,
      authenticated: true,
      cliAvailable: true,
      username: status.username,
      response: status.username
        ? `GitHub CLI is already authenticated as ${status.username}.`
        : 'GitHub CLI is already authenticated.',
      data: {
        workingDirectory,
        autoInstallGh,
        install: status.install,
      },
    };
  }

  const runCliLogin = toBoolean(context.input.runCliLogin, true);
  const loginTimeoutInput = Number(context.input.loginTimeoutMs);
  const loginTimeoutMs =
    Number.isFinite(loginTimeoutInput) &&
    loginTimeoutInput >= 10_000 &&
    loginTimeoutInput <= 120_000
      ? Math.trunc(loginTimeoutInput)
      : 45_000;

  let loginAttempt:
    | {
        command: string;
        success: boolean;
        exitCode: number;
        timedOut: boolean;
        deviceCode?: string;
        verificationUrl?: string;
        error?: string;
      }
    | undefined;

  if (status.cliAvailable && runCliLogin) {
    const cliLogin = await runGitHubOauthLogin(workingDirectory, { timeoutMs: loginTimeoutMs });
    loginAttempt = {
      command: cliLogin.command,
      success: cliLogin.success,
      exitCode: cliLogin.exitCode,
      timedOut: cliLogin.timedOut,
      ...(cliLogin.deviceChallenge?.deviceCode
        ? { deviceCode: cliLogin.deviceChallenge.deviceCode }
        : {}),
      ...(cliLogin.deviceChallenge?.verificationUrl
        ? { verificationUrl: cliLogin.deviceChallenge.verificationUrl }
        : {}),
      ...(cliLogin.error ? { error: cliLogin.error } : {}),
    };

    const refreshedStatus = await checkGitHubAuthStatus(workingDirectory, {
      autoInstallIfMissing: false,
    });
    if (refreshedStatus.authenticated) {
      return {
        success: true,
        authenticated: true,
        cliAvailable: true,
        username: refreshedStatus.username,
        response: refreshedStatus.username
          ? `GitHub CLI is now authenticated as ${refreshedStatus.username}.`
          : 'GitHub CLI is now authenticated.',
        data: {
          workingDirectory,
          autoInstallGh,
          runCliLogin,
          loginTimeoutMs,
          loginAttempt,
          install: status.install,
        },
      };
    }
  }

  const shouldOpenBrowser = toBoolean(context.input.openBrowser, true);
  const assistUrl =
    loginAttempt?.verificationUrl ||
    (status.cliAvailable ? GITHUB_OAUTH_START_URL : GITHUB_CLI_DOWNLOAD_URL);
  const browserAssist = shouldOpenBrowser ? await openAssistTab(assistUrl) : {};
  const hasDeviceCode =
    typeof loginAttempt?.deviceCode === 'string' && loginAttempt.deviceCode.length > 0;

  return {
    success: false,
    authenticated: false,
    cliAvailable: status.cliAvailable,
    needsUserAction: true,
    reason: 'oauth_required',
    oauthStartUrl: assistUrl,
    ...(loginAttempt?.deviceCode ? { deviceCode: loginAttempt.deviceCode } : {}),
    ...(loginAttempt?.verificationUrl ? { verificationUrl: loginAttempt.verificationUrl } : {}),
    browserFallbackHint: status.cliAvailable
      ? hasDeviceCode
        ? 'Use the returned GitHub one-time code in the browser tab, finish authorization, then run action="check_auth" or retry create_pr_with_media.'
        : 'Complete GitHub sign-in/authorization in this browser tab, then run action="check_auth" or retry create_pr_with_media.'
      : 'Install GitHub CLI from this browser tab, then run action="start_oauth" again.',
    nextStepHint: status.cliAvailable
      ? hasDeviceCode
        ? `Complete GitHub device login using code ${loginAttempt?.deviceCode} at ${assistUrl}, then rerun this tool action.`
        : runCliLogin
          ? 'Complete the GitHub browser/device login flow, then rerun this tool action.'
          : 'Run `gh auth login --web` in your repository terminal and complete the browser flow, then rerun this tool action.'
      : 'After installing gh, rerun action="start_oauth" to continue browser-based GitHub authentication.',
    response: status.cliAvailable
      ? hasDeviceCode
        ? `GitHub OAuth requires user interaction. Use one-time code ${loginAttempt?.deviceCode} in browser and complete authorization, then retry.`
        : runCliLogin
          ? 'GitHub OAuth requires user interaction. Continue the browser/device flow and retry once complete.'
          : 'GitHub OAuth requires user interaction. Complete login in browser and/or run `gh auth login --web`, then retry.'
      : 'GitHub CLI is still missing. Install it first, then rerun OAuth setup.',
    error: loginAttempt?.error || status.error,
    ...browserAssist,
    data: {
      workingDirectory,
      command: status.cliAvailable ? 'gh auth login --web' : undefined,
      autoInstallGh,
      runCliLogin,
      loginTimeoutMs,
      loginAttempt,
      install: status.install,
      cliInstallUrl: GITHUB_CLI_DOWNLOAD_URL,
    },
  };
};
