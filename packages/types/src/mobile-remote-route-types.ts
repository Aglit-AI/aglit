import type { ChatUIMode } from './session-chat-types';

export const REMOTE_ROUTE_CHANGED_EVENT = 'aglit:remote-route-change' as const;
export const MOBILE_REMOTE_ROUTE_CHANGED_MESSAGE_TYPE = 'mobileRemoteRouteChanged' as const;

export type RemoteRouteView =
  | 'new-chat'
  | 'home'
  | 'chat'
  | 'tasks'
  | 'container'
  | 'computer'
  | 'terminal'
  | 'file-editor';

export type RemoteRouteIdentity = {
  deviceId: string | null;
  workspaceId: string | null;
  view: RemoteRouteView;
  sessionId: string | null;
  mode: ChatUIMode;
  agentId: string | null;
  sessionInitAgentId: string | null;
};

export type RemoteRouteChangedEventDetail = {
  route: RemoteRouteIdentity;
  navigation: 'push' | 'replace' | 'hydrate';
};

export type MobileRemoteRouteChangedMessage = {
  type: typeof MOBILE_REMOTE_ROUTE_CHANGED_MESSAGE_TYPE;
  route: Omit<RemoteRouteIdentity, 'workspaceId'>;
};
