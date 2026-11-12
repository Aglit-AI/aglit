import { createToolPresentation } from '@aglit-ai/types';
import { useEffect, useRef, useState } from 'react';

import { Dialog } from './Dialog';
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
  const [tab, setTab] = useState<'all' | 'approvals' | 'clarifications'>('all');
  const [page, setPage] = useState(0);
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
    setDetails(null);
    setResults({});
  }, [scope]);
  const { currentPage, totalPages, rows } = approvalPage(items, page, 10);
  const questions = items.filter(item => item.kind === 'clarification');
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
  const button = 'min-h-10 rounded-lg border border-neutral-300 px-3 py-2 text-xs font-medium transition-colors hover:enabled:bg-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500 disabled:opacity-50';
  return (
    <Dialog
      isOpen={isOpen}
      onClose={() => {
        if (!inFlight.current) onClose();
      }}
      title="Pending requests"
      maxWidth="3xl"
      fullScreenOnCompact
    >
      <div className="space-y-3 text-neutral-900">
        {notice && <p role="status" className="rounded-lg bg-neutral-50 p-3 text-xs leading-5 text-neutral-600">{notice}</p>}
        {hasMoreChats && onLoadMoreChats && (
          <button
            type="button"
            className={button}
            disabled={busy || loadingChats}
            onClick={onLoadMoreChats}
          >
            Inspect next chats
          </button>
        )}
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm text-neutral-600">Review requests and reply without leaving this dialog.</p>
          <button type="button" className={button} disabled={busy || loadingChats} onClick={onRefresh}>Refresh</button>
        </div>
        <div role="tablist" aria-label="Requests" className="grid grid-cols-3 gap-1 rounded-xl bg-neutral-100 p-1">
          <button type="button" className={`${button} aria-selected:border-neutral-950 aria-selected:bg-neutral-950 aria-selected:text-white`}
            role="tab" id="oversight-all-tab" aria-selected={tab === 'all'} aria-controls="oversight-all"
            onClick={() => setTab('all')}>All ({items.length})</button>
          <button
            type="button"
            className={`${button} aria-selected:border-neutral-950 aria-selected:bg-neutral-950 aria-selected:text-white`}
            role="tab"
            id="oversight-clarifications-tab"
            aria-selected={tab === 'clarifications'}
            aria-controls="oversight-clarifications"
            onClick={() => setTab('clarifications')}
          >
            Needs input ({questions.length})
          </button>
          <button
            type="button"
            className={`${button} aria-selected:border-neutral-950 aria-selected:bg-neutral-950 aria-selected:text-white`}
            role="tab"
            id="oversight-approvals-tab"
            aria-selected={tab === 'approvals'}
            aria-controls="oversight-approvals"
            onClick={() => setTab('approvals')}
          >
            Approvals ({items.filter(item => item.kind === 'approval').length})
          </button>
        </div>
        <div id="oversight-all" role={tab === 'all' ? 'tabpanel' : undefined} aria-labelledby={tab === 'all' ? 'oversight-all-tab' : undefined} className="space-y-4">
        {tab !== 'clarifications' && (
          <div
            role="tabpanel"
            id="oversight-approvals"
            aria-labelledby="oversight-approvals-tab"
            className="space-y-3"
          >
            <div className="space-y-3">
                  {rows.map(row => {
                    const key = oversightKey(row);
                    const result = results[key];
                    const resolved =
                      result &&
                      ['approved', 'rejected', 'already_resolved'].includes(result.status);
                    return (
                      <article key={key} className="min-w-0 space-y-3 rounded-xl border border-neutral-200 bg-white p-4">
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <h3 className="text-sm font-semibold">{row.taskName || 'Chat'}</h3>
                          <a className="text-xs text-neutral-600 underline" href={row.chatPath}>
                            {row.ticketId || 'Open chat'}
                          </a>
                        </div>
                        <div className="text-sm">
                          <p className="whitespace-pre-wrap break-words">{row.reason}</p>
                          {details === key && (
                            <div className="mt-2 space-y-1">
                              <p>{createToolPresentation({ toolName: row.toolName }).displayName}</p>
                              <p>{row.requestedAt}</p>
                              {row.denialReason && <p>{row.denialReason}</p>}
                            </div>
                          )}
                          {result && (
                            <p role="status" className="mt-2">
                              {result.status === 'already_resolved'
                                ? 'Already resolved'
                                : result.status.charAt(0).toUpperCase() + result.status.slice(1)}
                              {result.message ? `: ${result.message}` : ''}
                            </p>
                          )}
                        </div>
                        <div>
                          <div className="flex flex-wrap gap-1">
                            <button
                              className={button}
                              disabled={
                                busy || row.canApprove !== true || Boolean(resolved)
                              }
                              title={row.denialReason}
                              onClick={() => void decide([row], 'approve')}
                            >
                              Approve
                            </button>
                            <button
                              className={button}
                              disabled={
                                busy || row.canApprove !== true || Boolean(resolved)
                              }
                              title={row.denialReason}
                              onClick={() => void decide([row], 'reject')}
                            >
                              Reject
                            </button>
                            <button
                              className={button}
                              aria-expanded={details === key}
                              onClick={() => setDetails(details === key ? null : key)}
                            >
                              Details
                            </button>
                          </div>
                        </div>
                      </article>
                    );
                  })}

            </div>
            {rows.length === 0 && <p>No approvals loaded. Refresh or inspect more chats.</p>}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                className={button}
                disabled={
                  busy ||
                  loadingChats ||
                  !rows.some(
                    row =>
                      row.canApprove &&
                      row.canBatchApprove &&
                      !['approved', 'rejected', 'already_resolved'].includes(
                        results[oversightKey(row)]?.status || ''
                      )
                  )
                }
                onClick={() =>
                  void decide(
                    snapshotEligiblePage(
                      rows.filter(
                        row =>
                          !['approved', 'rejected', 'already_resolved'].includes(
                            results[oversightKey(row)]?.status || ''
                          )
                      )
                    ),
                    'approve'
                  )
                }
              >
                {busy ? 'Processing…' : 'Approve all on this page'}
              </button>
              <span className="text-xs">
                Page {currentPage + 1} of {totalPages}
              </span>
              <div className="flex gap-1">
                <button
                  className={button}
                  disabled={busy || currentPage === 0}
                  onClick={() => setPage(currentPage - 1)}
                >
                  Previous
                </button>
                <button
                  className={button}
                  disabled={busy || currentPage + 1 === totalPages}
                  onClick={() => setPage(currentPage + 1)}
                >
                  Next
                </button>
              </div>
            </div>
            <p className="text-xs text-neutral-600">
              Approve all reviews eligible requests on this page. Each request keeps its own
              approval checks.
            </p>
          </div>
        )}
        {tab !== 'approvals' && (
          <div
            role="tabpanel"
            id="oversight-clarifications"
            aria-labelledby="oversight-clarifications-tab"
            className="space-y-3"
          >
            {questions.length === 0 && <p>No questions loaded. Refresh or inspect more chats.</p>}
            {questions.map(row => (
              <article
                key={oversightKey(row)}
                className="space-y-2 border-b border-neutral-200 pb-3"
              >
                <p className="text-sm font-semibold">{row.taskName || 'Chat'}</p>
                <p className="whitespace-pre-wrap break-words text-sm">{row.question}</p>
                <OversightClarification row={row} onAnswered={onRefresh} />
                <a className="underline" href={row.chatPath}>
                  {row.ticketId ? `${row.ticketId} · Open original chat` : 'Open original chat'}
                </a>
              </article>
            ))}
          </div>
        )}
        </div>
      </div>
    </Dialog>
  );
}
