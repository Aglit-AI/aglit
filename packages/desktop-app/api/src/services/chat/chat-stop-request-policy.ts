export const EXPLICIT_CHAT_STOP_SOURCES = ['stop_button', 'voice_stop'] as const;

export type ExplicitChatStopSource = (typeof EXPLICIT_CHAT_STOP_SOURCES)[number];

export type TransientChatLifecycleOrigin =
  | 'renderer_unmount'
  | 'vite_reload'
  | 'sse_disconnect'
  | 'webrtc_disconnect'
  | 'proxy_timeout';

export const parseExplicitChatStopSource = (value: unknown): ExplicitChatStopSource | null =>
  typeof value === 'string' &&
  EXPLICIT_CHAT_STOP_SOURCES.includes(value as ExplicitChatStopSource)
    ? (value as ExplicitChatStopSource)
    : null;

export const runExplicitChatStop = async <T>(
  source: unknown,
  stop: (source: ExplicitChatStopSource) => Promise<T>
): Promise<{ accepted: false } | { accepted: true; result: T }> => {
  const explicitSource = parseExplicitChatStopSource(source);
  if (!explicitSource) {
    return { accepted: false };
  }
  return {
    accepted: true,
    result: await stop(explicitSource),
  };
};
