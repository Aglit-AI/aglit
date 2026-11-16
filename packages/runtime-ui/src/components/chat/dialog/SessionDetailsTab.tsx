import { memo } from 'react';

import type { Provider } from '@aglit-ai/types';

import {
  selectScopedConversation,
  useSessionConversationStore,
} from '../../../stores/sessionConversationStore';
import { resolveSessionTaskId } from '../../../utils/persistedTaskTitle';
import { TaskProjectSettingsCard } from '../TaskProjectSettingsCard';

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

/** Contextual task/project controls; chat preferences live in their dedicated tabs. */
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
  if (!linkedTaskId || !taskEmployeeId) return null;

  return (
    <TaskProjectSettingsCard
      taskId={linkedTaskId}
      sessionId={displaySessionId}
      employeeId={taskEmployeeId}
      deviceId={deviceId}
    />
  );
});
