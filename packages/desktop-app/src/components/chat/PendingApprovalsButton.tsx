import type { SessionConversation } from '@aglit-ai/types';
import { AlertTriangle } from 'lucide-react';

import { usePendingApprovalGroups } from '../../hooks/usePendingApprovalGroups';
import type { ApprovalChatTarget } from '../../utils/pendingApprovalGroups';
import { PendingToolApprovalsDialog } from './PendingToolApprovalsDialog';

export function PendingApprovalsButton({
  targets,
  identity,
  matchesUser,
}: {
  targets: ApprovalChatTarget[];
  identity: string;
  matchesUser?: (conversation: SessionConversation) => boolean;
}) {
  const approvals = usePendingApprovalGroups(targets, identity, matchesUser);
  return (
    <>
      <button
        type="button"
        aria-label="Review pending tool approvals"
        title="Review pending tool approvals"
        aria-haspopup="dialog"
        aria-expanded={approvals.isOpen}
        onClick={() => void approvals.open()}
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-amber-600 hover:bg-amber-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/20"
      >
        <AlertTriangle size={16} aria-hidden="true" />
      </button>
      {approvals.isOpen ? (
        <PendingToolApprovalsDialog
          key={identity}
          identity={identity}
          items={approvals.items}
          loading={approvals.loading}
          error={approvals.error}
          onRetry={() => void approvals.open()}
          onClose={approvals.close}
        />
      ) : null}
    </>
  );
}
