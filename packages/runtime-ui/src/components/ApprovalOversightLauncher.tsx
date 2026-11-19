import { useEffect, useRef, useState } from 'react';

import { Bell } from 'lucide-react';

import { runtimeAPI } from '../api/runtime-api';
import { useNotificationActionCount } from '../hooks/useNotificationActionCount';
import { CountBadge } from './CountBadge';
import { ApprovalOversightDialog } from './ApprovalOversightDialog';
import { type OversightItem, oversightKey } from './approvalOversightModel';

export function ApprovalOversightLauncher({
  employeeId,
  deviceId,
}: {
  employeeId?: string | null;
  deviceId?: string | null;
}) {
  const { count: actionCount, refresh: refreshActionCount } = useNotificationActionCount(deviceId, employeeId);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<OversightItem[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const nextOffset = useRef(0);
  const failedReads = useRef(0);
  const inFlight = useRef(false);
  const generation = useRef(0);
  const scope = JSON.stringify([deviceId, employeeId]);
  useEffect(() => {
    generation.current++;
    setOpen(false);
    setItems([]);
    setError('');
    setLoading(false);
    setHasMore(true);
    nextOffset.current = 0;
    failedReads.current = 0;
    inFlight.current = false;
  }, [scope]);
  const refresh = async (append = false) => {
    if (!deviceId || inFlight.current) return;
    inFlight.current = true;
    const current = ++generation.current;
    const result: OversightItem[] = [];
    const offset = append ? nextOffset.current : 0;
    let failures = append ? failedReads.current : 0;
    if (!append) {
      nextOffset.current = 0;
      failedReads.current = 0;
      setHasMore(true);
    }
    setError('');
    if (!append) setItems([]);
    setLoading(true);
    try {
      // One authorized page per interaction, independent of recent-chat filters/loading.
      const page = await runtimeAPI.listApprovalOversightTargets(deviceId, offset, employeeId);
      if (generation.current !== current) return;
      if (
        !page.success ||
        !Array.isArray(page.summaries) ||
        page.summaries.length > 50 ||
        typeof page.hasMore !== 'boolean' ||
        (page.hasMore && page.summaries.length === 0) ||
        page.summaries.some(row => !row.id || !row.employeeId || (employeeId && row.employeeId !== employeeId))
      )
        throw new Error('Authorized chat page unavailable');
      const targets = [
        ...new Map(
          page.summaries.map(row => [
            JSON.stringify([row.employeeId, row.id]),
            { sessionId: row.id, employeeId: row.employeeId },
          ])
        ).values(),
      ];
      const remaining = [...targets];
      const inspectNext = async () => {
      while (remaining.length && generation.current === current) {
        const target = remaining.shift()!;
        try {
          const response = await runtimeAPI.listApprovalOversight(
            target.sessionId,
            target.employeeId,
            {
              deviceId,
            }
          );
          if (
            !Array.isArray(response.items) ||
            response.items.some(
              row =>
                row.deviceId !== deviceId ||
                row.sessionId !== target.sessionId ||
                row.employeeId !== target.employeeId
            )
          )
            throw new Error('Scope changed');
          if (generation.current !== current) return;
          result.push(...response.items);
          // Publish authorized rows as they arrive, rather than waiting for every chat.
          setItems(previous => [...new Map(
            [...(append ? previous : []), ...result].map(row => [oversightKey(row), row])
          ).values()]);
        } catch {
          failures++;
        }
      }
      };
      await Promise.all(Array.from({ length: Math.min(3, targets.length) }, inspectNext));
      if (generation.current !== current) return;
      nextOffset.current = offset + page.summaries.length;
      failedReads.current = failures;
      setHasMore(page.hasMore);
      setItems(previous => [
        ...new Map(
          [...(append ? previous : []), ...result].map(row => [oversightKey(row), row])
        ).values(),
      ]);
      setError(
        failures
          ? `${failures} original chat inventories could not be read. Inventory is incomplete; refresh or open their original chats.`
          : ''
      );
    } catch {
      if (generation.current === current) {
        setHasMore(true);
        setError(
          'Authorized chat page could not be read. Inventory is incomplete; refresh to retry.'
        );
      }
    } finally {
      if (generation.current === current) {
        inFlight.current = false;
        setLoading(false);
      }
    }
  };
  return (
    <>
      <button
        type="button"
        className="aglit-remote-header-icon-button relative shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/20"
        aria-label={actionCount ? `Notifications, ${actionCount} actions need attention` : 'Notifications'}
        title={actionCount ? `Notifications: ${actionCount} actions need attention` : 'Notifications'}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          if (document.activeElement instanceof HTMLElement &&
              document.activeElement.matches('textarea, input, [contenteditable="true"]')) {
            document.activeElement.blur();
          }
          setOpen(true);
          void refresh();
        }}
      >
        <Bell size={16} aria-hidden="true" />
        <CountBadge count={actionCount ?? 0} className="absolute -right-1 -top-1" />
      </button>
      {open && <ApprovalOversightDialog
        key={scope}
        isOpen
        onClose={() => {
          generation.current++;
          inFlight.current = false;
          setLoading(false);
          setOpen(false);
        }}
        items={items}
        notice={
          !deviceId
            ? 'Select a connected computer to review requests.'
            : error || (loading ? 'Loading requests…' : '')
        }
        hasMoreChats={Boolean(deviceId) && hasMore}
        loadingChats={loading}
        onLoadMoreChats={() => void refresh(true)}
        onDecision={(row, action, reason) => runtimeAPI.decideApprovalOversight(row, action, reason)}
        onResolved={row => {
          setItems(previous => previous.filter(item => oversightKey(item) !== oversightKey(row)));
          void refreshActionCount();
        }}
        onRefresh={() => {
          void refresh();
          void refreshActionCount();
        }}
      />}
    </>
  );
}
