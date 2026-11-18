import { useEffect, useRef, useState } from 'react';
import { isNativeApprovalPausedAction, type SessionConversation } from '@aglit-ai/types';
import { runtimeAPI } from '../../api/runtime-api';
import { requestScopedRemoteRaw } from '../../api/scoped-remote-request';
import { tools } from '../../generated/tool-client';
import { loadRemoteDeviceInventory } from '../../stores/remoteDeviceInventory';
import { useWebChatDockStore } from '../../stores/webChatDockStore';
import { useRemoteRouteStore } from '../../stores/remoteRouteStore';
import { readActiveChatSnapshot } from '../../utils/activeChatSnapshot';
import { approvalItemKey, pendingApprovalItems, type ApprovalChatTarget, type PendingApprovalItem } from '../../utils/pendingApprovalGroups';
import { isApprovalDialogDismissed } from './dialog/useToolApprovalUI';
import { PendingToolApprovalsDialog } from './PendingToolApprovalsDialog';

/** Own approvals above virtualized chats. Notifications are hints; tools authorize every read. */
export function WebToolApprovalHost({ accountScopeKey }: { accountScopeKey: string }) {
  const [items, setItems] = useState<PendingApprovalItem[]>([]);
  const [open, setOpen] = useState(false);
  const seen = useRef(new Set<string>());
  const pendingTargets = useRef(items);
  pendingTargets.current = items;
  const routeSessionId = useRemoteRouteStore(state => state.sessionId);
  const routeEmployeeId = useRemoteRouteStore(state => state.employeeId);
  const routeDeviceId = useRemoteRouteStore(state => state.deviceId);
  const routeView = useRemoteRouteStore(state => state.view);
  const outsideExpandedChat = items.filter(item => !(routeView === 'chat' &&
    item.sessionId === routeSessionId && item.employeeId === routeEmployeeId && item.deviceId === routeDeviceId));

  useEffect(() => {
    if (outsideExpandedChat.some(item => !seen.current.has(approvalItemKey(item)) &&
      !isApprovalDialogDismissed(item.sessionId, item.approval.id))) setOpen(true);
    for (const item of outsideExpandedChat) seen.current.add(approvalItemKey(item));
  }, [outsideExpandedChat]);

  useEffect(() => {
    const controller = new AbortController();
    let running = false;
    const current = () => !controller.signal.aborted &&
      useWebChatDockStore.getState().accountScopeKey === accountScopeKey;
    const refresh = async () => {
      if (running || document.hidden || !current()) return;
      running = true;
      try {
        const inventory = await loadRemoteDeviceInventory().catch(() => ({ devices: [] }));
        if (!current()) return;
        const targets: ApprovalChatTarget[] = [...useWebChatDockStore.getState().chats, ...pendingTargets.current];
        const deviceIds = [...new Set([...inventory.devices.map(device => device.deviceId),
          ...targets.map(target => target.deviceId)])].filter((id): id is string => Boolean(id));
        let cursor = 0;
        await Promise.all(Array.from({ length: Math.min(2, deviceIds.length) }, async () => {
          while (current() && cursor < deviceIds.length) {
            const deviceId = deviceIds[cursor++];
            const selected = new Map<string, ApprovalChatTarget>();
            const add = (target: ApprovalChatTarget) => selected.set(
              JSON.stringify([target.employeeId, target.sessionId]), target);
            targets.filter(target => target.deviceId === deviceId).forEach(add);
            try {
              const url = new URL(runtimeAPI.getActiveSessionsStreamUrl(null, { deviceId }), window.location.origin);
              const response = await requestScopedRemoteRaw({ deviceId }, url.pathname + url.search, {
                method: 'GET', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8_000)]),
                headers: { Accept: 'text/event-stream' },
              });
              const sessions = await readActiveChatSnapshot(response, async event => event);
              for (const session of sessions) {
                if (session.hasPendingApproval && session.sessionId && session.employeeId)
                  add({ deviceId, employeeId: session.employeeId, sessionId: session.sessionId, title: session.title });
              }
            } catch {
              // Dock targets can still be checked when the activity stream is unavailable.
            }
            if (!current()) return;
            const pageTargets = [...selected.values()];
            try {
              for (let offset = 0; offset < pageTargets.length; offset += 500) {
                const page = pageTargets.slice(offset, offset + 500);
                const response = await tools.p1_chat({
                  action: 'list_pending_requests',
                  targets: page.map(target => ({ employee_id: target.employeeId, session_id: target.sessionId })),
                }, 'Read pending web tool approvals', {
                  employeeId: page[0].employeeId, deviceId, persistExecution: false,
                });
                if (!current()) return;
                const data = response.data;
                if (!response.success || !data || data.action !== 'list_pending_requests' || !data.success)
                  throw new Error('Pending approvals unavailable');
                const next = (data.conversations as SessionConversation[]).flatMap(conversation => {
                  const target = page.find(target => target.sessionId === conversation.id && target.employeeId === conversation.employeeId);
                  if (!target) throw new Error('Unexpected approval owner');
                  return pendingApprovalItems(conversation, { ...target, title: conversation.title || target.title })
                    .filter(item => isNativeApprovalPausedAction(item.approval));
                });
                setItems(previous => [...previous.filter(item => !page.some(target =>
                  target.deviceId === item.deviceId && target.employeeId === item.employeeId && target.sessionId === item.sessionId)), ...next]);
              }
            } catch {
              // A failed refresh must not dismiss a displayed, unresolved approval.
            }
          }
        }));
      } finally {
        running = false;
      }
    };
    const retry = () => { void refresh(); };
    retry();
    const timer = window.setInterval(retry, 30_000);
    window.addEventListener('aglit:task-notification', retry);
    window.addEventListener('focus', retry);
    window.addEventListener('online', retry);
    document.addEventListener('visibilitychange', retry);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener('aglit:task-notification', retry);
      window.removeEventListener('focus', retry);
      window.removeEventListener('online', retry);
      document.removeEventListener('visibilitychange', retry);
    };
  }, [accountScopeKey]);

  return <>
    {items.length > 0 && !open ? <button type="button"
      className="fixed right-4 top-16 z-50 rounded-full border border-neutral-300 bg-white px-4 py-2 text-sm font-medium text-neutral-950 shadow-md"
      onClick={() => setOpen(true)}>Needs approval ({items.length})</button> : null}
    {open && outsideExpandedChat.length > 0 ? <PendingToolApprovalsDialog
      identity={accountScopeKey} items={outsideExpandedChat} onClose={() => setOpen(false)}
      onResolved={resolved => setItems(previous => previous.filter(item => approvalItemKey(item) !== approvalItemKey(resolved)))}
    /> : null}
  </>;
}
