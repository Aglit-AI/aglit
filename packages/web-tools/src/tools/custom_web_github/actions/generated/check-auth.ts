import type { GeneratedActionContext, GeneratedActionResult } from './types';
import { checkGitHubAuthStatus, resolveWorkingDirectory, toBoolean } from './common';

export const runCheckAuthAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const workingDirectory = resolveWorkingDirectory(context.input);
  const autoInstallGh = toBoolean(context.input.autoInstallGh, true);
  const runtimeEnv = {
    home: process.env.HOME || null,
    xdgConfigHome: process.env.XDG_CONFIG_HOME || null,
    ghConfigDir: process.env.GH_CONFIG_DIR || null,
  };
  const status = await checkGitHubAuthStatus(workingDirectory, {
    autoInstallIfMissing: autoInstallGh,
  });

  if (!status.cliAvailable) {
    return {
      success: false,
      authenticated: false,
      cliAvailable: false,
      needsUserAction: true,
      reason: 'oauth_required',
      oauthStartUrl: 'https://github.com/login/device',
      error: status.error,
      response:
        status.install?.attempted
          ? 'GitHub CLI install was attempted but `gh` is still unavailable. Complete install manually, then run action="start_oauth".'
          : 'GitHub CLI is not available. Install `gh`, then run action="start_oauth" or `gh auth login --web`.',
      data: {
        workingDirectory,
        autoInstallGh,
        install: status.install,
        runtimeEnv,
      },
    };
  }

  if (!status.authenticated) {
    return {
      success: false,
      authenticated: false,
      cliAvailable: true,
      needsUserAction: true,
      reason: 'oauth_required',
      oauthStartUrl: 'https://github.com/login/device',
      error: status.error,
      response:
        'GitHub authentication is required. Run action="start_oauth" (or `gh auth login --web`) and retry.',
      data: {
        workingDirectory,
        version: status.version,
        autoInstallGh,
        install: status.install,
        runtimeEnv,
      },
    };
  }

  return {
    success: true,
    authenticated: true,
    cliAvailable: true,
    username: status.username,
    response: status.username
      ? `GitHub CLI is authenticated as ${status.username}.`
      : 'GitHub CLI is authenticated.',
    data: {
      workingDirectory,
      version: status.version,
      autoInstallGh,
      install: status.install,
      runtimeEnv,
    },
  };
};
