import { useEffect } from 'react';

import { createDesktopPublicApiClient } from '../lib/publicApiClient';

const POLL_INTERVAL_MS = 5_000;
const MAX_EVENT_AGE_MS = 10 * 60 * 1_000;

const publicApiClient = createDesktopPublicApiClient();

/**
 * User-global delivery for teammate attention. The selected employee's session
 * stream cannot see another device's events, and OS push may be unavailable or
 * denied. The authenticated public notification audit is the shared fallback.
 */
export function useUserNotificationAttention(enabled: boolean): void {
  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;
    let cancelled = false;
    let fetching = false;
    let lastTopId: string | null = null;
    const seenIds = new Set<string>();

    const poll = async () => {
      if (cancelled || fetching) return;
      fetching = true;
      try {
        const newest = await publicApiClient.invoke('/users/me/push/notifications', { limit: 1 });
        const topId = newest?.notifications?.[0]?.id;
        if (!topId || topId === lastTopId) return;
        const response = await publicApiClient.invoke('/users/me/push/notifications', { limit: 100 });
        if (cancelled) return;
        const notifications = Array.isArray(response?.notifications)
          ? [...response.notifications].reverse()
          : [];
        const cutoff = Date.now() - MAX_EVENT_AGE_MS;
        for (const record of notifications) {
          if (!record || seenIds.has(record.id)) continue;
          seenIds.add(record.id);
          if (seenIds.size > 256) seenIds.delete(seenIds.values().next().value as string);
          if (Date.parse(record.createdAt) < cutoff || !record.attention) continue;
          const attention = record.attention;
          if (
            !attention.agentId ||
            !attention.sessionId ||
            !attention.deviceId ||
            !attention.workspaceId
          ) continue;
          window.dispatchEvent(new CustomEvent('aglit:task-notification', {
            detail: {
              type: record.type,
              title: record.title,
              body: record.body,
              createdAt: record.createdAt,
              data: {
                ...attention,
                eventId: attention.eventId || record.id,
                createdAt: record.createdAt,
              },
            },
          }));
        }
        lastTopId = topId;
      } catch (error) {
        console.warn('[UserNotificationAttention] Could not read authenticated notifications', error);
      } finally {
        fetching = false;
      }
    };

    void poll();
    const interval = window.setInterval(() => void poll(), POLL_INTERVAL_MS);
    window.addEventListener('focus', poll);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener('focus', poll);
    };
  }, [enabled]);
}
