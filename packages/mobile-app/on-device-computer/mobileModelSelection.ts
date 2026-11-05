import schema from '@aglit-ai/types/schema/mobile-model-selection.schema.json';
import { validateNativeInput } from './schemaValidation';
import type { MobileOAuthProvider } from '../../host-setup-shared/src/contracts/mobile-agent-setup';

export type MobileModelSelection = { provider: MobileOAuthProvider; model: string; useModelProxy: boolean; connectionId: string | null };
export function readMobileModelSelection(value: unknown): MobileModelSelection {
  validateNativeInput(schema, value);
  const selection = value as MobileModelSelection;
  if (selection.useModelProxy ? selection.provider !== 'codex' || !selection.connectionId?.startsWith('remote:') : selection.connectionId !== null)
    throw new Error('Choose an available shared model connection');
  return { ...selection };
}
export function mobileModelProxyDevice(selection: MobileModelSelection | null): string | undefined {
  return selection?.useModelProxy ? selection.connectionId!.slice('remote:'.length) : undefined;
}
