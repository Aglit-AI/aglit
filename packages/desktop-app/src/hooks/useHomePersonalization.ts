import { useCallback, useEffect, useState } from 'react';

import type { HomePersonalization } from '@aglit-ai/types';

import { chatAPI } from '../api/chat-api';

const LIVE_HOME_PERSONALIZATION_POLL_MS = 1500;

export function useHomePersonalization(agentId?: string | null) {
  const [personalization, setPersonalization] = useState<HomePersonalization | null>(null);

  const refreshPersonalization = useCallback(async () => {
    const normalizedAgentId = typeof agentId === 'string' ? agentId.trim() : '';
    if (!normalizedAgentId) {
      setPersonalization(null);
      return;
    }

    try {
      const result = await chatAPI.getHomePersonalization(normalizedAgentId);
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
  }, [agentId]);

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
