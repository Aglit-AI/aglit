import { runTool, unwrapToolResult } from '../../../../web-sdk';

import type { GeneratedActionContext, GeneratedActionResult } from './types';
import { checkGitHubAuthStatus, resolveWorkingDirectory, toBoolean } from './common';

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

  const shouldOpenBrowser = toBoolean(context.input.openBrowser, true);
  const assistUrl = status.cliAvailable ? GITHUB_OAUTH_START_URL : GITHUB_CLI_DOWNLOAD_URL;
  const browserAssist = shouldOpenBrowser ? await openAssistTab(assistUrl) : {};

  return {
    success: false,
    authenticated: false,
    cliAvailable: status.cliAvailable,
    needsUserAction: true,
    reason: 'oauth_required',
    oauthStartUrl: assistUrl,
    browserFallbackHint:
      status.cliAvailable
        ? 'Complete GitHub sign-in/authorization in this browser tab, then run action="check_auth" or retry create_pr_with_media.'
        : 'Install GitHub CLI from this browser tab, then run action="start_oauth" again.',
    nextStepHint:
      status.cliAvailable
        ? 'Run `gh auth login --web` in your repository terminal and complete the browser flow, then rerun this tool action.'
        : 'After installing gh, rerun action="start_oauth" to continue browser-based GitHub authentication.',
    response:
      status.cliAvailable
        ? 'GitHub OAuth requires user interaction. Complete login in browser and/or run `gh auth login --web`, then retry.'
        : 'GitHub CLI is still missing. Install it first, then rerun OAuth setup.',
    error: status.error,
    ...browserAssist,
    data: {
      workingDirectory,
      command: status.cliAvailable ? 'gh auth login --web' : undefined,
      autoInstallGh,
      install: status.install,
      cliInstallUrl: GITHUB_CLI_DOWNLOAD_URL,
    },
  };
};
