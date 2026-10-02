import {
  MOBILE_REMOTE_ROUTE_CHANGED_MESSAGE_TYPE,
  type MobileRemoteRouteChangedMessage,
  type RemoteRouteView,
} from "@aglit-ai/types";

export type MobileEmployeeRouteTarget =
  MobileRemoteRouteChangedMessage["route"] & {
    deviceId: string;
    workspaceId: string;
  };

const REMOTE_ROUTE_VIEWS = new Set<RemoteRouteView>([
  "new-chat",
  "home",
  "chat",
  "tasks",
  "container",
  "computer",
  "terminal",
  "file-editor",
]);

const nullableString = (value: unknown): value is string | null =>
  value === null || typeof value === "string";

export const parseMobileEmployeeRouteTarget = (
  value: unknown,
): MobileEmployeeRouteTarget | null => {
  if (!value || typeof value !== "object") {
    return null;
  }
  const message = value as Record<string, unknown>;
  if (
    message.type !== MOBILE_REMOTE_ROUTE_CHANGED_MESSAGE_TYPE ||
    !message.route ||
    typeof message.route !== "object"
  ) {
    return null;
  }
  const route = message.route as Record<string, unknown>;
  const deviceId =
    typeof route.deviceId === "string" ? route.deviceId.trim() : "";
  const workspaceId =
    typeof route.workspaceId === "string" ? route.workspaceId.trim() : "";
  if (
    !deviceId ||
    !workspaceId ||
    !REMOTE_ROUTE_VIEWS.has(route.view as RemoteRouteView) ||
    (route.mode !== "text" && route.mode !== "voice") ||
    !nullableString(route.sessionId) ||
    !nullableString(route.agentId) ||
    !nullableString(route.sessionInitAgentId)
  ) {
    return null;
  }
  return {
    deviceId,
    workspaceId,
    view: route.view as RemoteRouteView,
    sessionId: route.sessionId?.trim() || null,
    mode: route.mode,
    agentId: route.agentId?.trim() || null,
    sessionInitAgentId: route.sessionInitAgentId?.trim() || null,
  };
};

export const deliverMobileEmployeeRouteTarget = (
  value: unknown,
  onRouteChanged: ((route: MobileEmployeeRouteTarget) => void) | undefined,
): boolean => {
  const route = parseMobileEmployeeRouteTarget(value);
  if (!route || typeof onRouteChanged !== "function") {
    return false;
  }
  onRouteChanged(route);
  return true;
};

export const isMobileEmployeeRouteTargetChange = (
  route: MobileEmployeeRouteTarget,
  current: {
    deviceId: string | null | undefined;
    workspaceId: string | null | undefined;
  },
): boolean =>
  current.deviceId?.trim() !== route.deviceId ||
  current.workspaceId?.trim() !== route.workspaceId;

/** A stale initialization hint or previous employee must not replace the route owner. */
export function resolveMobileEmployeeRouteAgentId(
  route: MobileEmployeeRouteTarget,
  previous: {
    agentId?: string | null;
    deviceId?: string | null;
    workspaceId?: string | null;
  } | null,
): string {
  const explicitAgentId =
    route.agentId?.trim() || route.sessionInitAgentId?.trim();
  if (explicitAgentId) return explicitAgentId;
  return previous && !isMobileEmployeeRouteTargetChange(route, previous)
    ? previous.agentId?.trim() || ""
    : "";
}
