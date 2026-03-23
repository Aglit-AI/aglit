import { useCallback, useEffect, useState } from 'react';

import type { HomePersonalization } from '@aglit-ai/types';

import { chatAPI } from '../api/chat-api';

const LIVE_HOME_PERSONALIZATION_POLL_MS = 1500;

const shouldSkipRemoteChatSurfacePersonalization = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }

  const isRemoteScoped =
    (window as any).__CHAT_MODE__ === 'public' ||
    (window as any).__CHAT_MODE__ === 'user' ||
    window.location?.pathname?.includes('/remote-access/');
  if (!isRemoteScoped) {
    return false;
  }

  const params = new URLSearchParams(window.location.search);
  const surface = params.get('surface')?.trim().toLowerCase();
  const hasSessionId = Boolean(params.get('sessionId')?.trim());
  return surface === 'chat' || hasSessionId;
};

export function useHomePersonalization(
  workspaceId?: string | null,
  options?: { scopeId?: string | null }
) {
  const [personalization, setPersonalization] = useState<HomePersonalization | null>(null);

  const refreshPersonalization = useCallback(async () => {
    if (shouldSkipRemoteChatSurfacePersonalization()) {
      return;
    }

    const normalizedReferenceId = typeof workspaceId === 'string' ? workspaceId.trim() : '';
    const normalizedScopeId = typeof options?.scopeId === 'string' ? options.scopeId.trim() : '';

    try {
      const result = await chatAPI.getHomePersonalization(normalizedReferenceId || undefined, {
        scopeId: normalizedScopeId || undefined,
      });
      if (!result.success) {
        return;
      }
      const next = result.personalization ?? null;
      setPersonalization(previous => {
        if (!previous && !next) {
          return previous;
        }
        if (!previous || !next) {
          return next;
        }
        return previous.updatedAt === next.updatedAt ? previous : next;
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error ?? '');
      const normalized = message.toLowerCase();
      const isExpectedRemoteChatScopeError =
        normalized.includes('session owner token is required') ||
        normalized.includes('session_owner_required');
      if (!isExpectedRemoteChatScopeError) {
        console.warn('[useHomePersonalization] Failed to refresh personalization:', error);
      }
    }
  }, [options?.scopeId, workspaceId]);

  useEffect(() => {
    if (shouldSkipRemoteChatSurfacePersonalization()) {
      return;
    }

    let active = true;
    const runImmediate = async () => {
      if (!active) {
        return;
      }
      await refreshPersonalization();
    };
    void runImmediate();

    const intervalId = window.setInterval(() => {
      void refreshPersonalization();
    }, LIVE_HOME_PERSONALIZATION_POLL_MS);

    return () => {
      active = false;
      window.clearInterval(intervalId);
    };
  }, [refreshPersonalization]);

  return {
    personalization,
    setPersonalization,
    refreshPersonalization,
  };
}
