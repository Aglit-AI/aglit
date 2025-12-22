import { memo } from 'react';

import { Terminal } from 'lucide-react';

import { ToolRequestProps } from '../../shared';
import { KeyValueGrid } from '../../browserPreviewUtils';

/** Request preview for p1_terminal_session (open) */
export const OpenTerminalRequest = memo(({ args }: ToolRequestProps) => {
  const reason = args.reason || args.x_aglit_ai_tool_reason;
  const workingDirectory = args.cwd || args.working_directory || args.workingDirectory;
  const shell = args.shell;
  const action = args.action as string | undefined;
  const windowId = args.windowId as string | undefined;
  const closeAll = args.close_all_for_session as boolean | undefined;
  const terminalProfileId = args.terminalProfileId as string | undefined;

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-emerald-300">
        <Terminal size={16} />
        <span className="font-medium">Open Terminal</span>
      </div>
      {reason && <div className="text-sm text-slate-400 italic">{reason}</div>}
      {(workingDirectory || shell) && (
        <div className="space-y-2 rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3">
          {workingDirectory && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-slate-500">Directory:</span>
              <code className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-xs">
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
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: 'Action', value: action },
          { label: 'Text', value: args.text },
          { label: 'Submit', value: args.submit_command },
          { label: 'Window', value: windowId, mono: true },
          { label: 'Close All', value: closeAll },
          { label: 'Profile', value: terminalProfileId, mono: true },
          { label: 'Reason', value: reason },
        ]}
      />
    </div>
  );
});
OpenTerminalRequest.displayName = 'OpenTerminalRequest';
