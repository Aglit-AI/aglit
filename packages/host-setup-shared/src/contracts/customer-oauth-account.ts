export const customerOAuthProviders = ['grok', 'muse', 'antigravity', 'claude'] as const;
export type CustomerOAuthProvider = typeof customerOAuthProviders[number];
// Pinned CLIProxyAPI 8.0.39 Meta auth-url route starts a device flow:
// https://github.com/router-for-me/CLIProxyAPI/blob/ceb045a129d43f805e93a5e4aef3a59b108f34f7/internal/api/handlers/management/auth_files_provider_oauth.go#L630
// Keep existing accounts usable without offering a fresh device connection.
// Grok instead uses its official browser authorization-code + PKCE flow.
export const customerOAuthDeviceOnlyProviders = ['muse'] as const;
// Consumer Antigravity logins cannot be used by third-party agents:
// https://antigravity.google/docs/faq/#why-cant-i-use-third-party-software-such-as-claude-code-openclaw-or-opencode-with-my-antigravity-login
export const customerOAuthUnsupportedProviders = ['antigravity'] as const;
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
