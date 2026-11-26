import { useState } from 'react';
import type { SessionPausedAction, ToolExecutionRecord } from '@aglit-ai/types';
import { ToolDetailDialog } from '../components/chat/ToolDetailDialog';

const args = { x_aglit_ai_tool_reason: 'Check the current goal.' };
const result = { goal: { objective: 'Make tool results readable on phones.', status: 'active',
  tokensUsed: 12400, tokenBudget: 40000, timeUsedSeconds: 430 }, remainingTokens: 27600 };
const execution = {
  id: 'preview-tool', filePath: '', toolName: 'get_goal', arguments: args, result, isError: false,
  timestamp: new Date('2026-11-24T02:00:00Z'),
  metadata: { displayName: 'Goal', toolReason: args.x_aglit_ai_tool_reason },
  presentation: { resolvedToolId: 'get_goal', displayName: 'Goal', reason: args.x_aglit_ai_tool_reason },
  fullToolData: { request: { arguments: args }, response: result },
} as ToolExecutionRecord;
const approval = {
  id: 'preview-approval', type: 'tool', status: 'pending',
  approvalRequest: 'Can I run the release script on Mike?',
  tool: { name: 'p1_terminal', arguments: { command: 'bash scripts/release.sh --staging' } },
} as unknown as SessionPausedAction;

/** The tool detail dialog on its own: a finished tool, or a pending approval. */
export default function ToolDialogPreview() {
  const params = new URLSearchParams(window.location.search);
  const mode = params.get('mode') === 'approval' ? 'approval' : 'view';
  const questionSource = params.get('question');
  const pendingApproval = questionSource === 'metadata' || questionSource === 'missing'
    ? {
        ...approval,
        approvalRequest: undefined,
        tool: approval.tool && {
          ...approval.tool,
          metadata: questionSource === 'metadata' ? { approvalRequest: approval.approvalRequest } : undefined,
        },
      }
    : approval;
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null);
  return <main className="min-h-screen bg-[var(--aglit-color-canvas)] text-[var(--aglit-color-text)]">
    <div className="space-y-2 p-4 text-sm text-[var(--aglit-color-secondary)]">
      {Array.from({ length: 10 }, (_, index) => <p key={index}>Chat text under the dialog, so the glass has something to show through. Line {index + 1}.</p>)}
    </div>
    {mode === 'approval'
      ? <ToolDetailDialog execution={null} pendingApproval={pendingApproval}
          onClose={() => undefined} onApprove={() => setBusy('approve')} onReject={() => setBusy('reject')}
          isApproving={busy === 'approve'} isRejecting={busy === 'reject'} renderInline forceFormattedTabsReady />
      : <ToolDetailDialog execution={execution} onClose={() => undefined} renderInline forceFormattedTabsReady />}
  </main>;
}
