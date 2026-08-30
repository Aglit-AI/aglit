import { getStreamTypeFromAppId } from '@aglit-ai/types';

export type RemoteDesktopInputTargetScope = {
  chatSessionId: string;
  streamId: string;
  streamType: 'desktop' | 'app' | 'browser';
};

type DirectWebRtcSessionScope = {
  chatSessionId: string;
  streamId: string;
  target?: { streamType?: string };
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
  requestAgentId: string;
  target: RemoteDesktopInputTargetScope;
}): boolean => {
  if (input.target.chatSessionId !== input.chatSessionId) return false;
  if (input.directSession) {
    return (
      input.directSession.chatSessionId === input.chatSessionId &&
      input.directSession.streamId === input.target.streamId &&
      input.directSession.target?.streamType === input.target.streamType
    );
  }

  const stream = input.activeStream;
  if (!stream || readString(stream.status) !== 'running') return false;
  const streamSessionId = readString(stream.sessionId);
  const streamAgentId = readString(stream.agentId);
  const streamId = readString(stream.streamId);
  if (streamSessionId && streamSessionId !== input.chatSessionId) return false;
  if (streamAgentId && streamAgentId !== input.requestAgentId) return false;
  if (streamId && streamId !== input.target.streamId) return false;
  return resolveActiveStreamType(stream) === input.target.streamType;
};
