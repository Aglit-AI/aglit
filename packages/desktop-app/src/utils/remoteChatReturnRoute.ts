import { isMobileNativeRuntimeView } from '../api/private-native-runtime';

/** Keep all routing identity together when leaving a concrete conversation. */
export function buildRemoteChatReturnRoute(
  scope: {
    agentId?: string | null;
    deviceId?: string | null;
  },
  view: "new-chat" | "tasks" = "new-chat",
) {
  const agentId = scope.agentId?.trim() || null;
  return {
    view,
    sessionId: null,
    agentId,
    sessionInitAgentId: agentId,
    deviceId: isMobileNativeRuntimeView() ? null : scope.deviceId?.trim() || null,
  };
}
