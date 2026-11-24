import { memo } from 'react';

import type { Provider } from '@aglit-ai/types';

import {
  selectScopedConversation,
  useSessionConversationStore,
} from '../../../stores/sessionConversationStore';
import { resolveSessionTaskId } from '../../../utils/persistedTaskTitle';
import { TaskSettingsCard } from '../TaskSettingsCard';
import { UsageSummary } from '../shared/UsageSummary';

export interface SessionConfigSummary {
  /** Display label for the provider (e.g., "Google", "Anthropic") */
  provider: string | null;
  /** Raw provider type for logo lookup (e.g., "gemini", "claude") */
  providerRaw: Provider | null;
  model: string | null;
  visionProvider: string | null;
  visionProviderRaw: Provider | null;
  visionModel: string | null;
  agentVersion: string | null;
  agentName: string | null;
  teamEnergy?: TeamEnergySummary | null;
}

export interface TeamEnergyWindowSummary {
  label: string;
  usedPercent?: number | null;
  remainingLabel?: string | null;
  resetLabel?: string | null;
}

export interface TeamEnergySummary {
  poolName?: string | null;
  allocatedLabel?: string | null;
  fiveHour?: TeamEnergyWindowSummary | null;
  weekly?: TeamEnergyWindowSummary | null;
}

interface SessionDetailsTabProps {
  taskId?: string;
  displaySessionId: string;
  employeeId?: string | null;
  deviceId?: string | null;
}

export const SessionDetailsTab = memo(function SessionDetailsTab({
  taskId,
  displaySessionId,
  employeeId,
  deviceId,
}: SessionDetailsTabProps) {
  const currentSession = useSessionConversationStore(
    state => selectScopedConversation(state.conversations, displaySessionId, { employeeId, deviceId })
  );
  const linkedTaskId = taskId || resolveSessionTaskId(currentSession);

  const taskEmployeeId = employeeId || currentSession?.employeeId;
  const usage = currentSession?.sessionContext?.usage;

  return (
    <div className="space-y-4">
      {usage && <UsageSummary title="Chat usage" usage={usage} />}
      {linkedTaskId && taskEmployeeId && (
        <TaskSettingsCard taskId={linkedTaskId} sessionId={displaySessionId} employeeId={taskEmployeeId} deviceId={deviceId} />
      )}
    </div>
  );
});
