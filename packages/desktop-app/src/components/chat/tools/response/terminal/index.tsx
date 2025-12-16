// Additional terminal response components - inline for efficiency
import { memo } from 'react';

import { CheckCircle2, Eye, XCircle } from 'lucide-react';

import { ToolResponseProps, extractTypedOutput } from '../../shared';

export { OpenTerminalResponse } from './OpenTerminalResponse';
export { TerminalTypeResponse } from './TerminalTypeResponse';

// p1_terminal_close_terminal
export const CloseTerminalResponse = memo(({ isError }: ToolResponseProps) => {
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <CheckCircle2 size={16} />}
        <span className="font-medium">{isError ? 'Close Failed' : 'Terminal Closed'}</span>
      </div>
    </div>
  );
});
CloseTerminalResponse.displayName = 'CloseTerminalResponse';

// p1_terminal_view_terminal
export const ViewTerminalResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const listSessions = args.listSessions as boolean | undefined;
  const result = extractTypedOutput<{ sessions?: unknown[]; output?: string }>(
    _meta?.result,
    _meta
  );
  const sessionCount = Array.isArray(result?.sessions) ? result.sessions.length : 0;
  const hasOutput = !!result?.output;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Eye size={16} />}
        <span className="font-medium">
          {isError
            ? 'View Failed'
            : listSessions
              ? `${sessionCount} Session${sessionCount !== 1 ? 's' : ''}`
              : 'Terminal Output'}
        </span>
      </div>
      {hasOutput && (
        <pre className="px-3 py-2 rounded bg-slate-900 border border-slate-700/60 text-xs text-slate-300 font-mono overflow-x-auto max-h-[200px]">
          {(result?.output?.length || 0) > 1000
            ? result?.output?.slice(0, 1000) + '\n...'
            : result?.output}
        </pre>
      )}
    </div>
  );
});
ViewTerminalResponse.displayName = 'ViewTerminalResponse';
