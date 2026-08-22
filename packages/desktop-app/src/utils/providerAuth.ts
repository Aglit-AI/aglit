import { getAglitRouteTargets, type Provider, type ProviderModelSettings } from '@aglit-ai/types';
import providerAuthSequences from '../../shared/provider-auth-sequences.json';

export type ProviderAuthMode = 'login' | 'relogin';

const PROVIDER_QUOTA_UTM = 'utm_source=aglit-ai&utm_medium=app&utm_campaign=provider_quota';

const PROVIDER_UPGRADE_URLS: Partial<Record<Provider, string>> = {
  gemini: `https://one.google.com/intl/en/about/google-ai-plans/?${PROVIDER_QUOTA_UTM}`,
  claude: `https://claude.ai/upgrade?${PROVIDER_QUOTA_UTM}`,
  codex: `https://chatgpt.com/pricing?${PROVIDER_QUOTA_UTM}`,
  copilot: `https://github.com/features/copilot/plans?${PROVIDER_QUOTA_UTM}`,
  grok: `https://grok.com/?${PROVIDER_QUOTA_UTM}`,
};

export const getProviderUpgradeUrl = (provider?: Provider | null): string | null => {
  if (!provider) return null;
  return PROVIDER_UPGRADE_URLS[provider] ?? null;
};

type ProviderAuthSequenceTable = Record<ProviderAuthMode, Partial<Record<Provider, string[]>>>;

const DEFAULT_AUTH_SEQUENCE = [''];

const AUTH_SEQUENCES = providerAuthSequences as ProviderAuthSequenceTable;

export const buildProviderAuthSequence = (provider: Provider, mode: ProviderAuthMode): string[] => {
  const sequence = AUTH_SEQUENCES[mode]?.[provider];
  if (Array.isArray(sequence) && sequence.length > 0) {
    return [...sequence];
  }
  return [...DEFAULT_AUTH_SEQUENCE];
};

export type ProviderCliStatusSnapshot = {
  claudeCodeLoggedIn?: boolean;
  codexLoggedIn?: boolean;
  geminiCodeLoggedIn?: boolean;
  qwenLoggedIn?: boolean;
  grokLoggedIn?: boolean;
  copilotLoggedIn?: boolean;
} | null;

export const isProviderAuthenticated = (
  provider: Provider | null | undefined,
  cliStatus?: ProviderCliStatusSnapshot,
  providerSettings?: ProviderModelSettings | null
): boolean => {
  if (!provider) return false;

  if (provider === 'ollama' || provider === 'custom' || provider === 'mock') {
    return true;
  }

  switch (provider) {
    case 'aglit': {
      const routeTargets = getAglitRouteTargets(providerSettings);
      return routeTargets.some(target => {
        if (target === 'ollama') {
          return true;
        }
        if (target === 'claude') {
          return Boolean(cliStatus?.claudeCodeLoggedIn);
        }
        if (target === 'codex') {
          return Boolean(cliStatus?.codexLoggedIn);
        }
        if (target === 'gemini') {
          return Boolean(cliStatus?.geminiCodeLoggedIn);
        }
        if (target === 'copilot') {
          return Boolean(cliStatus?.copilotLoggedIn);
        }
        if (target === 'grok') {
          return Boolean(cliStatus?.grokLoggedIn);
        }
        return false;
      });
    }
    case 'claude':
      return Boolean(cliStatus?.claudeCodeLoggedIn);
    case 'codex':
      return Boolean(cliStatus?.codexLoggedIn);
    case 'gemini':
      return Boolean(cliStatus?.geminiCodeLoggedIn);
    case 'qwen':
      return Boolean(cliStatus?.qwenLoggedIn);
    case 'grok':
      return Boolean(cliStatus?.grokLoggedIn);
    case 'copilot':
      return Boolean(cliStatus?.copilotLoggedIn);
    default:
      return false;
  }
};
