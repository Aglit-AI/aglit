import { type ReactNode, useEffect, useRef, useState } from 'react';
import { glassButtonClass, glassFieldClass, glassPrimaryClass } from '../glass/LiquidGlass';
import { disconnectedApprovalMessage } from '../../utils/disconnectedApproval';

// Keep the shared touch target while giving approval actions a lighter footprint.
// The same pair every notification card uses: plain glass, and primary glass for the main action.
const approvalButtonClass = `${glassButtonClass} shrink-0`;

/**
 * Reject and Approve for one pending approval, shared by the approval card and
 * the tool detail dialog. Reject first asks why; the reason goes back to the
 * employee. `rejecting` is owned by the host so it can pause gestures or open
 * the reason form from elsewhere.
 */
export function ApprovalActions({
  rejecting, onRejectingChange, canDecide, busy, onApprove, onReject, requireReason = true,
  approveLabel = 'Approve', rejectLabel = 'Reject', leading, extra, executionDisconnected,
}: {
  executionDisconnected?: boolean;
  rejecting: boolean;
  onRejectingChange: (rejecting: boolean) => void;
  canDecide: boolean;
  busy: 'approve' | 'reject' | null;
  onApprove: () => void;
  onReject: (reason: string) => void;
  requireReason?: boolean;
  approveLabel?: string;
  rejectLabel?: string;
  /** Shown at the start of the row, e.g. a Details link. */
  leading?: ReactNode;
  /** Shown just before Reject, e.g. a host-specific action. */
  extra?: ReactNode;
}) {
  const [reason, setReason] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (rejecting) input.current?.focus(); else setReason(''); }, [rejecting]);
  const enabled = canDecide && !busy;
  const reasonMissing = requireReason && !reason.trim();
  const rejectText = executionDisconnected && rejectLabel === 'Reject' ? 'Reject expired request' : rejectLabel;

  if (rejecting) return <form className="space-y-2" onSubmit={event => {
    event.preventDefault();
    if (enabled && !reasonMissing) onReject(reason.trim());
  }}>
    <textarea ref={input} rows={2} maxLength={2000} value={reason} required={requireReason} disabled={busy === 'reject'}
      aria-label="Why reject?" placeholder={requireReason ? 'Why? Tell the employee what to do instead…' : 'Why? (optional)'}
      onChange={event => setReason(event.target.value)}
      onKeyDown={event => {
        if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
        event.preventDefault();
        if (!event.repeat && !reasonMissing) event.currentTarget.form?.requestSubmit();
      }}
      className={`${glassFieldClass} resize-none`} />
    <div className="flex items-center justify-end gap-2">
      <button type="button" className={approvalButtonClass} disabled={busy === 'reject'}
        onClick={() => onRejectingChange(false)}>Cancel</button>
      <button type="submit" className={`${approvalButtonClass} ${glassPrimaryClass}`} disabled={!enabled || reasonMissing}>
        {busy === 'reject' ? 'Rejecting…' : rejectText}
      </button>
    </div>
  </form>;

  return <>
    {executionDisconnected && <p role="status" className="mb-2 text-xs text-[var(--aglit-color-secondary)]">
      {disconnectedApprovalMessage}
    </p>}
    <div className="flex items-center justify-end gap-2">
      {leading}
      {extra}
      <button type="button" data-testid="tool-approval-reject-button" className={approvalButtonClass}
        disabled={!enabled} onClick={() => onRejectingChange(true)}>{rejectText}</button>
      {!executionDisconnected && <button type="button" data-testid="tool-approval-approve-button" className={`${approvalButtonClass} ${glassPrimaryClass}`}
        disabled={!enabled} onClick={onApprove}>{busy === 'approve' ? 'Approving…' : approveLabel}</button>}
    </div>
  </>;
}
