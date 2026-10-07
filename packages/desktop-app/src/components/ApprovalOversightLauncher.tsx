import React, { useEffect, useRef, useState } from 'react';

import { runtimeAPI } from '../api/runtime-api';
import { ApprovalOversightDialog } from './ApprovalOversightDialog';
import type { OversightItem } from './approvalOversightModel';

export function ApprovalOversightLauncher({
  sessions,
  deviceId,
  workspaceId,
}: {
  sessions: readonly { sessionId: string; agentId?: string }[];
  deviceId?: string | null;
  workspaceId?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<OversightItem[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const generation = useRef(0);
  const scope = JSON.stringify([workspaceId, deviceId]);
  useEffect(() => {
    generation.current++;
    setOpen(false);
    setItems([]);
    setError('');
    setLoading(false);
  }, [scope]);
  const refresh = async () => {
    if (!deviceId || !workspaceId) return;
    const current = ++generation.current;
    const result: OversightItem[] = [];
    let failures = 0;
    setLoading(true);
    // Bounded authorized chat page supplied by the host; no cross-workspace discovery.
    const targets = [...new Map(sessions.map(row => [row.sessionId, { ...row }])).values()];
    for (const target of targets.slice(0, 50)) {
      if (generation.current !== current) return;
      if (!target.agentId) {
        failures++;
        continue;
      }
      try {
        const response = await runtimeAPI.listApprovalOversight(target.sessionId, target.agentId, {
          deviceId,
          workspaceId,
        });
        if (
          !Array.isArray(response.items) ||
          response.items.some(
            row =>
              row.deviceId !== deviceId ||
              row.workspaceId !== workspaceId ||
              row.sessionId !== target.sessionId ||
              row.agentId !== target.agentId
          )
        )
          throw new Error('Scope changed');
        result.push(...response.items);
      } catch {
        failures++;
      }
    }
    if (generation.current !== current) return;
    setItems(result);
    setError(
      failures
        ? `${failures} original chat inventories could not be read. Refresh or open their original chats.`
        : ''
    );
    setLoading(false);
  };
  if (!deviceId || !workspaceId) return null;
  return (
    <>
      <button
        type="button"
        className="rounded border border-neutral-300 px-2 py-1 text-xs"
        onClick={() => {
          setOpen(true);
          void refresh();
        }}
      >
        Review pending requests
      </button>
      {open && (
        <div role="status" className="text-xs">
          {loading ? 'Loading original requests…' : error}
          {error && (
            <button type="button" disabled={loading} onClick={() => void refresh()}>
              Refresh
            </button>
          )}
        </div>
      )}
      <ApprovalOversightDialog
        isOpen={open}
        onClose={() => setOpen(false)}
        items={items}
        notice={loading ? 'Loading original requests…' : error}
        onDecision={(row, action) => runtimeAPI.decideApprovalOversight(row, action)}
        onRefresh={() => void refresh()}
      />
    </>
  );
}
