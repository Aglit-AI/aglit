import api from '@/hooks/api';

export type ProviderSelection = 'anthropic' | 'openai';

interface CliAuthStatusResponse {
  success: boolean;
  codexLoggedIn: boolean;
  claudeCodeLoggedIn: boolean;
  codexEvidencePaths?: string[];
  claudeCodeEvidencePaths?: string[];
}

export interface EnsureCliLoginResult {
  alreadyLoggedIn: boolean;
  openedTerminal: boolean;
  status?: CliAuthStatusResponse;
}

const providerSetupEndpointMap: Record<ProviderSelection, string> = {
  anthropic: '/system/setup-claude-cli',
  openai: '/system/setup-codex-cli',
};

export async function ensureCliProviderLogin(
  provider: ProviderSelection
): Promise<EnsureCliLoginResult> {
  const status = await api.call<CliAuthStatusResponse>({
    method: 'GET',
    path: '/system/cli-auth-status',
  });

  const alreadyLoggedIn =
    provider === 'anthropic' ? status.claudeCodeLoggedIn : status.codexLoggedIn;

  if (alreadyLoggedIn) {
    return {
      alreadyLoggedIn: true,
      openedTerminal: false,
      status,
    };
  }

  // Open terminal with bundled CLI for setup
  const setupEndpoint = providerSetupEndpointMap[provider];
  await api.call({
    method: 'POST',
    path: setupEndpoint,
  });

  return {
    alreadyLoggedIn: false,
    openedTerminal: true,
    status,
  };
}
