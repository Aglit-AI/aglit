import type { RuntimeApi, SessionConversation, ToolExecutionRecord } from '@aglit-ai/types';

export type SharedChatConversation = {
  participant: RuntimeApi.ChatDesktopParticipant;
  workspaceId: string;
  conversation: SessionConversation;
};

export type SharedChatSource = {
  sessionId: string;
  agentId: string;
  deviceId: string;
  workspaceId: string;
};

export function getSharedChatSource(record: { metadata?: unknown } | null): SharedChatSource | null {
  const metadata = record?.metadata as Record<string, unknown> | undefined;
  const source = metadata?.sharedChatSource as SharedChatSource | undefined;
  return source && ['sessionId', 'agentId', 'deviceId', 'workspaceId'].every(
    key => typeof source[key as keyof SharedChatSource] === 'string' && source[key as keyof SharedChatSource].trim()
  ) ? source : null;
}

/** Presentation references only; requests still pass through normal runtime authorization. */
export function scopeSharedChatConversation(shared: SharedChatConversation): SessionConversation {
  const { participant, workspaceId, conversation } = shared;
  const sharedChatSource = {
    sessionId: participant.sessionId, agentId: participant.agentId,
    deviceId: participant.deviceId, workspaceId,
  };
  const author = { kind: 'agent' as const, id: participant.agentId, displayName: participant.displayName };
  const scopeTool = (tool: ToolExecutionRecord): ToolExecutionRecord => ({
    ...tool, result: scopeSharedChatAssets(tool.result, sharedChatSource), metadata: { ...tool.metadata, sharedChatSource, author },
  });
  return {
    ...conversation,
    agentName: participant.displayName,
    messages: (conversation.messages ?? []).map(message => ({
      ...scopeSharedChatAssets(message, sharedChatSource),
      metadata: {
        ...message.metadata, sharedChatSource,
        ...(message.role === 'assistant' ? { author } : {}),
      },
      ...('tools' in message && Array.isArray(message.tools)
        ? { tools: message.tools.map(scopeTool) } : {}),
    })),
    toolExecutions: conversation.toolExecutions?.map(scopeTool),
  };
}

/** Preserve asset paths and their original session, while making device routing explicit. */
export function scopeSharedChatAssets<T>(value: T, scope: SharedChatSource): T {
  if (typeof value === 'string') {
    return value.replace(/(^|[\s("'])((?:\/api)?\/session-assets\/[^\s"'<>`)\]]+)/g, (_match, prefix, asset) => {
      const parsed = new URL(asset, 'https://session-asset.invalid');
      for (const [key, item] of Object.entries(scope)) parsed.searchParams.set(key, item);
      return `${prefix}${parsed.pathname}${parsed.search}${parsed.hash}`;
    }) as T;
  }
  if (Array.isArray(value)) return value.map(item => scopeSharedChatAssets(item, scope)) as T;
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) =>
      [key, scopeSharedChatAssets(item, scope)]
    )) as T;
  }
  return value;
}
