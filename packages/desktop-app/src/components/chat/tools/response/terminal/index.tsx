// Additional terminal response components - inline for efficiency
import { memo } from 'react';

import { CheckCircle2, Eye, XCircle } from 'lucide-react';

import { ToolResponseProps, extractTypedOutput } from '../../shared';
import { KeyValueGrid } from '../../browserPreviewUtils';

export { OpenTerminalResponse } from './OpenTerminalResponse';
export { TerminalTypeResponse } from './TerminalTypeResponse';

// p1_terminal_session (close)
export const CloseTerminalResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{
    success?: boolean;
    windowId?: string;
    sessionId?: string;
    shell?: string;
    workingDirectory?: string;
    executionMode?: string;
    output?: string;
    exitCode?: number;
    content?: string;
    rows?: number;
    cols?: number;
    processStatus?: string;
    isProcessRunning?: boolean;
    sessions?: unknown[];
  }>(_meta?.result, _meta);
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <CheckCircle2 size={16} />}
        <span className="font-medium">{isError ? 'Close Failed' : 'Terminal Closed'}</span>
      </div>
      <KeyValueGrid
        rows={[
          { label: 'Success', value: result?.success },
          { label: 'Window', value: result?.windowId, mono: true },
          { label: 'Session', value: result?.sessionId, mono: true },
          { label: 'Shell', value: result?.shell },
          { label: 'CWD', value: result?.workingDirectory, mono: true },
          { label: 'Mode', value: result?.executionMode },
          { label: 'Output', value: result?.output, mono: true },
          { label: 'Exit', value: result?.exitCode },
          { label: 'Content', value: result?.content, mono: true },
          { label: 'Rows', value: result?.rows },
          { label: 'Cols', value: result?.cols },
          { label: 'Status', value: result?.processStatus },
          { label: 'Running', value: result?.isProcessRunning },
          { label: 'Sessions', value: result?.sessions },
        ]}
      />
    </div>
  );
});
CloseTerminalResponse.displayName = 'CloseTerminalResponse';

// p1_terminal_session (list)
export const ViewTerminalResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const listSessions = !args.windowId;
  const result = extractTypedOutput<{
    success?: boolean;
    windowId?: string;
    sessionId?: string;
    shell?: string;
    workingDirectory?: string;
    executionMode?: string;
    output?: string;
    exitCode?: number;
    content?: string;
    rows?: number;
    cols?: number;
    processStatus?: string;
    isProcessRunning?: boolean;
    sessions?: unknown[];
  }>(_meta?.result, _meta);
  const sessionCount =
    Array.isArray(result?.sessions) ? result.sessions.length : (_meta?.sessionCount as number) ?? 0;
  const outputPreview =
    result?.output ??
    (typeof _meta?.terminal === 'object'
      ? (((_meta.terminal as Record<string, unknown>).lastOutputPreview as string) ?? null)
      : null);
  const hasOutput = typeof outputPreview === 'string' && outputPreview.length > 0;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Eye size={16} />}
        <span className="font-medium">
          {isError
            ? 'List Failed'
            : listSessions
              ? `${sessionCount} Session${sessionCount !== 1 ? 's' : ''}`
              : 'Terminal Snapshot'}
        </span>
      </div>
      {hasOutput && (
        <pre className="px-3 py-2 rounded bg-slate-900 border border-slate-700/60 text-xs text-slate-300 font-mono overflow-x-auto max-h-[200px]">
          {(outputPreview?.length || 0) > 1000
          ? outputPreview?.slice(0, 1000) + '\n...'
          : outputPreview}
        </pre>
      )}
      <KeyValueGrid
        rows={[
          { label: 'Success', value: result?.success },
          { label: 'Window', value: result?.windowId, mono: true },
          { label: 'Session', value: result?.sessionId, mono: true },
          { label: 'Shell', value: result?.shell },
          { label: 'CWD', value: result?.workingDirectory, mono: true },
          { label: 'Mode', value: result?.executionMode },
          { label: 'Exit', value: result?.exitCode },
          { label: 'Content', value: result?.content, mono: true },
          { label: 'Rows', value: result?.rows },
          { label: 'Cols', value: result?.cols },
          { label: 'Status', value: result?.processStatus },
          { label: 'Running', value: result?.isProcessRunning },
          { label: 'Sessions', value: result?.sessions },
        ]}
      />
    </div>
  );
});
ViewTerminalResponse.displayName = 'ViewTerminalResponse';
