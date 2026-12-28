import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';

import type { ToolExecutionRecord } from '@aglit-ai/types';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { FormattedToolRequestAndResponse } from './components/chat/FormattedToolRequestAndResponse';
import { resolveViewedToolPreviewExecution } from './components/chat/shared/viewedToolPreviewExecution';
import { TimelineToolPreviewProvider } from './components/chat/tool-previews/TimelineToolPreviewContext';
import { readableToolSummary } from './components/chat/tool-previews/readable-tool-summary';
import { readTerminalCloseResult, stripEchoedTerminalCommand } from './components/chat/tool-previews/terminal-action-preview';
import { readEmployeeLoadSummary } from './components/chat/tool-previews/EmployeeActionPreview';
import { extractTypedOutput } from './components/chat/tools/shared';
import './i18n';
import './index.css';
import './preview-capture.css';

export type ToolPreviewCaptureInput = {
  execution: ToolExecutionRecord;
  phase: 'request' | 'response';
  approvalRequest?: string;
  sourceImage?: string;
};
// Dev-only capture page: reload just this page on any update. Without a
// boundary here, an edit anywhere below it makes Vite reload every open page.
if (import.meta.hot) {
  import.meta.hot.accept(() => window.location.reload());
}
const root = createRoot(document.getElementById('root')!);
const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});

// This entry has no app bootstrap, credentials, runtime API, or live session subscriptions.
// The capture service supplies an already scoped, sanitized execution and blocks network I/O.
(window as any).__aglitRenderToolPreview = (input: ToolPreviewCaptureInput) => {
  // Inline the already-scoped frame in the canonical renderer. Capture must not
  // stack its own image, header or result summary around that component.
  const execution = input.sourceImage
    ? {
        ...input.execution,
        metadata: {
          ...input.execution.metadata,
          latestFrame: {
            type: 'visual' as const,
            path: input.sourceImage,
            timestamp: Date.now(),
          },
        },
      }
    : input.execution;
  const viewedExecution =
    input.phase === 'response' ? resolveViewedToolPreviewExecution(input.execution) : null;
  const auditedExecution = viewedExecution ?? input.execution;
  const isTerminal = auditedExecution.toolName === 'p1_terminal';
  const terminalOutput = isTerminal
    ? extractTypedOutput<{ output?: string }>(auditedExecution.result, auditedExecution.metadata)
        ?.output ?? (!auditedExecution.isError
          ? readTerminalCloseResult(auditedExecution.arguments?.action, auditedExecution.result, auditedExecution.metadata)
          : null)
    : null;
  const args = auditedExecution.arguments;
  const command =
    typeof args?.command === 'string'
      ? args.command.trim()
      : args?.action === 'type' && typeof args.text === 'string'
        ? args.text.trim()
        : null;
  // Match the canonical terminal body. Transport receipts contain private
  // session identifiers and must never be substituted as captured output.
  const result = auditedExecution.result;
  const viewedOutput = viewedExecution ? extractTypedOutput(result, viewedExecution.metadata) : null;
  const auditedSummary =
    input.phase === 'response' && !isTerminal
      ? (readableToolSummary(viewedOutput) ?? readableToolSummary(result) ??
          (auditedExecution.toolName === 'p1_employee'
            ? readEmployeeLoadSummary(result) ?? readEmployeeLoadSummary(auditedExecution.metadata)
            : null))?.slice(0, 160)
      : null;
  const hasDetailedText =
    result !== null &&
    typeof result === 'object' &&
    ['content', 'output'].some(key => typeof (result as Record<string, unknown>)[key] === 'string');
  const auditedBody = isTerminal
    ? input.phase === 'response' && typeof terminalOutput === 'string'
      ? stripEchoedTerminalCommand(terminalOutput, command)
      : null
    : hasDetailedText && !viewedExecution
      ? null
      : auditedSummary;
  flushSync(() =>
    root.render(
      <MemoryRouter>
        <QueryClientProvider client={queryClient}>
          <main
            id="tool-preview-capture"
            className="w-[390px] bg-background p-3 text-foreground"
            data-preview-surface="notification"
            data-audited-response={typeof auditedBody === 'string' ? auditedBody : ''}
          >
            <TimelineToolPreviewProvider value={{ captureFileSource: true }}>
              <FormattedToolRequestAndResponse
                execution={execution}
                showResponse={input.phase === 'response'}
                showApprovalFallback={input.phase === 'request'}
                showHeader
              />
            </TimelineToolPreviewProvider>
          </main>
        </QueryClientProvider>
      </MemoryRouter>
    )
  );
};
