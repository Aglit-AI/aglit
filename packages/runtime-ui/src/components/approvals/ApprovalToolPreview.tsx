import { useContext, useMemo } from 'react';
import { NotificationActionsContext } from '../notifications/NotificationActions';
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

/** Notifications scrolls the whole card; standalone previews retain their own limit. */
export function ApprovalToolPreview({ execution, sessionId }: { execution: ToolExecutionRecord; sessionId?: string | null }) {
  const inNotifications = useContext(NotificationActionsContext) !== null;
  return <div className={inNotifications ? "min-w-0 rounded-xl text-xs" : "max-h-40 overflow-y-auto overscroll-contain rounded-xl text-xs"}>
    <ToolPreviewBodyProvider value={true}>
      <FormattedToolRequestAndResponse execution={execution} showHeader={false} showResponse={false}
        sessionId={sessionId} showApprovalFallback />
    </ToolPreviewBodyProvider>
  </div>;
}
