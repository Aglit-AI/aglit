import { useCallback, useEffect, useState } from 'react';

import type { HomePersonalization } from '@aglit-ai/types';

import { chatAPI } from '../api/chat-api';

const LIVE_HOME_PERSONALIZATION_POLL_MS = 1500;

export function useHomePersonalization(
  referenceId?: string | null,
  options?: { scopeId?: string | null }
) {
  const [personalization, setPersonalization] = useState<HomePersonalization | null>(null);

  const refreshPersonalization = useCallback(async () => {
    const normalizedReferenceId = typeof referenceId === 'string' ? referenceId.trim() : '';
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
      console.warn('[useHomePersonalization] Failed to refresh personalization:', error);
    }
  }, [options?.scopeId, referenceId]);

  useEffect(() => {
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
