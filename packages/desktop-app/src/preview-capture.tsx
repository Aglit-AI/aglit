import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';

import type { ToolExecutionRecord } from '@aglit-ai/types';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { ApprovalRequestFallback } from './components/chat/ApprovalRequestFallback';
import {
  FormattedToolRequestAndResponse,
  hasMeaningfulFormattedRequest,
} from './components/chat/FormattedToolRequestAndResponse';
import { ToolPreviewPresentationProvider } from './components/chat/shared/ToolPreviewPresentation';
import { TimelineToolPreviewProvider } from './components/chat/tool-previews/TimelineToolPreviewContext';
import { readableToolSummary } from './components/chat/tool-previews/readable-tool-summary';
import { ToolPreviewHeader } from './components/chat/tools/components/ToolPreviewHeader';
import './i18n';
import './index.css';
import './preview-capture.css';
import { useToolPresentationStore } from './stores/toolPresentationStore';

export type ToolPreviewCaptureInput = {
  execution: ToolExecutionRecord;
  phase: 'request' | 'response';
  approvalRequest?: string;
  sourceImage?: string;
};
const root = createRoot(document.getElementById('root')!);
const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});

// This entry has no app bootstrap, credentials, runtime API, or live session subscriptions.
// The capture service supplies an already scoped, sanitized execution and blocks network I/O.
(window as any).__aglitRenderToolPreview = (input: ToolPreviewCaptureInput) => {
  const presentation = useToolPresentationStore
    .getState()
    .resolvePresentation({ execution: input.execution });
  const auditedSummary =
    input.phase === 'response' ? readableToolSummary(input.execution.result)?.slice(0, 160) : null;
  const result = input.execution.result;
  const hasDetailedText =
    result !== null &&
    typeof result === 'object' &&
    ['content', 'output'].some(key => typeof (result as Record<string, unknown>)[key] === 'string');
  const visibleSummary = hasDetailedText ? null : auditedSummary;
  flushSync(() =>
    root.render(
      <MemoryRouter>
        <QueryClientProvider client={queryClient}>
          <main
            id="tool-preview-capture"
            className="w-[390px] bg-background p-3 text-foreground"
            data-preview-surface="notification"
            data-audited-response={visibleSummary ?? ''}
          >
            {input.sourceImage ? (
              <img
                src={input.sourceImage}
                alt="Approval context"
                className="mb-2 max-h-64 w-full object-contain"
              />
            ) : null}
            <ToolPreviewPresentationProvider presentation={presentation}>
              <ToolPreviewHeader title="Tool activity" />
            </ToolPreviewPresentationProvider>
            {visibleSummary ? <p className="break-words text-xs">{visibleSummary}</p> : null}
            <TimelineToolPreviewProvider>
              {input.phase === 'request' && !hasMeaningfulFormattedRequest(input.execution) ? (
                <ApprovalRequestFallback
                  args={
                    input.execution.arguments && typeof input.execution.arguments === 'object'
                      ? (input.execution.arguments as Record<string, unknown>)
                      : {}
                  }
                  reason={
                    typeof input.execution.metadata?.toolReason === 'string'
                      ? input.execution.metadata.toolReason
                      : undefined
                  }
                />
              ) : (
                <FormattedToolRequestAndResponse
                  execution={input.execution}
                  showResponse={input.phase === 'response'}
                  showApprovalFallback={input.phase === 'request'}
                />
              )}
            </TimelineToolPreviewProvider>
          </main>
        </QueryClientProvider>
      </MemoryRouter>
    )
  );
};
