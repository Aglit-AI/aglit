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
export function mobileModelProxyDevice(selection: MobileModelSelection | null): string | undefined {
  return selection?.useModelProxy && selection.connectionId?.startsWith('remote:') ? selection.connectionId.slice('remote:'.length) : undefined;
}
export function mobileModelPoolId(selection: MobileModelSelection | null): string | undefined {
  return selection?.useModelProxy && isMobileTeamPoolId(selection.connectionId) ? selection.connectionId : undefined;
}
