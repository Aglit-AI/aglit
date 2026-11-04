import { useAgentConfigStore } from '../../stores/agentConfigStore';
import { DeferredSettingsDialog } from '../chat/dialog/DeferredSettingsDialog';

const loadAgentMemoryDialog = () => import('../chat/dialog/AgentMemoryDialog')
  .then(module => ({ default: module.AgentMemoryDialog }));

/** Retained pages share one settings portal; hidden page headers cannot own overlays. */
export function AgentConfigDialogHost() {
  const target = useAgentConfigStore(state => state.target);
  const isOpen = useAgentConfigStore(state => state.isOpen);
  const close = useAgentConfigStore(state => state.close);
  if (!target || !isOpen) return null;
  return <DeferredSettingsDialog key={JSON.stringify([target.agentId, target.device?.deviceId])}
    onClose={close} load={loadAgentMemoryDialog} dialogProps={{
      isOpen, onClose: close, agentId: target.agentId,
      targetDeviceId: target.device?.deviceId,
      agentName: target.agentName ?? undefined,
      initialAgentConfig: target.initialAgentConfig ?? null,
      equipmentDevices: target.device ? [target.device] : [],
    }} />;
}
