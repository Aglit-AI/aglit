import { isMobileNativeRuntimeView } from '../api/private-native-runtime';

/** Keep all routing identity together when leaving a concrete conversation. */
export function buildRemoteChatReturnRoute(
  scope: {
    employeeId?: string | null;
    deviceId?: string | null;
  },
  view: "new-chat" | "tasks" = "new-chat",
) {
  const employeeId = scope.employeeId?.trim() || null;
  return {
    view,
    sessionId: null,
    employeeId,
    sessionInitEmployeeId: employeeId,
    deviceId: isMobileNativeRuntimeView() ? null : scope.deviceId?.trim() || null,
  };
}
