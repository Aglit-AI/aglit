import { buildRemoteBrowserRoutePath, type RemoteBrowserRouteParamsMap } from './generated/runtime-api-types';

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

/** Routing identity for an existing chat on an explicitly selected device. */
export type ChatSessionTarget = Readonly<RemoteBrowserRouteParamsMap['employeeChatSession'] & {
  deviceId: string;
}>;

export function readChatSessionTarget(value: Partial<Record<keyof ChatSessionTarget, unknown>>): ChatSessionTarget | null {
  const { deviceId, employeeId, sessionId } = value;
  if (typeof deviceId !== 'string' || !deviceId.trim() ||
      typeof employeeId !== 'string' || !employeeId.trim() ||
      typeof sessionId !== 'string' || !sessionId.trim()) return null;
  return { deviceId: deviceId.trim(), employeeId: employeeId.trim(), sessionId: sessionId.trim() };
}

export function buildChatSessionPath(target: ChatSessionTarget): string {
  return buildEmployeeChatPath(target.employeeId, target);
}

export function buildNativeChatSessionLink(target: ChatSessionTarget): string {
  return buildNativeEmployeeChatLink(target.employeeId, target);
}
