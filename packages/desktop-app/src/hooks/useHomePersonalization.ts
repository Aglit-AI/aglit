import { useCallback, useEffect, useState } from 'react';

import type { HomePersonalization } from '@aglit-ai/types';

import { runtimeAPI } from '../api/runtime-api';
import { getRemoteRuntime } from '../config/remote-runtime';
import { DEFAULT_WORKSPACE_ID } from '../stores/selectedWorkspaceStore';
import { useDocumentVisibility } from './useDocumentVisibility';

const LIVE_HOME_PERSONALIZATION_POLL_MS = 1500;
const terminalNotFoundScopes = new Set<string>();

const shouldSkipRemoteChatSurfacePersonalization = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }

  const isRemoteScoped = getRemoteRuntime().enabled;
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
  options?: { scopeId?: string | null; enabled?: boolean }
) {
  const isDocumentVisible = useDocumentVisibility();
  const [personalization, setPersonalization] = useState<HomePersonalization | null>(null);
  const enabled = options?.enabled !== false;

  const refreshPersonalization = useCallback(async () => {
    const normalizedReferenceId = typeof workspaceId === 'string' ? workspaceId.trim() : '';
    const resolvedWorkspaceId = normalizedReferenceId || DEFAULT_WORKSPACE_ID;
    const normalizedScopeId = typeof options?.scopeId === 'string' ? options.scopeId.trim() : '';
    const circuitKey = `${resolvedWorkspaceId}:${normalizedScopeId}`;
    if (
      !enabled ||
      !isDocumentVisible ||
      terminalNotFoundScopes.has(circuitKey) ||
      shouldSkipRemoteChatSurfacePersonalization()
    ) {
      return;
    }

    try {
      const result = await runtimeAPI.getHomePersonalization(resolvedWorkspaceId, {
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
      if (normalized.includes('conversation not found') || normalized.includes('http 404')) {
        terminalNotFoundScopes.add(circuitKey);
        return;
      }
      if (!isExpectedRemoteChatScopeError) {
        console.warn('[useHomePersonalization] Failed to refresh personalization:', error);
      }
    }
  }, [enabled, isDocumentVisible, options?.scopeId, workspaceId]);

  useEffect(() => {
    if (!enabled || !isDocumentVisible || shouldSkipRemoteChatSurfacePersonalization()) {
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
  }, [enabled, isDocumentVisible, refreshPersonalization]);

  return {
    personalization,
    setPersonalization,
    refreshPersonalization,
  };
}
