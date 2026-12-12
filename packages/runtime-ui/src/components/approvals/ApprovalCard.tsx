import { NotificationActions } from '../notifications/NotificationActions';
import { type ReactNode, useEffect, useState } from 'react';
import type { SessionPausedAction } from '@aglit-ai/types';
import { MousePointerClick } from 'lucide-react';
import { openExpandableMediaDialog } from '../shared/ExpandableSecureMedia';
import { SecureImage } from '../shared/SecureMedia';
import type { ApprovalPreview } from '../chat/dialog/approvalPreview';
import { ApprovalActions } from './ApprovalActions';
import { useApprovalDecision } from './approvalDecisions';
import { ApprovalToolPreview, useApprovalToolExecution } from './ApprovalToolPreview';

/** The approval's subject in one line: the command, address or path it acts on (never a raw tool id). */
export function approvalSubject(pending: SessionPausedAction): string | null {
  const args = (pending.tool?.arguments ?? {}) as Record<string, unknown>;
  for (const key of ['command', 'cmd', 'url', 'path', 'file_path', 'query', 'text']) {
    const value = args[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

const ink = 'text-[var(--aglit-color-text)]';
const muted = 'text-[var(--aglit-color-secondary)]';

/**
 * One pending approval, decided in place: what it will do, where (with the click
 * target marked on the screen it acts on), and Reject (with a reason) or Approve.
 * The same card sits in a chat window and in Notifications; each host gives it a
 * frame (`frame`) that adds the glass surface.
 *
 * A decision this window has sent for the request shows here too, whichever surface
 * sent it: "Approving…" with the buttons off while it is on its way, the final state
 * once it is recorded, and the reason on the line below the buttons when it failed.
 * That line is always there, so showing a reason never moves the card.
 */
export function ApprovalCard({
  approval, question, preview, showPreview = 'always', header, canDecide, busy, denialReason,
  onApprove, onReject, onDetails, moreActions, belowActions, frame = defaultFrame,
}: {
  approval: SessionPausedAction;
  question: string;
  preview?: ApprovalPreview | null;
  /** 'click' shows the screen only when it marks a click target (the host already shows the screen). */
  showPreview?: 'always' | 'click' | 'never';
  header?: ReactNode;
  canDecide: boolean;
  busy: 'approve' | 'reject' | null;
  denialReason?: string;
  onApprove: () => void;
  onReject: (reason: string) => void;
  onDetails?: () => void;
  /** Shown beside Details, e.g. a host's "More Actions" for the task behind the request. */
  moreActions?: ReactNode;
  /** Shown under the action row, e.g. what "More Actions" expands into. */
  belowActions?: ReactNode;
  frame?: (card: ReactNode) => ReactNode;
}) {
  const [rejecting, setRejecting] = useState(false);
  useEffect(() => { setRejecting(false); }, [approval.id]);

  const subject = approvalSubject(approval);
  const toolExecution = useApprovalToolExecution(approval);
  const decision = useApprovalDecision(approval.id);
  const sending = busy ?? (decision?.state === 'sending' ? decision.action : null);
  const decided = decision?.state === 'decided';
  const failure = !sending && decision?.state === 'failed' ? decision.error || 'The decision was not recorded.' : '';
  const enabled = canDecide && !sending && !decided;
  // A screenshot that fails to load is dropped instead of showing an error box.
  const [failedFrame, setFailedFrame] = useState<string>();
  const target = preview?.frameSrc && preview.frameSrc !== failedFrame
    && (showPreview === 'always' || (showPreview === 'click' && preview.overlay)) ? preview : null;
  const details = (onDetails || moreActions) && <div className="mr-auto flex min-w-0 items-center gap-3">
    {moreActions}
    {onDetails && <button type="button" onClick={onDetails}
      className={`text-xs font-medium ${muted} underline-offset-4 hover:underline`}>Details</button>}
  </div>;

  const card = <div className="space-y-1.5">
    {header}
    <p className={`whitespace-pre-wrap break-words text-sm font-semibold leading-snug ${ink}`}>{question}</p>
    {!target && toolExecution ? <ApprovalToolPreview execution={toolExecution} sessionId={approval.sessionId} />
      : subject && subject !== question && <p className={`line-clamp-2 break-all font-mono text-xs ${muted}`}>{subject}</p>}
    {target?.frameSrc && <figure data-swipe-ignore className="relative max-w-[11rem] overflow-hidden rounded-lg bg-black shadow-[0_0_0_0.5px_rgba(15,23,42,0.18),0_6px_16px_-10px_rgba(0,0,0,0.45)]">
      <button type="button" aria-label="Enlarge approval screenshot" aria-haspopup="dialog"
        className="relative block w-full cursor-zoom-in focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white"
        onClick={(event) => {
          event.stopPropagation();
          openExpandableMediaDialog({
            src: target.frameSrc ?? undefined,
            kind: 'image',
            title: target.streamLabel ? `Approval screenshot: ${target.streamLabel.split('\n')[0]}` : 'Approval screenshot',
          });
        }}>
        <SecureImage src={target.frameSrc} alt={target.streamLabel ? `Screen: ${target.streamLabel}` : 'The screen this acts on'}
          className="block h-auto w-full" loading="eager"
          errorFallback={<OnImageFailure onFail={() => setFailedFrame(target.frameSrc ?? undefined)} />} />
        {target.overlay && <span aria-hidden="true" className="absolute size-5 -translate-x-1/2 -translate-y-1/2"
          style={{ left: `${target.overlay.xPercent}%`, top: `${target.overlay.yPercent}%` }}>
          <span className="absolute inset-0 animate-ping rounded-full bg-red-500/60" />
          <span className="absolute inset-1 rounded-full border-2 border-white bg-red-500 shadow-[0_0_0_2px_rgba(0,0,0,0.25)]" />
        </span>}
      </button>
      {(target.streamLabel || target.overlay) && <figcaption className="flex items-center gap-1 truncate bg-black/70 px-2 py-0.5 text-[10px] font-medium text-white">
        {target.overlay && <MousePointerClick size={11} aria-hidden="true" />}
        {[target.overlay ? 'Clicks here' : null, target.streamLabel?.split('\n')[0]].filter(Boolean).join(' · ')}
      </figcaption>}
    </figure>}
    {!canDecide && denialReason && <p className={`text-xs ${muted}`}>{denialReason}</p>}
    <NotificationActions>
    <div>
      {decided
        ? <div className="flex min-h-9 items-center justify-end gap-2">
          {details}
          <p role="status" data-testid="tool-approval-final-state" className={`text-sm font-medium ${muted}`}>{decision?.label || 'Decided'}</p>
        </div>
        : <ApprovalActions rejecting={rejecting} onRejectingChange={next => { if (!next || enabled) setRejecting(next); }}
          executionDisconnected={approval.executionDisconnected}
          canDecide={canDecide} busy={sending} onApprove={onApprove} onReject={onReject} leading={details} />}
      <p role={failure ? 'alert' : undefined} data-action="approval-decision" data-result={failure ? 'failed' : undefined}
        title={failure || undefined}
        className="mt-1 min-h-4 truncate text-right text-xs leading-4 text-[var(--aglit-color-danger)]">{failure}</p>
      {belowActions}
    </div>
    </NotificationActions>
  </div>;

  return <>{frame(card)}</>;
}

/** In a chat the card sits on the same surface as the rest of the chat. */
function defaultFrame(card: ReactNode) {
  return <section className="rounded-2xl border border-[var(--aglit-line-soft)] bg-[var(--aglit-color-surface)] p-2.5 text-[var(--aglit-color-text)]">{card}</section>;
}

/** Rendered as a SecureImage `errorFallback`: reports the failure and shows nothing. */
export function OnImageFailure({ onFail }: { onFail: () => void }) {
  useEffect(() => { onFail(); }, []);
  return null;
}
