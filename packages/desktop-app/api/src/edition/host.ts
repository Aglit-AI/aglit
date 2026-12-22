/** Runtime helpers that hold per-process state. The team edition reads them here, so a build has one copy. */
export { getLocalSessionDeviceId, readStoredSquadCreationScope } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
export const loadCodexModelCatalog = () => import('@aglit-ai/runtime-api/provider/codex-model-catalog');
