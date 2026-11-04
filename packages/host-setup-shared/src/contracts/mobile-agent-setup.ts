import type { CustomerModelAccountView } from './customer-oauth-account';

// Match the desktop provider login window, including interactive MFA.
export const MOBILE_PROVIDER_SIGN_IN_TIMEOUT_MS = 10 * 60 * 1000;

export const mobileOAuthProviders = ['codex', 'claude', 'grok', 'muse'] as const;
export type MobileOAuthProvider = typeof mobileOAuthProviders[number];
export type MobileAgentSetupStateInput = { provider: MobileOAuthProvider };
export type MobileAgentSetupConfiguration = { employeeName: string; provider: MobileOAuthProvider; model: string; systemPrompt: string };
export type MobileAgentSetupProviderConnection = { provider: MobileOAuthProvider; source: 'new-login' };
export type MobileProviderAccount = { id: string; label: string; selected: boolean };
export type MobileProviderAccountSelection = { provider: MobileOAuthProvider; accountId: string };
export type MobileAgentSetupState = {
  phase: 'provider' | 'name' | 'ready';
  account: CustomerModelAccountView & { provider: MobileOAuthProvider };
  accounts?: MobileProviderAccount[];
  capabilities?: { provider: MobileOAuthProvider; supported: boolean }[];
  draft: { employeeName: string; provider?: MobileOAuthProvider; model: string | null; systemPrompt: string };
};
/** Native-held account/computer capability. IDs and renderer state grant no access. */
export interface MobileAgentSetupAdapter {
  version: 1;
  kind: 'mobile';
  getState(input?: MobileAgentSetupStateInput): Promise<MobileAgentSetupState>;
  connectProvider(input: MobileAgentSetupProviderConnection): Promise<unknown>;
  selectAccount?(input: MobileProviderAccountSelection): Promise<unknown>;
  saveConfiguration(input: MobileAgentSetupConfiguration): Promise<unknown>;
  /** Release a Models settings draft without navigating away from the computer. */
  resetProviderSelection?(): Promise<void>;
  /** Abandon this setup draft; never disconnect another computer's provider account. */
  cancel(): Promise<unknown>;
}
export const mobileAgentSetupConfigurationSchema = {
  type: 'object', additionalProperties: false, required: ['employeeName', 'provider', 'model', 'systemPrompt'],
  properties: {
    employeeName: { type: 'string', minLength: 1, maxLength: 100 }, provider: { enum: mobileOAuthProviders },
    model: { type: 'string', minLength: 1, maxLength: 128 }, systemPrompt: { type: 'string', maxLength: 16000 },
  },
} as const;
export const mobileAgentSetupProviderConnectionSchema = {
  type: 'object', additionalProperties: false, required: ['provider', 'source'],
  properties: { provider: { enum: mobileOAuthProviders }, source: { const: 'new-login' } },
} as const;
export const mobileAgentSetupStateInputSchema = { type: 'object', additionalProperties: false, required: ['provider'], properties: { provider: { enum: mobileOAuthProviders } } } as const;
const provider = (value: unknown): value is MobileOAuthProvider => typeof value === 'string' && mobileOAuthProviders.some(item => item === value);
export function parseMobileAgentSetupStateInput(value: unknown): MobileAgentSetupStateInput | undefined {
  if (value === undefined) return undefined;
  if (!object(value) || Object.keys(value).join(',') !== 'provider' || !provider(value.provider)) throw new Error('Closed mobile setup provider selector required');
  return { provider: value.provider };
}
const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, maximum: number, empty = false): value is string => typeof value === 'string' && value.length <= maximum && (empty || value.trim().length > 0);
export function parseMobileAgentSetupConfiguration(value: unknown): MobileAgentSetupConfiguration {
  if (!object(value) || Object.keys(value).sort().join(',') !== 'employeeName,model,provider,systemPrompt' ||
      !provider(value.provider) || !text(value.employeeName, 100) || !text(value.model, 128) || !text(value.systemPrompt, 16000, true)) throw new Error('Closed mobile setup configuration required');
  return { employeeName: value.employeeName.trim(), provider: value.provider, model: value.model, systemPrompt: value.systemPrompt };
}
export function parseMobileAgentSetupProviderConnection(value: unknown): MobileAgentSetupProviderConnection {
  if (!object(value) || Object.keys(value).sort().join(',') !== 'provider,source' || !provider(value.provider) || value.source !== 'new-login') throw new Error('Closed mobile OAuth connection required');
  return { provider: value.provider, source: 'new-login' };
}
export function parseMobileProviderAccounts(value: unknown): MobileProviderAccount[] {
  if (!Array.isArray(value) || value.length > 32 || value.some(account => !object(account) ||
      Object.keys(account).sort().join(',') !== 'id,label,selected' || !text(account.id, 256) ||
      !/^[A-Za-z0-9._:-]+$/.test(account.id as string) || !text(account.label, 256) || typeof account.selected !== 'boolean') ||
      new Set(value.map(account => account.id)).size !== value.length || value.filter(account => account.selected).length > 1)
    throw new Error('Native provider accounts unavailable');
  return value as MobileProviderAccount[];
}
export function parseMobileProviderAccountSelection(value: unknown): MobileProviderAccountSelection {
  if (!object(value) || Object.keys(value).sort().join(',') !== 'accountId,provider' || !provider(value.provider) ||
      !text(value.accountId, 256) || !/^[A-Za-z0-9._:-]+$/.test(value.accountId)) throw new Error('Closed native account selection required');
  return { provider: value.provider, accountId: value.accountId };
}
export function parseMobileAgentSetupState(value: unknown): MobileAgentSetupState {
  if (!object(value) || Object.keys(value).some(key => !['account', 'accounts', 'capabilities', 'draft', 'phase'].includes(key)) || (typeof value.phase !== 'string' || !['provider', 'name', 'ready'].includes(value.phase)) || !object(value.account) || !object(value.draft)) throw new Error('Mobile setup state unavailable');
  if (value.accounts !== undefined) parseMobileProviderAccounts(value.accounts);
  const { account, draft } = value;
  if (Object.keys(account).some(key => !['provider', 'status', 'accountId', 'models', 'issue', 'defaultModel'].includes(key)) || !provider(account.provider) ||
      (typeof account.status !== 'string' || !['sign-in-required', 'connected', 'unavailable'].includes(account.status)) ||
      (account.accountId !== undefined && !text(account.accountId, 256)) ||
      (account.issue !== undefined && (typeof account.issue !== 'string' || !['provider-setup-required', 'provider-not-supported'].includes(account.issue))) ||
      !Array.isArray(account.models) || account.models.length > 512 || account.models.some(model => !object(model) || Object.keys(model).sort().join(',') !== 'id,name' || !text(model.id, 128) || !text(model.name, 256)) ||
      (account.defaultModel !== undefined && account.defaultModel !== null && (!text(account.defaultModel, 128) || !account.models.some(model => model.id === account.defaultModel))) ||
      Object.keys(draft).some(key => !['employeeName', 'provider', 'model', 'systemPrompt'].includes(key)) || (draft.provider !== undefined && !provider(draft.provider)) || !text(draft.employeeName, 100, true) || !text(draft.systemPrompt, 16000, true) || (draft.model !== null && !text(draft.model, 128))) throw new Error('Closed mobile setup state required');
  if (value.capabilities !== undefined && (!Array.isArray(value.capabilities) || value.capabilities.length > mobileOAuthProviders.length || value.capabilities.some(item => !object(item) || Object.keys(item).sort().join(',') !== 'provider,supported' || !provider(item.provider) || typeof item.supported !== 'boolean') || new Set(value.capabilities.map(item => item.provider)).size !== value.capabilities.length)) throw new Error('Closed native provider capabilities required');
  const supported = value.capabilities === undefined ? account.provider === 'codex' :
    Array.isArray(value.capabilities) && value.capabilities.some(item => item.provider === account.provider && item.supported);
  if (account.status === 'connected' && !supported) throw new Error('Connected provider requires native support');
  if (new Set(account.models.map(model => model.id)).size !== account.models.length ||
      (value.phase === 'ready' && (account.status !== 'connected' || (draft.provider ?? 'codex') !== account.provider || !text(draft.employeeName, 100) || !account.models.some(model => model.id === draft.model)))) throw new Error('Mobile setup readiness requires a connected model and saved name');
  return value as unknown as MobileAgentSetupState;
}
