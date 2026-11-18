import { createToolPresentation } from '@aglit-ai/types';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';

import { Dialog } from './Dialog';
import { CountBadge } from './CountBadge';
import { NotificationUpdates } from './NotificationUpdates';
import { OversightClarification } from './OversightClarification';
import {
  type OversightApproval,
  type OversightItem,
  type OversightResult,
  approvalPage,
  decideApprovalSnapshot,
  oversightKey,
  snapshotEligiblePage,
} from './approvalOversightModel';

export interface ApprovalOversightDialogProps {
  isOpen: boolean;
  onClose: () => void;
  items: readonly OversightItem[];
  notice?: string;
  inventoryScope?: string;
  hasMoreChats?: boolean;
  loadingChats?: boolean;
  onLoadMoreChats?: () => void;
  // The caller uses the exact original device/session native approval flow, including
  // authentication, native prompts, hold checks and durable audit. This dialog grants none.
  onDecision: (row: OversightApproval, action: 'approve' | 'reject') => Promise<OversightResult>;
  onRefresh: () => void;
}

function navigateTabs(event: KeyboardEvent<HTMLDivElement>) {
  const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  const current = tabs.findIndex(button => button === event.target);
  if (current < 0) return;
  let next: number;
  switch (event.key) {
    case 'ArrowLeft': next = (current + tabs.length - 1) % tabs.length; break;
    case 'ArrowRight': next = (current + 1) % tabs.length; break;
    case 'Home': next = 0; break;
    case 'End': next = tabs.length - 1; break;
    default: return;
  }
  event.preventDefault();
  tabs[next].focus();
  tabs[next].click();
}

const resolvedStatuses = ['approved', 'rejected', 'already_resolved'];
const button = 'min-h-10 rounded-lg border border-neutral-300 px-3 py-2 text-sm font-medium hover:enabled:bg-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500 disabled:opacity-50';
const tabButton = `${button} shrink-0 whitespace-nowrap aria-selected:border-neutral-950 aria-selected:bg-neutral-950 aria-selected:text-white`;

export function ApprovalOversightDialog({
  isOpen,
  onClose,
  items,
  notice,
  inventoryScope,
  hasMoreChats,
  loadingChats,
  onLoadMoreChats,
  onDecision,
  onRefresh,
}: ApprovalOversightDialogProps) {
  const [tab, setTab] = useState<'attention' | 'updates'>('attention');
  const id = useId();
  const [page, setPage] = useState(0);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [details, setDetails] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, OversightResult>>({});
  const scope =
    inventoryScope ??
    JSON.stringify(
      [...new Set(items.map(row => JSON.stringify([row.deviceId])))].sort()
    );
  useEffect(() => {
    setPage(0);
    setSelectedKey(null);
    setDetails(null);
    setResults({});
  }, [scope]);
  const { currentPage, totalPages, rows } = approvalPage(items, page, 10);
  const requests = [...rows, ...items.filter(item => item.kind === 'clarification')];
  const selected = requests.find(item => oversightKey(item) === selectedKey) ?? requests[0];
  const currentKey = selected && oversightKey(selected);
  const result = currentKey ? results[currentKey] : undefined;
  const eligible = snapshotEligiblePage(rows.filter(row => !resolvedStatuses.includes(results[oversightKey(row)]?.status ?? '')));
  const decide = async (selected: readonly OversightApproval[], action: 'approve' | 'reject') => {
    if (inFlight.current || selected.length === 0) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const outcomes = await decideApprovalSnapshot(selected, row => onDecision(row, action));
      setResults(previous => ({
        ...previous,
        ...Object.fromEntries(outcomes.map(result => [result.key, result])),
      }));
      onRefresh();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  return (
    <Dialog
      isOpen={isOpen}
      onClose={() => { if (!inFlight.current) onClose(); }}
      title="Notifications"
      showHeaderIcon={false}
      maxWidth="3xl"
      zIndex={100140}
      fullScreenOnCompact
      contentClassName="px-4 sm:px-6"
    >
      <div className="sticky top-0 z-10 border-b border-neutral-200 bg-white py-3">
        <div role="tablist" aria-label="Notifications" className="flex gap-2 overflow-x-auto px-0.5 py-0.5" onKeyDown={navigateTabs}>
          {(['attention', 'updates'] as const).map(value => (
            <button key={value} type="button" role="tab" id={`${id}-${value}-tab`}
              aria-selected={tab === value} aria-controls={`${id}-${value}`} tabIndex={tab === value ? 0 : -1}
              className={tabButton} onClick={() => setTab(value)}>
              {value === 'attention' ? (
                <span className="inline-flex items-center gap-2">
                  Needs Attention <CountBadge count={items.length} />
                </span>
              ) : 'Updates'}
            </button>
          ))}
        </div>
      </div>
      <div id={`${id}-updates`} role="tabpanel" aria-labelledby={`${id}-updates-tab`} hidden={tab !== 'updates'} className="py-4">
        {tab === 'updates' && <NotificationUpdates />}
      </div>
      <div id={`${id}-attention`} role="tabpanel" aria-labelledby={`${id}-attention-tab`} hidden={tab !== 'attention'} className="space-y-4 py-4">
        {notice && <p role="status" className="text-sm text-neutral-600">{notice}</p>}
        {requests.length > 0 && (
          <div role="tablist" aria-label="Requests" className="flex gap-2 overflow-x-auto px-0.5 py-0.5" onKeyDown={navigateTabs}>
            {requests.map((item, index) => {
              const key = oversightKey(item);
              const active = key === currentKey;
              return (
                <button key={key} type="button" role="tab" id={`${id}-request-${index}`}
                  aria-selected={active} aria-controls={`${id}-request-content`} tabIndex={active ? 0 : -1}
                  className={`${tabButton} flex max-w-[80vw] items-center gap-2`}
                  onClick={() => setSelectedKey(key)}>
                  <span className="text-xs font-semibold">{item.kind === 'approval' ? 'Approve' : 'Reply'}</span>
                  <span className="truncate">{item.ticketId || item.taskName || 'Chat'}</span>
                </button>
              );
            })}
          </div>
        )}
        {selected ? (
          <article key={currentKey} id={`${id}-request-content`} role="tabpanel"
            aria-labelledby={`${id}-request-${requests.indexOf(selected)}`} className="space-y-3 border-b border-neutral-200 pb-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-base font-semibold text-neutral-950">{selected.taskName || 'Chat'}</h3>
              <a className="text-sm text-neutral-600 underline" href={selected.chatPath}>Open original chat</a>
            </div>
            {selected.kind === 'approval' ? (
              <>
                <p className="whitespace-pre-wrap break-words text-sm leading-6">{selected.reason}</p>
                {details === currentKey && (
                  <div className="space-y-1 text-sm text-neutral-600">
                    <p>{createToolPresentation({ toolName: selected.toolName }).displayName}</p>
                    <p>{selected.requestedAt}</p>
                    {selected.denialReason && <p>{selected.denialReason}</p>}
                  </div>
                )}
                {result && (
                  <p role="status" className="text-sm">
                    {result.message || (result.status === 'already_resolved'
                      ? 'Already resolved'
                      : result.status.charAt(0).toUpperCase() + result.status.slice(1))}
                  </p>
                )}
                {!selected.canApprove && selected.denialReason && details !== currentKey && (
                  <p className="text-sm text-neutral-600">{selected.denialReason}</p>
                )}
                <div className="flex flex-wrap gap-2">
                  {(['approve', 'reject'] as const).map(action => (
                    <button key={action} type="button" className={button}
                      disabled={busy || selected.canApprove !== true || resolvedStatuses.includes(result?.status ?? '')}
                      onClick={() => void decide([selected], action)}>
                      {action === 'approve' ? 'Approve' : 'Reject'}
                    </button>
                  ))}
                  <button type="button" className={button} aria-expanded={details === currentKey}
                    onClick={() => setDetails(details === currentKey ? null : currentKey ?? null)}>
                    Details
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="whitespace-pre-wrap break-words text-sm leading-6">{selected.question}</p>
                <OversightClarification row={selected} onAnswered={onRefresh} />
              </>
            )}
          </article>
        ) : !notice && <p className="py-6 text-sm text-neutral-600">Nothing needs attention.</p>}
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={button} disabled={busy || loadingChats} onClick={onRefresh}>Refresh</button>
          {hasMoreChats && onLoadMoreChats && (
            <button type="button" className={button} disabled={busy || loadingChats} onClick={onLoadMoreChats}>Load more requests</button>
          )}
          {eligible.length > 1 && (
            <button type="button" className={button} disabled={busy || loadingChats} onClick={() => void decide(eligible, 'approve')}>
              {busy ? 'Processing…' : 'Approve all on this page'}
            </button>
          )}
          {totalPages > 1 && <>
            <button type="button" className={button} disabled={busy || currentPage === 0} onClick={() => setPage(currentPage - 1)}>Previous</button>
            <span className="text-xs text-neutral-600">Page {currentPage + 1} of {totalPages}</span>
            <button type="button" className={button} disabled={busy || currentPage + 1 === totalPages} onClick={() => setPage(currentPage + 1)}>Next</button>
          </>}
        </div>
      </div>
    </Dialog>
  );
}
