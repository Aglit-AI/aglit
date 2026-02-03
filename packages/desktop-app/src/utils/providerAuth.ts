import type { Provider } from '@aglit-ai/types';

export type ProviderAuthMode = 'login' | 'relogin';

const PROVIDER_QUOTA_UTM = 'utm_source=aglit-ai&utm_medium=app&utm_campaign=provider_quota';

const PROVIDER_UPGRADE_URLS: Partial<Record<Provider, string>> = {
  gemini: `https://one.google.com/intl/en/about/google-ai-plans/?${PROVIDER_QUOTA_UTM}`,
  claude: `https://claude.ai/upgrade?${PROVIDER_QUOTA_UTM}`,
  codex: `https://chatgpt.com/pricing?${PROVIDER_QUOTA_UTM}`,
};

export const getProviderUpgradeUrl = (provider?: Provider | null): string | null => {
  if (!provider) return null;
  return PROVIDER_UPGRADE_URLS[provider] ?? null;
};

const LOGIN_COMMANDS: Partial<Record<Provider, string[]>> = {
  // Send two blank lines first so terminals at an idle prompt register input.
  claude: ['', '', '', '/login', ''],
  codex: ['/login', 'login'],
  gemini: ['', '', '/auth', ''],
  qwen: ['', '', '/auth', ''],
};

const RELOGIN_COMMANDS: Partial<Record<Provider, string[]>> = {
  // Keep the same sequence unless the CLI supports an explicit logout command.
  claude: ['', '', '', '/login', ''],
  codex: ['/logout', '', '/login', 'login'],
  gemini: ['', '', '/auth', ''],
  qwen: ['', '', '/auth', ''],
};

export const buildProviderAuthSequence = (provider: Provider, mode: ProviderAuthMode): string[] => {
  const commands = mode === 'relogin' ? RELOGIN_COMMANDS : LOGIN_COMMANDS;
  const sequence = commands[provider] ?? [];
  return ['', ...sequence];
};

export type ProviderCliStatusSnapshot = {
  claudeCodeLoggedIn?: boolean;
  codexLoggedIn?: boolean;
  geminiCodeLoggedIn?: boolean;
  qwenLoggedIn?: boolean;
} | null;

export const isProviderAuthenticated = (
  provider: Provider | null | undefined,
  cliStatus?: ProviderCliStatusSnapshot
): boolean => {
  if (!provider) return false;

  if (provider === 'ollama' || provider === 'custom' || provider === 'mock') {
    return true;
  }

  switch (provider) {
    case 'claude':
      return Boolean(cliStatus?.claudeCodeLoggedIn);
    case 'codex':
      return Boolean(cliStatus?.codexLoggedIn);
    case 'gemini':
      return Boolean(cliStatus?.geminiCodeLoggedIn);
    case 'qwen':
      return Boolean(cliStatus?.qwenLoggedIn);
    default:
      return false;
  }
};
