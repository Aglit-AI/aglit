import { useEffect, useRef, useState } from 'react';

import { AlertTriangle } from 'lucide-react';

import { runtimeAPI } from '../api/runtime-api';
import { ApprovalOversightDialog } from './ApprovalOversightDialog';
import { type OversightItem, oversightKey } from './approvalOversightModel';

export function ApprovalOversightLauncher({
  employeeId,
  deviceId,
}: {
  employeeId?: string | null;
  deviceId?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<OversightItem[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [inspected, setInspected] = useState(0);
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
    setInspected(0);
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
      setInspected(0);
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
          page.summaries
            // Native catalogue rows without pending work need no full-history read.
            // Older summaries without attention flags still get inspected.
            .filter(row => row.hasPendingApproval !== false || row.awaitingUserMessage !== false)
            .map(row => [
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
      setInspected(nextOffset.current);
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
  if (!deviceId) return null;
  return (
    <>
      <button
        type="button"
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-neutral-600 hover:bg-neutral-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/20"
        aria-label="Review pending requests"
        title="Review pending requests"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setOpen(true);
          void refresh();
        }}
      >
        <AlertTriangle size={16} aria-hidden="true" />
      </button>
      <ApprovalOversightDialog
        isOpen={open}
        onClose={() => {
          generation.current++;
          inFlight.current = false;
          setLoading(false);
          setOpen(false);
        }}
        items={items}
        inventoryScope={scope}
        notice={
          loading
            ? 'Loading original requests… Inventory is incomplete.'
            : [
                error,
                hasMore
                  ? `Inventory is incomplete. ${inspected} chats inspected; more authorized chats may remain.`
                  : `${inspected} authorized chats inspected.`,
              ]
                .filter(Boolean)
                .join(' ')
        }
        hasMoreChats={hasMore}
        loadingChats={loading}
        onLoadMoreChats={() => void refresh(true)}
        onDecision={(row, action) => runtimeAPI.decideApprovalOversight(row, action)}
        onRefresh={() => void refresh()}
      />
    </>
  );
}
