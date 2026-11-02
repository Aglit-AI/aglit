export type AccountModelCatalog = Readonly<{
  models: readonly Readonly<{ id:string;provider:string }>[];
  defaultModel:string|null;
}>;
export function resolveModelProxyPreference(options:{session?:boolean;agent?:boolean;provider?:string}):boolean;
export function resolveModelExecutionSelection(options:{provider:string;model?:string|null;catalog:AccountModelCatalog;useModelProxy?:boolean}):{
  harnessProvider:'codex';provider:string;model:string;useModelProxy:boolean;
};
export function selectCodexAccountModel(options:{provider:string;model?:string|null;catalog:AccountModelCatalog}):{provider:'codex';model:string};
