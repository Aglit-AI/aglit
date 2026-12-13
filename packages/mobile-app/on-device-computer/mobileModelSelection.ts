import schema from '@aglit-ai/types/schema/mobile-model-selection.schema.json';
import { validateNativeInput } from './schemaValidation';
import type { MobileOAuthProvider } from '../../host-setup-shared/src/contracts/mobile-agent-setup';

export type MobileModelSelection = { provider: MobileOAuthProvider; model: string; useModelProxy: boolean; connectionId: string | null };
export const isMobileTeamPoolId = (id?: string | null): id is string => /^local:team-pool:[a-f0-9]{32}$/.test(id ?? '');
export const mobileLocalAccountId = (provider: MobileOAuthProvider, accountId: string) => `local:phone-oauth:${provider}:${encodeURIComponent(accountId)}`;
export function readMobileLocalAccountId(provider: MobileOAuthProvider, connectionId?: string): string | undefined {
  const prefix = `local:phone-oauth:${provider}:`;
  if (!connectionId?.startsWith(prefix)) return undefined;
  const accountId = decodeURIComponent(connectionId.slice(prefix.length));
  if (!accountId || accountId.length > 256 || mobileLocalAccountId(provider, accountId) !== connectionId) throw Error('Invalid phone account');
  return accountId;
}
export function readMobileModelSelection(value: unknown): MobileModelSelection {
  validateNativeInput(schema, value);
  const selection = value as MobileModelSelection;
  if (selection.useModelProxy ? selection.provider !== 'codex' ||
      !(selection.connectionId?.startsWith('remote:') || isMobileTeamPoolId(selection.connectionId)) : selection.connectionId !== null)
    throw new Error('Choose an available shared model connection');
  return { ...selection };
}
// The pool relays Responses to the account owner. Its model provider is
// distinct from the phone's Codex engine and never selects a local OAuth login.
export function readMobileChatModelSelection(input: {
  provider: unknown; model: unknown; useModelProxy: unknown; connectionId: string | null;
}) {
  const pool = input.useModelProxy === true && isMobileTeamPoolId(input.connectionId);
  if (typeof input.provider !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(input.provider))
    throw new Error('Choose an available model provider');
  const engine = readMobileModelSelection(pool ? { ...input, provider: 'codex' } : input);
  return { engine, poolProvider: pool ? input.provider : undefined };
}
export function mobileModelProxyDevice(selection: MobileModelSelection | null): string | undefined {
  return selection?.useModelProxy && selection.connectionId?.startsWith('remote:') ? selection.connectionId.slice('remote:'.length) : undefined;
}
export function mobileModelPoolId(selection: MobileModelSelection | null): string | undefined {
  return selection?.useModelProxy && isMobileTeamPoolId(selection.connectionId) ? selection.connectionId : undefined;
}
