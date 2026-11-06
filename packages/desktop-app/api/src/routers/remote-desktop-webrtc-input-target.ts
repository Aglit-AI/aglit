import { getStreamTypeFromAppId } from '@aglit-ai/types';

export type RemoteDesktopInputTargetScope = {
  chatSessionId: string;
  streamId: string;
  registeredDeviceId?: string;
  streamType: 'desktop' | 'app' | 'browser';
};

type DirectWebRtcSessionScope = {
  chatSessionId: string;
  streamId: string;
  employeeId?: string;
  target?: { streamType?: string; registeredDeviceId?: string };
};

const readString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;

const resolveActiveStreamType = (
  stream: Record<string, unknown>
): RemoteDesktopInputTargetScope['streamType'] | null => {
  const explicit = readString(stream.streamType) ?? readString(stream.type);
  if (explicit === 'desktop' || explicit === 'app' || explicit === 'browser') {
    return explicit;
  }
  const appId = readString(stream.appId);
  if (!appId) return null;
  const inferred = getStreamTypeFromAppId(appId);
  return inferred === 'desktop' || inferred === 'app' || inferred === 'browser' ? inferred : null;
};

export const isAuthorizedRemoteDesktopInputTarget = (input: {
  activeStream: Record<string, unknown> | null;
  chatSessionId: string;
  directSession: DirectWebRtcSessionScope | null;
  requestEmployeeId: string;
  target: RemoteDesktopInputTargetScope;
}): boolean => {
  if (input.target.chatSessionId !== input.chatSessionId) return false;
  if (input.directSession) {
    return (
      input.directSession.chatSessionId === input.chatSessionId &&
      input.directSession.streamId === input.target.streamId &&
      input.directSession.target?.streamType === input.target.streamType &&
      input.directSession.target?.registeredDeviceId === input.target.registeredDeviceId &&
      (!input.target.registeredDeviceId || input.directSession.employeeId === input.requestEmployeeId)
    );
  }

  // Registered devices require the persisted signaling binding. A generic active
  // stream cannot authorize a selected phone or a retired device session.
  if (input.target.registeredDeviceId) return false;

  const stream = input.activeStream;
  if (!stream || readString(stream.status) !== 'running') return false;
  const streamSessionId = readString(stream.sessionId);
  const streamEmployeeId = readString(stream.employeeId);
  const streamId = readString(stream.streamId);
  if (streamSessionId && streamSessionId !== input.chatSessionId) return false;
  if (streamEmployeeId && streamEmployeeId !== input.requestEmployeeId) return false;
  if (streamId && streamId !== input.target.streamId) return false;
  return resolveActiveStreamType(stream) === input.target.streamType;
};
