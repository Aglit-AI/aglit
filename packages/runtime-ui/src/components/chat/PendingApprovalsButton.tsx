import type { SessionConversation } from '@aglit-ai/types';
import { lazy, Suspense } from 'react';
import { AlertTriangle } from 'lucide-react';

import { usePendingApprovalGroups } from '../../hooks/usePendingApprovalGroups';
import type { ApprovalChatTarget, PendingApprovalItem } from '../../utils/pendingApprovalGroups';
const PendingToolApprovalsDialog = lazy(() => import('./PendingToolApprovalsDialog').then(module => ({ default: module.PendingToolApprovalsDialog })));

export function PendingApprovalsButton({
  targets,
  identity,
  matchesUser,
  onReplyInChat,
  variant = 'default',
}: {
  targets: ApprovalChatTarget[];
  identity: string;
  variant?: 'default' | 'toolbar';
  matchesUser?: (conversation: SessionConversation) => boolean;
  onReplyInChat?: (item: PendingApprovalItem) => boolean;
}) {
  const approvals = usePendingApprovalGroups(targets, identity, matchesUser);
  return (
    <>
      <button
        type="button"
        aria-label="Review pending requests"
        title="Review pending requests"
        aria-haspopup="dialog"
        aria-expanded={approvals.isOpen}
        onClick={() => void approvals.open()}
        className={`inline-flex shrink-0 items-center justify-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/20 ${
          variant === 'toolbar'
            ? `h-9 w-9 border shadow-sm transition sm:h-10 sm:w-10 ${
                approvals.isOpen
                  ? 'border-neutral-950 bg-neutral-950 text-white'
                  : 'border-neutral-200 bg-white text-neutral-700 hover:border-neutral-300 hover:bg-neutral-50'
              }`
            : 'h-8 w-8 text-neutral-600 hover:bg-neutral-50'
        }`}
      >
        <AlertTriangle size={16} aria-hidden="true" />
      </button>
      {approvals.isOpen ? (
        <Suspense fallback={null}><PendingToolApprovalsDialog
          key={identity}
          identity={identity}
          items={approvals.items}
          loading={approvals.loading}
          error={approvals.error}
          onRetry={() => void approvals.open()}
          onClose={approvals.close}
          onReplyInChat={onReplyInChat}
        /></Suspense>
      ) : null}
    </>
  );
}
