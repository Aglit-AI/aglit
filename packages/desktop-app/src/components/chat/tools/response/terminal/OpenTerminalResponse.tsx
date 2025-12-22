import { memo } from 'react';

import { P1TerminalSessionOutput } from '@aglit-ai/types';
import { CheckCircle2, Terminal } from 'lucide-react';

import { ToolResponseProps, extractTypedOutput } from '../../shared';
import { KeyValueGrid } from '../../browserPreviewUtils';

/** Response preview for p1_terminal_session (open) - shows the created terminal with CWD */
export const OpenTerminalResponse = memo(({ args, result, isError, _meta }: ToolResponseProps) => {
  // Extract typed output from execution._meta (preferred) or result._meta
  const typedResult = extractTypedOutput<P1TerminalSessionOutput>(result, _meta);
  const argsCwd = args.cwd || args.working_directory || args.workingDirectory;

  const windowId = typedResult?.windowId;
  const workingDirectory = typedResult?.workingDirectory || argsCwd;
  const shell = typedResult?.shell || args.shell;
  const {
    success: resultSuccess,
    sessionId,
    executionMode,
    output,
    exitCode,
    content,
    rows,
    cols,
    processStatus,
    isProcessRunning,
    sessions,
  } = typedResult || {};
  const success = !isError && typedResult !== null;

  return (
    <div className="space-y-3">
      <div className={`flex items-center gap-2 ${success ? 'text-emerald-300' : 'text-rose-300'}`}>
        {success ? <CheckCircle2 size={16} /> : <Terminal size={16} />}
        <span className="font-medium">
          {success ? 'Terminal Opened' : 'Failed to open terminal'}
        </span>
      </div>
      <div
        className={`space-y-2 rounded-lg border px-4 py-3 ${success ? 'border-emerald-500/30 bg-emerald-500/5' : 'border-rose-500/30 bg-rose-500/5'}`}
      >
        {windowId && (
          <div className="flex items-center gap-2 text-sm">
            <span className="text-slate-500">Terminal ID:</span>
            <code className="px-2 py-0.5 rounded bg-slate-800 text-amber-300 font-mono text-xs">
              {windowId}
            </code>
          </div>
        )}
        {workingDirectory && (
          <div className="flex items-center gap-2 text-sm">
            <span className="text-slate-500">Working Directory:</span>
            <code className="px-2 py-0.5 rounded bg-slate-800 text-emerald-300 font-mono text-xs">
              {workingDirectory}
            </code>
          </div>
        )}
        {shell && (
          <div className="flex items-center gap-2 text-sm">
            <span className="text-slate-500">Shell:</span>
            <code className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-xs">
              {shell}
            </code>
          </div>
        )}
        {!windowId && !workingDirectory && !shell && (
          <div className="text-sm text-slate-400 italic">No details available</div>
        )}
      </div>
      <KeyValueGrid
        rows={[
          { label: 'Success', value: resultSuccess ?? success },
          { label: 'Window', value: windowId, mono: true },
          { label: 'Session', value: sessionId, mono: true },
          { label: 'Shell', value: shell },
          { label: 'CWD', value: workingDirectory, mono: true },
          { label: 'Mode', value: executionMode },
          { label: 'Output', value: output, mono: true },
          { label: 'Exit', value: exitCode },
          { label: 'Content', value: content, mono: true },
          { label: 'Rows', value: rows },
          { label: 'Cols', value: cols },
          { label: 'Status', value: processStatus },
          { label: 'Running', value: isProcessRunning },
          { label: 'Sessions', value: sessions },
        ]}
      />
    </div>
  );
});
OpenTerminalResponse.displayName = 'OpenTerminalResponse';
