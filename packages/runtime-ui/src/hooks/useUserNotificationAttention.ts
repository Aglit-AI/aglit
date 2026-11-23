import { useEffect } from 'react';
import type { PushNotificationAuditRecord } from '@aglit-ai/types';

import { createDesktopPublicApiClient } from '../lib/publicApiClient';
import { readNotificationEvents } from '../utils/notificationEventStream';
import { noteDeviceInventoryRevision } from '../stores/remoteDeviceInventory';

const MAX_EVENT_AGE_MS = 10 * 60 * 1_000;
const publicApiClient = createDesktopPublicApiClient();

let invitationStreamAccount: string | null = null;
export const hasInvitationStream = (account: string | null) => Boolean(account && account === invitationStreamAccount);
export const invitationStreamEvent = 'aglit:invitation-stream';

/** User-global attention over authenticated SSE, including cross-device events. */
export function useUserNotificationAttention(enabled: boolean, accountScopeKey: string | null): void {
  useEffect(() => {
    if (!enabled || !accountScopeKey || typeof window === 'undefined') return;
    let cancelled = false;
    let connection: AbortController | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let retryDelay = 3_000;
    const seenIds = new Set<string>();
    const listeningSince = Date.now();

    const receive = (record: PushNotificationAuditRecord) => {
      if (cancelled || !record.id.startsWith('attention:')) return;
      if (seenIds.has(record.id)) return;
      seenIds.add(record.id);
      if (seenIds.size > 256) seenIds.delete(seenIds.values().next().value as string);
      const createdAt = Date.parse(record.createdAt);
      if (
        !Number.isFinite(createdAt) ||
        createdAt < listeningSince ||
        createdAt < Date.now() - MAX_EVENT_AGE_MS ||
        !record.attention
      )
        return;
      const attention = record.attention;
      if (
        !attention.employeeId ||
        !attention.sessionId ||
        !attention.deviceId
      )
        return;
      window.dispatchEvent(
        new CustomEvent('aglit:task-notification', {
          detail: {
            delivery: 'live',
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
        })
      );
    };

    const connect = async () => {
      if (cancelled || connection || document.hidden) return;
      const controller = new AbortController();
      connection = controller;
      // Also bound a stalled network connection; server connections expire at four minutes.
      const startedAt = Date.now();
      const expiry = setTimeout(() => controller.abort(), 5 * 60_000);
      try {
        const response = await publicApiClient.request(
          '/users/me/push/notifications/stream',
          {},
          { signal: controller.signal, headers: { Accept: 'text/event-stream' } }
        );
        // Authentication errors wait for focus/auth recovery instead of hammering the API.
        if (response.status === 401 || response.status === 403) return;
        await readNotificationEvents(response, receive, () => {
          if (cancelled || controller.signal.aborted) return;
          invitationStreamAccount = accountScopeKey;
          window.dispatchEvent(new CustomEvent(invitationStreamEvent, { detail: accountScopeKey }));
        }, revision => {
          if (!cancelled && !controller.signal.aborted) noteDeviceInventoryRevision(revision);
        });
      } catch (error) {
        if (!controller.signal.aborted)
          console.warn('[UserNotificationAttention] Stream disconnected', error);
      } finally {
        clearTimeout(expiry);
        if (connection === controller) connection = null;
        if (!cancelled && invitationStreamAccount === accountScopeKey) {
          invitationStreamAccount = null;
          window.dispatchEvent(new Event(invitationStreamEvent));
        }
      }
      if (Date.now() - startedAt > 30_000) retryDelay = 3_000;
      if (!cancelled && !document.hidden) {
        retryTimer = setTimeout(
          () => {
            retryTimer = undefined;
            void connect();
          },
          retryDelay + Math.floor(Math.random() * 1_000)
        );
        retryDelay = Math.min(retryDelay * 2, 60_000);
      }
    };
    const resume = () => {
      clearTimeout(retryTimer);
      retryTimer = undefined;
      if (document.hidden) connection?.abort();
      else void connect();
    };
    void connect();
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('focus', resume);
    window.addEventListener('online', resume);
    return () => {
      cancelled = true;
      if (invitationStreamAccount === accountScopeKey) {
        invitationStreamAccount = null;
        window.dispatchEvent(new Event(invitationStreamEvent));
      }
      clearTimeout(retryTimer);
      connection?.abort();
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('focus', resume);
      window.removeEventListener('online', resume);
    };
  }, [enabled, accountScopeKey]);
}
