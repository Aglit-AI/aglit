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

const providerCommandMap: Record<ProviderSelection, { command: string; title: string }> = {
  anthropic: {
    command: 'claude',
    title: 'Sign in to Claude Code',
  },
  openai: {
    command: 'codex',
    title: 'Sign in to Codex',
  },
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

  const { command, title } = providerCommandMap[provider];

  await api.call({
    method: 'POST',
    path: '/system/open-terminal',
    body: {
      command,
      args: [],
      title,
    },
  });

  return {
    alreadyLoggedIn: false,
    openedTerminal: true,
    status,
  };
}
