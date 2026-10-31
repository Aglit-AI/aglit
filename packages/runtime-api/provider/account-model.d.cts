export type AccountModelCatalog = Readonly<{
  models: readonly Readonly<{ id: string; provider: string }>[];
  defaultModel: string | null;
}>;
/** Pure selection over a catalog already admitted by the platform's account authority. */
export function selectCodexAccountModel(options: {
  provider: string;
  model?: string | null;
  catalog: AccountModelCatalog;
}): { provider: 'codex'; model: string };
