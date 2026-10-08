import type { getRuntimeAPI } from '../api/runtime-api';
import type { ChatRouteScope } from './chatRouteTarget';
import type { SessionConversation } from '@aglit-ai/types';
import { INITIAL_LATEST_TOOL_EXECUTION_LIMIT } from '../constants/sessionHistoryPagination';
import { deleteRecentChatSnapshot, readRecentChatSnapshot } from './recentChatSnapshotCache';

export type AuthorizedChatHistorySnapshot = {
  conversation: SessionConversation;
  freshHistory: boolean;
};

/** Route authorization checks must bypass prior authorized read coalescing. */
export async function readChatRouteSession(
  api: Pick<ReturnType<typeof getRuntimeAPI>, 'getChat'>,
  sessionId: string,
  scope: ChatRouteScope,
  history?: {
    account: string | null;
    cachedConversation?: SessionConversation | null;
    onAuthorized: (snapshot: AuthorizedChatHistorySnapshot) => void;
  }
): Promise<boolean> {
  const identity =
    history?.account && scope.agentId
      ? { account: history.account, deviceId: scope.deviceId, agentId: scope.agentId, sessionId }
      : null;
  try {
    let cached = history?.cachedConversation ?? null;
    if (!cached && identity) {
      // Storage is an accelerator; blocked/private WebViews must never delay navigation.
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        cached = await Promise.race([
          readRecentChatSnapshot(identity),
          new Promise<null>(resolve => {
            timeout = setTimeout(() => resolve(null), 150);
          }),
        ]);
      } finally {
        if (timeout) clearTimeout(timeout);
      }
    }
    if (
      cached?.id !== sessionId ||
      cached.agentId !== scope.agentId ||
      cached.sessionContext?.deviceId !== scope.deviceId ||
      cached.sessionContext?.__aglitPlaceholderSnapshot
    )
      cached = null;
    const includeHistory = Boolean(history && !cached);
    const read = (agentId: string | null = null) =>
      api.getChat(
        sessionId,
        agentId,
        includeHistory
          ? {
              includeMessages: true,
              includeToolExecutions: true,
              includeFullToolData: false,
              messageLimit: 40,
              messageOffset: 0,
              toolExecutionLimit: INITIAL_LATEST_TOOL_EXECUTION_LIMIT,
              toolExecutionOffset: 0,
            }
          : { includeMessages: false, includeToolExecutions: false },
        scope.deviceId,
        { revalidateAuthorization: true }
      );
    let result;
    try {
      result = await read();
    } catch (error) {
      // Migrated sessions can retain both the original and employee-owned directory.
      // Resolve that specific ambiguity with the caller's recorded owner. This is still
      // a fresh authorized read, never permission to expose a cached conversation.
      if (
        scope.agentId &&
        (error as { status?: number }).status === 500 &&
        (error as Error).message === 'Ambiguous session ownership; specify agentId'
      ) {
        result = await read(scope.agentId);
      } else {
        // A transient device/proxy failure must not strand navigation. Retry one fresh
        // authorized read; permission denials and missing conversations stay terminal.
        if (![500, 502, 503, 504].includes((error as { status?: number }).status ?? 0)) throw error;
        await new Promise(resolve => setTimeout(resolve, 250));
        result = await read();
      }
    }
    if (result.success === false || !(result.chat || result.conversation)) {
      throw new Error('Chat unavailable');
    }
    if (history) {
      const conversation = (result.conversation ?? result.chat) as unknown as SessionConversation;
      if (
        conversation.id !== sessionId ||
        !conversation.agentId ||
        (conversation.sessionContext?.deviceId &&
          conversation.sessionContext.deviceId !== scope.deviceId)
      )
        throw new Error('Chat identity mismatch');
      const normalized = {
        ...conversation,
        sessionContext: { ...conversation.sessionContext, deviceId: scope.deviceId },
      };
      if (cached && cached.agentId === conversation.agentId) {
        history.onAuthorized({
          conversation: {
            ...cached,
            ...normalized,
            messages: cached.messages,
            toolExecutions: cached.toolExecutions,
            sessionContext: {
              ...cached.sessionContext,
              ...normalized.sessionContext,
              loadedMessageCount: cached.messages.length,
              loadedToolExecutionCount: cached.toolExecutions.length,
              hasOlderMessages: Boolean(
                cached.sessionContext?.hasOlderMessages ||
                Number(normalized.sessionContext?.totalMessages) > cached.messages.length
              ),
              hasOlderToolExecutions: Boolean(
                cached.sessionContext?.hasOlderToolExecutions ||
                Number(normalized.sessionContext?.totalToolCalls) > cached.toolExecutions.length
              ),
            },
          },
          freshHistory: false,
        });
      } else if (includeHistory) {
        history.onAuthorized({ conversation: normalized, freshHistory: true });
      }
    }
    return true;
  } catch (error) {
    if (identity && [401, 403, 404, 410].includes((error as { status?: number }).status ?? 0))
      void deleteRecentChatSnapshot(identity);
    if ((error as { status?: number }).status === 404) return false;
    throw error;
  }
}
