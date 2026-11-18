import { useEffect } from 'react';
import { runtimeAPI } from '../api/runtime-api';
import { requestScopedRemoteRaw } from '../api/scoped-remote-request';
import { loadRemoteDeviceInventory } from '../stores/remoteDeviceInventory';
import { useWebChatDockStore } from '../stores/webChatDockStore';
import { readActiveChatSnapshot } from '../utils/activeChatSnapshot';

/** Reconcile current participant work once per account/page, independently of notification age. */
export function useWorkingParticipantChats(enabled: boolean, accountScopeKey: string | null): void {
  useEffect(() => {
    if (!enabled || !accountScopeKey) return;
    const controller = new AbortController();
    const checked = new Set<string>();
    let running = false;
    const current = () => !controller.signal.aborted &&
      useWebChatDockStore.getState().accountScopeKey === accountScopeKey;
    const reconcile = async () => {
      if (running || !current()) return;
      running = true;
      try {
        const inventory = await loadRemoteDeviceInventory();
        if (!current()) return;
        const devices = [...new Set(inventory.devices.map(device => device.deviceId))];
        let cursor = 0;
        // Bound both simultaneous authorization work and each device read. Offline
        // devices can retry on focus/online without re-opening already checked chats.
        await Promise.all(Array.from({ length: Math.min(2, devices.length) }, async () => {
          while (current() && cursor < devices.length) {
            const deviceId = devices[cursor++];
            if (checked.has(deviceId)) continue;
            try {
              const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8_000)]);
              const url = new URL(runtimeAPI.getActiveSessionsStreamUrl(null, { deviceId }), window.location.origin);
              const response = await requestScopedRemoteRaw({ deviceId }, url.pathname + url.search, {
                method: 'GET', signal, headers: { Accept: 'text/event-stream' },
              });
              // fetchRaw decodes each frame with the captured request's scoped key.
              // Never borrow the selected page's mutable key for another device.
              const sessions = await readActiveChatSnapshot(response, async event => event);
              if (!current()) return;
              checked.add(deviceId);
              for (const session of sessions) {
                // An authorized snapshot can describe work that predates a Close.
                // Use the device's activity time so a new page cannot make it new again.
                const occurredAt = Number.isFinite(session.lastActivity) && session.lastActivity > 0
                  ? session.lastActivity : session.startTime;
                if (!Number.isFinite(occurredAt) || occurredAt <= 0) continue;
                const eventKey = JSON.stringify([
                  'active-session', deviceId, session.employeeId, session.sessionId, session.streamId, occurredAt,
                ]);
                useWebChatDockStore.getState().openAttentionChat({
                  sessionId: session.sessionId!, employeeId: session.employeeId, deviceId,
                  title: session.title || session.agentName || 'Assistant',
                  participants: [{ id: session.employeeId, name: session.agentName || 'Assistant', imageUrl: null }],
                  minimized: true, hasExplicitTitle: false, returnView: 'new-chat',
                }, { eventKey, occurredAt, reveal: true });
              }
            } catch (error) {
              if (!controller.signal.aborted) console.debug('[WorkingParticipantChats] Device snapshot unavailable', deviceId, error);
            }
          }
        }));
      } catch (error) {
        if (!controller.signal.aborted) console.debug('[WorkingParticipantChats] Inventory unavailable', error);
      } finally { running = false; }
    };
    const retry = () => { void reconcile(); };
    void reconcile();
    window.addEventListener('focus', retry);
    window.addEventListener('online', retry);
    return () => {
      controller.abort();
      window.removeEventListener('focus', retry);
      window.removeEventListener('online', retry);
    };
  }, [enabled, accountScopeKey]);
}
