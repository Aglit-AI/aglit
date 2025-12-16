// Additional terminal request components - inline for efficiency
import { memo } from 'react';

import { Eye, XCircle } from 'lucide-react';

import { ToolRequestProps } from '../../shared';

export { OpenTerminalRequest } from './OpenTerminalRequest';
export { TerminalTypeRequest } from './TerminalTypeRequest';

// p1_terminal_close_terminal
export const CloseTerminalRequest = memo(({ args }: ToolRequestProps) => {
  const windowId = args.windowId as string | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-rose-300">
        <XCircle size={14} />
        <span className="font-medium text-sm">Close Terminal</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {windowId && <div className="text-xs text-slate-400">Window: {windowId}</div>}
    </div>
  );
});
CloseTerminalRequest.displayName = 'CloseTerminalRequest';

// p1_terminal_view_terminal
export const ViewTerminalRequest = memo(({ args }: ToolRequestProps) => {
  const windowId = args.windowId as string | undefined;
  const listSessions = args.listSessions as boolean | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <Eye size={14} className="text-emerald-400" />
        <span className="font-medium text-sm">
          {listSessions ? 'List Terminal Sessions' : 'View Terminal'}
        </span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {windowId && !listSessions && (
        <div className="text-xs text-slate-400">Window: {windowId}</div>
      )}
    </div>
  );
});
ViewTerminalRequest.displayName = 'ViewTerminalRequest';
