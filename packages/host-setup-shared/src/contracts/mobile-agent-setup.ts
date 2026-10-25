import type { CustomerModelAccountView } from './customer-oauth-account';

export type MobileAgentSetupConfiguration = { employeeName: string; provider: 'codex'; model: string; systemPrompt: string };
export type MobileAgentSetupProviderConnection = { provider: 'codex'; source: 'new-login' };
export type MobileAgentSetupState = {
  phase: 'provider' | 'name' | 'ready';
  account: CustomerModelAccountView & { provider: 'codex' };
  draft: { employeeName: string; model: string | null; systemPrompt: string };
};
/** Native-held account/computer capability. IDs and renderer state grant no access. */
export interface MobileAgentSetupAdapter {
  version: 1;
  kind: 'mobile';
  getState(): Promise<MobileAgentSetupState>;
  connectProvider(input: MobileAgentSetupProviderConnection): Promise<unknown>;
  saveConfiguration(input: MobileAgentSetupConfiguration): Promise<unknown>;
  /** Abandon this setup draft; never disconnect another computer's provider account. */
  cancel(): Promise<unknown>;
}
export const mobileAgentSetupConfigurationSchema = {
  type: 'object', additionalProperties: false, required: ['employeeName', 'provider', 'model', 'systemPrompt'],
  properties: {
    employeeName: { type: 'string', minLength: 1, maxLength: 100 }, provider: { const: 'codex' },
    model: { type: 'string', minLength: 1, maxLength: 128 }, systemPrompt: { type: 'string', maxLength: 16000 },
  },
} as const;
export const mobileAgentSetupProviderConnectionSchema = {
  type: 'object', additionalProperties: false, required: ['provider', 'source'],
  properties: { provider: { const: 'codex' }, source: { const: 'new-login' } },
} as const;
const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, maximum: number, empty = false): value is string => typeof value === 'string' && value.length <= maximum && (empty || value.trim().length > 0);
export function parseMobileAgentSetupConfiguration(value: unknown): MobileAgentSetupConfiguration {
  if (!object(value) || Object.keys(value).sort().join(',') !== 'employeeName,model,provider,systemPrompt' ||
      value.provider !== 'codex' || !text(value.employeeName, 100) || !text(value.model, 128) || !text(value.systemPrompt, 16000, true)) throw new Error('Closed mobile setup configuration required');
  return { employeeName: value.employeeName.trim(), provider: 'codex', model: value.model, systemPrompt: value.systemPrompt };
}
export function parseMobileAgentSetupProviderConnection(value: unknown): MobileAgentSetupProviderConnection {
  if (!object(value) || Object.keys(value).sort().join(',') !== 'provider,source' || value.provider !== 'codex' || value.source !== 'new-login') throw new Error('Closed mobile OAuth connection required');
  return { provider: 'codex', source: 'new-login' };
}
export function parseMobileAgentSetupState(value: unknown): MobileAgentSetupState {
  if (!object(value) || Object.keys(value).sort().join(',') !== 'account,draft,phase' || (typeof value.phase !== 'string' || !['provider', 'name', 'ready'].includes(value.phase)) || !object(value.account) || !object(value.draft)) throw new Error('Mobile setup state unavailable');
  const { account, draft } = value;
  if (Object.keys(account).some(key => !['provider', 'status', 'accountId', 'models', 'issue', 'defaultModel'].includes(key)) || account.provider !== 'codex' ||
      (typeof account.status !== 'string' || !['sign-in-required', 'connected', 'unavailable'].includes(account.status)) ||
      (account.accountId !== undefined && !text(account.accountId, 256)) ||
      (account.issue !== undefined && (typeof account.issue !== 'string' || !['provider-setup-required', 'provider-not-supported'].includes(account.issue))) ||
      !Array.isArray(account.models) || account.models.length > 100 || account.models.some(model => !object(model) || Object.keys(model).sort().join(',') !== 'id,name' || !text(model.id, 128) || !text(model.name, 256)) ||
      (account.defaultModel !== undefined && account.defaultModel !== null && (!text(account.defaultModel, 128) || !account.models.some(model => model.id === account.defaultModel))) ||
      Object.keys(draft).sort().join(',') !== 'employeeName,model,systemPrompt' || !text(draft.employeeName, 100, true) || !text(draft.systemPrompt, 16000, true) || (draft.model !== null && !text(draft.model, 128))) throw new Error('Closed mobile setup state required');
  if (new Set(account.models.map(model => model.id)).size !== account.models.length ||
      (value.phase === 'ready' && (account.status !== 'connected' || !text(draft.employeeName, 100) || !account.models.some(model => model.id === draft.model)))) throw new Error('Mobile setup readiness requires a connected model and saved name');
  return value as unknown as MobileAgentSetupState;
}
