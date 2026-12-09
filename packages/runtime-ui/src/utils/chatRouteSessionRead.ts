import { hasWarmChatRead, revokeWarmChatRead } from './warmChatRead';
import { shouldRevokeChatRead } from './restoredChatRead';
import type { getRuntimeAPI } from '../api/runtime-api';
import { customerHostChatDeviceMatches } from '../api/customer-host-transport';
import type { ChatRouteForwarding, ChatRouteScope } from './chatRouteTarget';
import { forgetHandoffRelay, rememberHandoffRelay } from './handoffChatRelay';
import type { SessionConversation } from '@aglit-ai/types';
import { INITIAL_CHAT_HISTORY_READ } from '../constants/sessionHistoryPagination';
import { deleteRecentChatSnapshot, readRecentChatSnapshot } from './recentChatSnapshotCache';

export type AuthorizedChatHistorySnapshot = {
  conversation: SessionConversation;
  freshHistory: boolean;
  /** The device could not be reached; this is the last snapshot this account was authorized to read. */
  offline?: boolean;
};

/** A failure that says nothing about authorization: the device or relay was briefly unavailable. */
export function isTransientChatReadFailure(error: unknown): boolean {
  const failure = error as { status?: number; name?: string; message?: string } | null;
  if (!failure) return false;
  const networkFailure = failure.name === 'NetworkError' ||
    (failure.name === 'TypeError' && /^(?:Failed to fetch|Load failed|Network request failed|NetworkError when attempting to fetch resource\.?)$/i.test(failure.message ?? ''));
  return failure.status == null
    ? failure.name === 'TimeoutError' || networkFailure
    : [500, 502, 503, 504].includes(failure.status);
}

export function readChatForwardingTarget(
  conversation: SessionConversation,
  sessionId: string,
  scope: ChatRouteScope
): ChatRouteForwarding | null {
  const target = conversation.sessionContext?.reassignmentTarget;
  if (target === undefined) return null;
  if (conversation.id !== sessionId || !conversation.employeeId ||
      (scope.employeeId && conversation.employeeId !== scope.employeeId) ||
      !customerHostChatDeviceMatches(scope.deviceId, conversation.sessionContext?.deviceId,
        conversation.employeeId)) throw new Error('Forwarded chat identity mismatch');
  if (!target || typeof target !== 'object' ||
      typeof target.sessionId !== 'string' || !target.sessionId.trim() ||
      typeof target.deviceId !== 'string' || !target.deviceId.trim() ||
      typeof target.employeeId !== 'string' || !target.employeeId.trim())
    throw new Error('Invalid chat reassignment target');
  const name = (target as { name?: unknown }).name;
  return {
    sessionId: target.sessionId, deviceId: target.deviceId, employeeId: target.employeeId,
    ...(typeof name === 'string' && name.trim() ? { name: name.trim() } : {}),
    // The forwarding chat itself, on the computer that answered. It can relay later hops.
    from: { sessionId, deviceId: scope.deviceId, employeeId: conversation.employeeId },
  };
}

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
): Promise<boolean | ChatRouteForwarding> {
  if (scope.via && scope.employeeId) {
    // This browser cannot reach the computer; a computer that held an earlier hop reads it.
    rememberHandoffRelay({ deviceId: scope.deviceId, employeeId: scope.employeeId, sessionId },
      { deviceId: scope.via.deviceId, employeeId: scope.via.employeeId ?? '', sessionId: scope.via.sessionId });
  }
  try {
    return await readChatRouteSessionOnce(api, sessionId, scope, history);
  } catch (error) {
    if (scope.via) forgetHandoffRelay(scope.deviceId, sessionId);
    throw error;
  }
}

async function readChatRouteSessionOnce(
  api: Pick<ReturnType<typeof getRuntimeAPI>, 'getChat'>,
  sessionId: string,
  scope: ChatRouteScope,
  history?: Parameters<typeof readChatRouteSession>[3]
): Promise<boolean | ChatRouteForwarding> {
  const identity =
    history?.account && scope.employeeId
      ? { account: history.account, deviceId: scope.deviceId, employeeId: scope.employeeId, sessionId }
      : null;
  let offlineFallback: SessionConversation | null = null;
  let allowPersistedFallback = !history?.skipPersistedSnapshot;
  try {
    let cached = history?.cachedConversation ?? null;
    if (
      cached?.id !== sessionId ||
      cached.employeeId !== scope.employeeId ||
      cached.sessionContext?.deviceId !== scope.deviceId ||
      cached.sessionContext?.__aglitPlaceholderSnapshot
    )
      cached = null;
    offlineFallback = cached;
    let includeHistory = Boolean(history && !cached);
    // Reads share the device channel, so a slow device delays only this chat. A short
    // deadline only discarded late history and made the device redo the read.
    const read = (employeeId: string | null) =>
      api.getChat(
        sessionId,
        employeeId,
        includeHistory
          ? INITIAL_CHAT_HISTORY_READ
          : { includeMessages: false, includeToolExecutions: false },
        scope.deviceId,
        { revalidateAuthorization: true }
      );
    const readStartedAt = performance.now();
    let retried = false;
    const readWithRetry = async (employeeId: string | null) => {
      try {
        return await read(employeeId);
      } catch (error) {
        const transient = isTransientChatReadFailure(error);
        if (retried || history?.retryTransient === false || !transient) throw error;
        retried = true;
        await new Promise(resolve => setTimeout(resolve, 250));
        return read(employeeId);
      }
    };
    let result;
    try {
      result = await readWithRetry(scope.employeeId);
    } catch (error) {
      // Only a missing owner hint may fall back to canonical discovery.
      if (!scope.employeeId || (error as { status?: number }).status !== 404) throw error;
      result = await readWithRetry(null);
    }
    const elapsedMs = Math.round(performance.now() - readStartedAt);
    if (elapsedMs >= 500 || retried) {
      console.debug('[ChatRouteOpen] protected read complete', { elapsedMs, includeHistory, retried });
    }
    if (result.success === false || !(result.chat || result.conversation)) {
      throw new Error('Chat unavailable');
    }
    const authorizedConversation = (result.conversation ?? result.chat) as unknown as SessionConversation;
    const forwarding = readChatForwardingTarget(authorizedConversation, sessionId, scope);
    if (forwarding) return forwarding;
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
        offlineFallback = null;
        allowPersistedFallback = false;
        includeHistory = true;
        result = await readWithRetry(actualOwner);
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
    // Only an unreachable device keeps the last authorized snapshot on screen.
    // Any denial was handled above and still fails; nothing new is trusted here.
    if (history && !shouldRevokeChatRead(error) && isTransientChatReadFailure(error)) {
      if (!offlineFallback && identity && allowPersistedFallback) {
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
          offlineFallback = await Promise.race([
            readRecentChatSnapshot(identity),
            new Promise<null>(resolve => {
              timeout = setTimeout(() => resolve(null), 150);
            }),
          ]);
        } finally {
          if (timeout) clearTimeout(timeout);
        }
      }
      if (offlineFallback && !offlineFallback.sessionContext?.__aglitPlaceholderSnapshot) {
        history.onAuthorized({ conversation: offlineFallback, freshHistory: false, offline: true });
        return true;
      }
    }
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
