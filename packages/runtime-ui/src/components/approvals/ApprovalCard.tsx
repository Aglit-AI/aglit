import { type ReactNode, useEffect, useState } from 'react';
import type { SessionPausedAction } from '@aglit-ai/types';
import { MousePointerClick } from 'lucide-react';
import { SecureImage } from '../shared/SecureMedia';
import { SwipeDecision } from '../SwipeDecision';
import type { ApprovalPreview } from '../chat/dialog/approvalPreview';
import { LiquidGlass } from '../glass/LiquidGlass';
import { ApprovalActions } from './ApprovalActions';
import { ApprovalToolPreview, useApprovalToolExecution } from './ApprovalToolPreview';

export type ApprovalSwipe = { onApprove: () => void; onReject: () => void; disabled: boolean };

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
 * frame (`frame`) that adds the glass surface and the swipe.
 */
export function ApprovalCard({
  approval, question, preview, showPreview = 'always', header, canDecide, busy, denialReason,
  onApprove, onReject, onDetails, frame = defaultFrame,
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
  frame?: (card: ReactNode, swipe: ApprovalSwipe | undefined) => ReactNode;
}) {
  const [rejecting, setRejecting] = useState(false);
  useEffect(() => { setRejecting(false); }, [approval.id]);

  const subject = approvalSubject(approval);
  const toolExecution = useApprovalToolExecution(approval);
  const enabled = canDecide && !busy;
  const startReject = () => { if (enabled) setRejecting(true); };
  const target = preview?.frameSrc && (showPreview === 'always' || (showPreview === 'click' && preview.overlay)) ? preview : null;
  const details = onDetails && <button type="button" onClick={onDetails}
    className={`mr-auto text-xs font-medium ${muted} underline-offset-4 hover:underline`}>Details</button>;

  const card = <div className="space-y-2">
    {header}
    <p className={`whitespace-pre-wrap break-words text-sm font-semibold leading-snug ${ink}`}>{question}</p>
    {!target && toolExecution ? <ApprovalToolPreview execution={toolExecution} sessionId={approval.sessionId} />
      : subject && subject !== question && <p className={`line-clamp-2 break-all font-mono text-xs ${muted}`}>{subject}</p>}
    {target?.frameSrc && <figure data-swipe-ignore className="relative max-w-[13rem] overflow-hidden rounded-lg bg-black shadow-[0_0_0_0.5px_rgba(15,23,42,0.18),0_6px_16px_-10px_rgba(0,0,0,0.45)]">
      <div className="relative">
        <SecureImage src={target.frameSrc} alt={target.streamLabel ? `Screen: ${target.streamLabel}` : 'The screen this acts on'}
          className="block h-auto w-full" loading="eager" />
        {target.overlay && <span aria-hidden="true" className="absolute size-5 -translate-x-1/2 -translate-y-1/2"
          style={{ left: `${target.overlay.xPercent}%`, top: `${target.overlay.yPercent}%` }}>
          <span className="absolute inset-0 animate-ping rounded-full bg-red-500/60" />
          <span className="absolute inset-1 rounded-full border-2 border-white bg-red-500 shadow-[0_0_0_2px_rgba(0,0,0,0.25)]" />
        </span>}
      </div>
      {(target.streamLabel || target.overlay) && <figcaption className="flex items-center gap-1 truncate bg-black/70 px-2 py-0.5 text-[10px] font-medium text-white">
        {target.overlay && <MousePointerClick size={11} aria-hidden="true" />}
        {[target.overlay ? 'Clicks here' : null, target.streamLabel?.split('\n')[0]].filter(Boolean).join(' · ')}
      </figcaption>}
    </figure>}
    {!canDecide && denialReason && <p className={`text-xs ${muted}`}>{denialReason}</p>}
    <div className="pt-0.5">
      <ApprovalActions rejecting={rejecting} onRejectingChange={next => { if (!next || enabled) setRejecting(next); }}
        canDecide={canDecide} busy={busy} onApprove={onApprove} onReject={onReject} leading={details} />
    </div>
  </div>;

  return <>{frame(card, rejecting ? undefined : { onApprove, onReject: startReject, disabled: !enabled })}</>;
}

/** A glass card that can be swiped right to approve and left to reject. */
function defaultFrame(card: ReactNode, swipe: ApprovalSwipe | undefined) {
  const surface = <LiquidGlass className="rounded-2xl p-3">{card}</LiquidGlass>;
  return swipe ? <SwipeDecision {...swipe} className="rounded-2xl" surfaceClassName="" showHint={false}>{surface}</SwipeDecision> : surface;
}
