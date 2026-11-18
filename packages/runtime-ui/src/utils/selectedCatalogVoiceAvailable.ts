import type { RuntimeApi } from '@aglit-ai/types';

export function selectedCatalogVoiceAvailable(catalog: RuntimeApi.GetAgentModelCatalogOutput,
  provider?: string | null, connectionId?: string | null): boolean {
  if (!catalog?.success || !Array.isArray(catalog.accounts) || !catalog.settings) throw Error('Voice account catalog unavailable');
  if (catalog.settings.voiceConnectionId) {
    const voiceAccount = catalog.accounts.find(account => account.id === catalog.settings.voiceConnectionId);
    return Boolean(voiceAccount?.available && voiceAccount.native_voice === true);
  }
  const selected = connectionId || catalog.settings.connectionId;
  if (!selected) return false;
  const account = catalog.accounts.find(account => account.id === selected);
  return Boolean(account?.available && account.native_voice === true &&
    (!provider || provider === 'system' || account.models.some(model => model.provider === provider)));
}
