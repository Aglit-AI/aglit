export type ProviderSelectionModel = { id: string; name: string; provider?: string };
export type ProviderSelectionOption = {
  id: string; label: string; available: boolean; connected?: boolean; accountSetupRequired?: boolean;
};
/** Availability comes from native capabilities or authenticated, admitted proxy catalogs. */
export function availableProviderChoices(options: readonly ProviderSelectionOption[]) {
  return options.filter(option => option.available);
}
export function selectedAccountModel(account: {
  status: string; models: readonly { id: string }[]; defaultModel?: string | null;
} | undefined, preferred?: string | null): string | null {
  if (account?.status !== 'connected') return null;
  if (preferred && account.models.some(model => model.id === preferred)) return preferred;
  return account.models.some(model => model.id === account.defaultModel) ? account.defaultModel! : null;
}
