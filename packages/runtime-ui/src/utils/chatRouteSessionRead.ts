import { hasWarmChatRead, revokeWarmChatRead } from './warmChatRead';
import type { getRuntimeAPI } from '../api/runtime-api';
import { customerHostChatDeviceMatches, isCustomerHostGuestView } from '../api/customer-host-transport';
import type { ChatRouteScope } from './chatRouteTarget';
import type { SessionConversation } from '@aglit-ai/types';
import {
  INITIAL_LATEST_TOOL_EXECUTION_LIMIT,
  INITIAL_SESSION_HISTORY_PAGE_SIZE,
} from '../constants/sessionHistoryPagination';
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
    retryTransient?: boolean;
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
    let includeHistory = Boolean(history && !cached);
    // Native guest reads share the bridge's bounded 30s request budget. The dock
    // disables transient retries, so an 8s deadline discarded healthy late history.
    const readTimeoutMs = isCustomerHostGuestView() ? 30_000 : 8_000;
    const read = (agentId: string | null = scope.agentId, timeoutMs = readTimeoutMs) =>
      api.getChat(
        sessionId,
        agentId,
        includeHistory
          ? {
              includeMessages: true,
              includeToolExecutions: true,
              includeFullToolData: false,
              messageLimit: INITIAL_SESSION_HISTORY_PAGE_SIZE,
              messageOffset: 0,
              toolExecutionLimit: INITIAL_LATEST_TOOL_EXECUTION_LIMIT,
              toolExecutionOffset: 0,
            }
          : { includeMessages: false, includeToolExecutions: false },
        scope.deviceId,
        { revalidateAuthorization: true, timeoutMs }
      );
    let result;
    try {
      result = await read();
    } catch (error) {
      // Start with the known owner so migrated copies cannot make the first read
      // ambiguous. A stale owner hint may still use canonical discovery after 404;
      // permission denials never fall through to another lookup.
      if (
        scope.agentId &&
        (error as { status?: number }).status === 404
      ) {
        result = await read(null);
      } else {
        // A transient device/proxy failure must not strand navigation. Retry one fresh
        // authorized read; permission denials and missing conversations stay terminal.
        if (history?.retryTransient === false) throw error;
        const failure = error as { status?: number; name?: string };
        if (
          ![500, 502, 503, 504].includes(failure.status ?? 0) &&
          failure.name !== 'TimeoutError'
        ) throw error;
        await new Promise(resolve => setTimeout(resolve, 250));
        // A short read can expire while the independent shared handshake is still
        // repairing credentials. Let this one retry wait within that budget and
        // perform a fresh protected read; repeated failure remains terminal.
        result = await read(scope.agentId, failure.name === 'TimeoutError' ? 30_000 : 8_000);
      }
    }
    if (result.success === false || !(result.chat || result.conversation)) {
      throw new Error('Chat unavailable');
    }
    if (history) {
      let conversation = (result.conversation ?? result.chat) as unknown as SessionConversation;
      if (
        conversation.id !== sessionId ||
        !conversation.agentId ||
        !customerHostChatDeviceMatches(scope.deviceId, conversation.sessionContext?.deviceId, conversation.agentId)
      )
        throw new Error('Chat identity mismatch');
      if (cached && cached.agentId !== conversation.agentId) {
        // Discovery authorized a different owner. The hinted owner's cached history
        // cannot serve that chat; read the actual owner's history before delivery.
        const actualOwner = conversation.agentId;
        cached = null;
        includeHistory = true;
        result = await read(actualOwner);
        conversation = (result.conversation ?? result.chat) as unknown as SessionConversation;
        if (
          result.success === false ||
          conversation?.id !== sessionId ||
          conversation.agentId !== actualOwner ||
          !customerHostChatDeviceMatches(scope.deviceId, conversation.sessionContext?.deviceId, conversation.agentId)
        )
          throw new Error('Chat identity mismatch');
      }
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
    if (history?.account) revokeWarmChatRead(history.account, scope.deviceId, sessionId);
    if (identity && [401, 403, 404, 410].includes((error as { status?: number }).status ?? 0))
      void deleteRecentChatSnapshot(identity);
    if ((error as { status?: number }).status === 404) return false;
    throw error;
  }
}

/** Only already-read in-memory scopes may paint before their background revalidation. */
export function warmChatHistorySnapshot(
  account: string | null, deviceId: string | null | undefined, agentId: string | null | undefined,
  sessionId: string | null | undefined, conversation: SessionConversation | null | undefined
): AuthorizedChatHistorySnapshot | null {
  return conversation?.id === sessionId && conversation.agentId === agentId &&
    hasWarmChatRead(account, deviceId, conversation)
      ? { conversation, freshHistory: false } : null;
}
