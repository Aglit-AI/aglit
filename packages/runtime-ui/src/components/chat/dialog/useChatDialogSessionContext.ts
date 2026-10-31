import { useCallback, useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

import type { SessionConversation } from '@aglit-ai/types';
import {
  mergeSessionContext,
  useSessionConversationStore,
} from '../../../stores/sessionConversationStore';

type SessionContextSnapshotLike = {
  sessionContext?: SessionConversation['sessionContext'];
} & Record<string, unknown>;

type UseChatDialogSessionContextParams = {
  sessionIdRef: MutableRefObject<string | null>;
  sessionId: string | null;
  currentSession: SessionConversation | null;
  setCurrentSession: Dispatch<SetStateAction<SessionConversation | null>>;
  setLoading: Dispatch<SetStateAction<boolean>>;
  setAwaitingUserMessage: Dispatch<SetStateAction<boolean>>;
  awaitingUserMessageRef: MutableRefObject<Record<string, boolean>>;
  hiddenUntilUserMessageRef: MutableRefObject<Record<string, boolean>>;
  sessionContextRef: MutableRefObject<Record<string, SessionContextSnapshotLike>>;
};

export const useChatDialogSessionContext = ({
  sessionIdRef,
  sessionId,
  currentSession,
  setCurrentSession,
  setLoading,
  setAwaitingUserMessage,
  awaitingUserMessageRef,
  hiddenUntilUserMessageRef,
  sessionContextRef,
}: UseChatDialogSessionContextParams) => {
  const updateAwaitingUserMessageState = useCallback(
    (targetSessionId: string | null) => {
      if (!targetSessionId) {
        setAwaitingUserMessage(false);
        return;
      }
      const next = Boolean(
        awaitingUserMessageRef.current[targetSessionId] ||
          hiddenUntilUserMessageRef.current[targetSessionId]
      );
      setAwaitingUserMessage(prev => (prev === next ? prev : next));
    },
    [awaitingUserMessageRef, hiddenUntilUserMessageRef, setAwaitingUserMessage]
  );

  const updateLocalSessionContext = useCallback(
    (targetSessionId: string, patch: Partial<SessionConversation['sessionContext']>) => {
      if (!targetSessionId) {
        return;
      }
      if (typeof patch.awaitingUserMessage === 'boolean') {
        awaitingUserMessageRef.current[targetSessionId] = patch.awaitingUserMessage;
      }
      if (typeof patch.hiddenUntilUserMessage === 'boolean') {
        hiddenUntilUserMessageRef.current[targetSessionId] = patch.hiddenUntilUserMessage;
      }
      updateAwaitingUserMessageState(targetSessionId);
      const store = useSessionConversationStore.getState();
      const existing = store.getConversation(targetSessionId);
      if (existing) {
        const existingContext = existing.sessionContext ?? {};
        const hasChanges = Object.entries(patch).some(
          ([key, value]) => (existingContext as Record<string, unknown>)[key] !== value
        );
        if (!hasChanges) {
          return;
        }
        const nextSessionContext = mergeSessionContext(existing.sessionContext, patch) ?? {
          ...(existing.sessionContext ?? {}),
          ...patch,
        };
        const updated = { ...existing, sessionContext: nextSessionContext };
        store.updateConversation(targetSessionId, updated);
        const contextSnapshot = sessionContextRef.current[targetSessionId];
        if (contextSnapshot) {
          sessionContextRef.current[targetSessionId] = {
            ...contextSnapshot,
            sessionContext: nextSessionContext,
          };
        }
        if (currentSession?.id === targetSessionId) {
          setCurrentSession(prev => (prev ? { ...prev, sessionContext: nextSessionContext } : prev));
        }
        return;
      }

      if (currentSession?.id === targetSessionId) {
        const currentContext = currentSession.sessionContext ?? {};
        const hasChanges = Object.entries(patch).some(
          ([key, value]) => (currentContext as Record<string, unknown>)[key] !== value
        );
        if (!hasChanges) {
          return;
        }
        const nextSessionContext = mergeSessionContext(currentSession.sessionContext, patch) ?? {
          ...(currentSession.sessionContext ?? {}),
          ...patch,
        };
        setCurrentSession(prev => (prev ? { ...prev, sessionContext: nextSessionContext } : prev));
        const contextSnapshot = sessionContextRef.current[targetSessionId];
        if (contextSnapshot) {
          sessionContextRef.current[targetSessionId] = {
            ...contextSnapshot,
            sessionContext: nextSessionContext,
          };
        }
      }
    },
    [
      awaitingUserMessageRef,
      currentSession,
      hiddenUntilUserMessageRef,
      sessionContextRef,
      setCurrentSession,
      updateAwaitingUserMessageState,
    ]
  );

  const updateLastDialogContent = useCallback(
    (
      targetSessionId: string,
      content: string | null | undefined,
      kind: SessionConversation['sessionContext']['lastDialogKind'],
      updatedAt?: number
    ) => {
      const trimmed = typeof content === 'string' ? content.trim() : '';
      if (!trimmed || !targetSessionId) {
        return;
      }
      updateLocalSessionContext(targetSessionId, {
        lastDialogContent: trimmed,
        lastDialogKind: kind,
        lastDialogUpdatedAt: updatedAt ?? Date.now(),
      });
    },
    [updateLocalSessionContext]
  );

  useEffect(() => {
    const activeSessionId = sessionIdRef.current ?? sessionId ?? currentSession?.id ?? null;
    updateAwaitingUserMessageState(activeSessionId);
  }, [currentSession?.id, sessionId, sessionIdRef, updateAwaitingUserMessageState]);

  useEffect(() => {
    const activeSessionId = sessionIdRef.current ?? sessionId ?? currentSession?.id ?? null;
    const context = currentSession?.sessionContext;
    if (!activeSessionId || !context) {
      return;
    }
    let changed = false;
    if (typeof context.awaitingUserMessage === 'boolean') {
      if (awaitingUserMessageRef.current[activeSessionId] !== context.awaitingUserMessage) {
        awaitingUserMessageRef.current[activeSessionId] = context.awaitingUserMessage;
        changed = true;
      }
    }
    if (typeof context.hiddenUntilUserMessage === 'boolean') {
      if (hiddenUntilUserMessageRef.current[activeSessionId] !== context.hiddenUntilUserMessage) {
        hiddenUntilUserMessageRef.current[activeSessionId] = context.hiddenUntilUserMessage;
        changed = true;
      }
    }
    if (changed) {
      updateAwaitingUserMessageState(activeSessionId);
    }
    if (context.awaitingUserMessage || context.hiddenUntilUserMessage) {
      setLoading(false);
    }
  }, [
    awaitingUserMessageRef,
    currentSession?.id,
    currentSession?.sessionContext?.awaitingUserMessage,
    currentSession?.sessionContext?.hiddenUntilUserMessage,
    hiddenUntilUserMessageRef,
    sessionId,
    sessionIdRef,
    setLoading,
    updateAwaitingUserMessageState,
  ]);

  return {
    updateAwaitingUserMessageState,
    updateLocalSessionContext,
    updateLastDialogContent,
  };
};
