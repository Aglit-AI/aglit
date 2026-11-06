export const customerOAuthProviders = ['grok', 'muse', 'antigravity', 'claude'] as const;
export type CustomerOAuthProvider = typeof customerOAuthProviders[number];
// Both providers use the pinned native helper's real OAuth flow. Muse uses
// Meta's browser verification grant; Antigravity uses Google's code callback.
// Provider readiness still requires a verified connected account and catalog.
export const customerOAuthDeviceOnlyProviders: readonly CustomerOAuthProvider[] = [];
export const customerOAuthUnsupportedProviders: readonly CustomerOAuthProvider[] = [];
export type CustomerOAuthAccountRequest = { provider: CustomerOAuthProvider; mode: 'connect' | 'refresh' };
export type CustomerOAuthCodeRequest = {provider:'grok';code:string};
export const customerOAuthCodeRequestSchema={type:'object',additionalProperties:false,required:['provider','code'],properties:{provider:{const:'grok'},code:{type:'string',minLength:1,maxLength:8192,pattern:'^[A-Za-z0-9_-]+$'}}} as const;
export function parseCustomerOAuthCodeRequest(input:unknown):CustomerOAuthCodeRequest{
  const v=input as CustomerOAuthCodeRequest;
  if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!=='code,provider'||v.provider!=='grok'||typeof v.code!=='string'||! /^[A-Za-z0-9_-]{1,8192}$/.test(v.code))throw Error('Invalid OAuth completion code');
  return {provider:'grok',code:v.code};
}
export type CustomerModelAccountView = {
  provider: CustomerOAuthProvider | 'codex';
  status: 'sign-in-required' | 'connected' | 'unavailable';
  accountId?: string;
  models: { id: string; name: string }[];
  issue?: 'provider-setup-required' | 'provider-not-supported';
  defaultModel?: string | null;
};
export type CustomerOAuthAccountView = CustomerModelAccountView & { provider: CustomerOAuthProvider };
export const customerOAuthAccountRequestSchema = {
  type: 'object', additionalProperties: false, required: ['provider', 'mode'],
  properties: { provider: { enum: customerOAuthProviders }, mode: { enum: ['connect', 'refresh'] } },
} as const;
export function parseCustomerOAuthAccountRequest(input: unknown): CustomerOAuthAccountRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid provider connection request');
  const value = input as Record<string, unknown>;
  if (Object.keys(value).sort().join(',') !== 'mode,provider' ||
      !customerOAuthProviders.some(provider => provider === value.provider) ||
      (value.mode !== 'connect' && value.mode !== 'refresh')) throw new Error('Invalid provider connection request');
  return { provider: value.provider as CustomerOAuthProvider, mode: value.mode };
}
