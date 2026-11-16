import { buildRemoteBrowserRoutePath } from './generated/runtime-api-types';

/** The device is optional; the employee's enrolled computer is the default. */
export function buildEmployeeChatPath(employeeId: string, options?: {
  sessionId?: string | null;
  deviceId?: string | null;
}): string {
  const path = options?.sessionId
    ? buildRemoteBrowserRoutePath('employeeChatSession', { employeeId, sessionId: options.sessionId })
    : buildRemoteBrowserRoutePath('employeeChat', { employeeId });
  return options?.deviceId ? `${path}?${new URLSearchParams({ deviceId: options.deviceId })}` : path;
}

export function buildNativeEmployeeChatLink(employeeId: string, options?: Parameters<typeof buildEmployeeChatPath>[1]): string {
  return 'aglit-ai:/' + buildEmployeeChatPath(employeeId, options);
}
