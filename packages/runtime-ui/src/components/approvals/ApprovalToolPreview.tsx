import { useMemo } from 'react';
import type { SessionPausedAction, ToolExecutionRecord } from '@aglit-ai/types';
import { useToolPresentationStore } from '../../stores/toolPresentationStore';
import { FormattedToolRequestAndResponse, hasMeaningfulFormattedRequest } from '../chat/FormattedToolRequestAndResponse';
import { ToolPreviewBodyProvider } from '../chat/tools/components/ToolPreviewHeader';

/** The tool the approval would run, as the chat's own tool preview (command, diff, page…). */
export function useApprovalToolExecution(approval: SessionPausedAction): ToolExecutionRecord | null {
  const build = useToolPresentationStore(
    (state: { buildExecutionFromPendingApproval: (pending: SessionPausedAction | null | undefined) => ToolExecutionRecord | null }) =>
      state.buildExecutionFromPendingApproval,
  );
  return useMemo(() => {
    const execution = build(approval);
    return execution && hasMeaningfulFormattedRequest(execution) ? execution : null;
  }, [build, approval]);
}

/** Scrolls on its own and is ignored by the card's swipe, so long previews stay readable. */
export function ApprovalToolPreview({ execution, sessionId }: { execution: ToolExecutionRecord; sessionId?: string | null }) {
  return <div data-swipe-ignore className="max-h-56 overflow-y-auto overscroll-contain rounded-xl text-xs">
    <ToolPreviewBodyProvider value={true}>
      <FormattedToolRequestAndResponse execution={execution} showHeader={false} showResponse={false}
        sessionId={sessionId} showApprovalFallback />
    </ToolPreviewBodyProvider>
  </div>;
}
