import { buildRemoteBrowserRoutePath, matchRemoteBrowserRoute, REMOTE_ROUTE_PATTERNS, type RemoteBrowserRouteParamsMap } from './generated/runtime-api-types';

export const CHAT_ROUTE_PATH = REMOTE_ROUTE_PATTERNS.employeeChat;

export function isChatRoutePath(pathname: string): boolean {
  return pathname === CHAT_ROUTE_PATH || pathname === `${CHAT_ROUTE_PATH}/`;
}

export function parseChatRoute(pathname: string, searchParams: Pick<URLSearchParams, 'get'>) {
  if (!isChatRoutePath(pathname)) return null;
  const params = matchRemoteBrowserRoute(pathname, searchParams)?.params as RemoteBrowserRouteParamsMap['employeeChat'] | undefined;
  return {
    employeeId: params?.employeeId ?? null,
    sessionId: params?.sessionId ?? null,
    deviceId: params?.deviceId ?? null,
  };
}

/** The device is optional; the employee's enrolled computer is the default. */
export function buildEmployeeChatPath(employeeId: string, options?: {
  sessionId?: string | null;
  deviceId?: string | null;
}): string {
  return buildRemoteBrowserRoutePath('employeeChat', {
    employeeId,
    sessionId: options?.sessionId ?? undefined,
    deviceId: options?.deviceId ?? undefined,
  });
}

export function buildNativeEmployeeChatLink(employeeId: string, options?: Parameters<typeof buildEmployeeChatPath>[1]): string {
  return 'aglit-ai:/' + buildEmployeeChatPath(employeeId, options);
}

/** Routing identity for an existing chat on an explicitly selected device. */
export type ChatSessionTarget = Readonly<{
  employeeId: string;
  sessionId: string;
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
