import { hasWarmChatRead, revokeWarmChatRead } from './warmChatRead';
import { shouldRevokeChatRead } from './restoredChatRead';
import type { getRuntimeAPI } from '../api/runtime-api';
import { customerHostChatDeviceMatches, isCustomerHostGuestView } from '../api/customer-host-transport';
import type { ChatRouteScope, ChatRouteTarget } from './chatRouteTarget';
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
    skipPersistedSnapshot?: boolean;
    cachedConversation?: SessionConversation | null;
    onAuthorized: (snapshot: AuthorizedChatHistorySnapshot) => void;
  }
): Promise<boolean | ChatRouteTarget> {
  const identity =
    history?.account && scope.employeeId
      ? { account: history.account, deviceId: scope.deviceId, employeeId: scope.employeeId, sessionId }
      : null;
  try {
    let cached = history?.cachedConversation ?? null;
    if (!cached && identity && !history?.skipPersistedSnapshot) {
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
      cached.employeeId !== scope.employeeId ||
      cached.sessionContext?.deviceId !== scope.deviceId ||
      cached.sessionContext?.__aglitPlaceholderSnapshot
    )
      cached = null;
    let includeHistory = Boolean(history && !cached);
    // Native guest reads share the bridge's bounded 30s request budget. The dock
    // disables transient retries, so an 8s deadline discarded healthy late history.
    const readTimeoutMs = isCustomerHostGuestView() ? 30_000 : 8_000;
    const read = (employeeId: string | null = scope.employeeId, timeoutMs = readTimeoutMs) =>
      api.getChat(
        sessionId,
        employeeId,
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
        scope.employeeId &&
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
        result = await read(scope.employeeId, failure.name === 'TimeoutError' ? 30_000 : 8_000);
      }
    }
    if (result.success === false || !(result.chat || result.conversation)) {
      throw new Error('Chat unavailable');
    }
    const authorizedConversation = (result.conversation ?? result.chat) as unknown as SessionConversation;
    const forwarding = authorizedConversation?.sessionContext?.reassignmentTarget;
    if (forwarding !== undefined && (authorizedConversation?.id !== sessionId ||
        !authorizedConversation.employeeId || !customerHostChatDeviceMatches(scope.deviceId,
          authorizedConversation.sessionContext?.deviceId, authorizedConversation.employeeId)))
      throw new Error('Forwarded chat identity mismatch');
    if (forwarding !== undefined) {
      if (!forwarding || typeof forwarding !== 'object' ||
          typeof forwarding.sessionId !== 'string' || !forwarding.sessionId.trim() ||
          typeof forwarding.deviceId !== 'string' || !forwarding.deviceId.trim() ||
          typeof forwarding.employeeId !== 'string' || !forwarding.employeeId.trim())
        throw new Error('Invalid chat reassignment target');
      return { sessionId: forwarding.sessionId, deviceId: forwarding.deviceId, employeeId: forwarding.employeeId };
    }
    if (history) {
      let conversation = (result.conversation ?? result.chat) as unknown as SessionConversation;
      if (
        conversation.id !== sessionId ||
        !conversation.employeeId ||
        !customerHostChatDeviceMatches(scope.deviceId, conversation.sessionContext?.deviceId, conversation.employeeId)
      )
        throw Object.assign(new Error('Chat identity mismatch'), { code: 'chat_identity_mismatch' });
      if (cached && cached.employeeId !== conversation.employeeId) {
        // Discovery authorized a different owner. The hinted owner's cached history
        // cannot serve that chat; read the actual owner's history before delivery.
        const actualOwner = conversation.employeeId;
        cached = null;
        includeHistory = true;
        result = await read(actualOwner);
        conversation = (result.conversation ?? result.chat) as unknown as SessionConversation;
        if (
          result.success === false ||
          conversation?.id !== sessionId ||
          conversation.employeeId !== actualOwner ||
          !customerHostChatDeviceMatches(scope.deviceId, conversation.sessionContext?.deviceId, conversation.employeeId)
        )
          throw Object.assign(new Error('Chat identity mismatch'), { code: 'chat_identity_mismatch' });
      }
      const normalized = {
        ...conversation,
        sessionContext: { ...conversation.sessionContext, deviceId: scope.deviceId },
      };
      if (cached && cached.employeeId === conversation.employeeId) {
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
    if (shouldRevokeChatRead(error)) {
      if (history?.account) revokeWarmChatRead(history.account, scope.deviceId, sessionId);
      if (identity) void deleteRecentChatSnapshot(identity);
    }
    if ((error as { status?: number }).status === 404) return false;
    throw error;
  }
}

/** Only already-read in-memory scopes may paint before their background revalidation. */
export function warmChatHistorySnapshot(
  account: string | null, deviceId: string | null | undefined, employeeId: string | null | undefined,
  sessionId: string | null | undefined, conversation: SessionConversation | null | undefined
): AuthorizedChatHistorySnapshot | null {
  return conversation != null && conversation.id === sessionId && conversation.employeeId === employeeId &&
    hasWarmChatRead(account, deviceId, conversation)
      ? { conversation, freshHistory: false } : null;
}
