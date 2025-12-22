import { memo, useMemo } from 'react';

import { Terminal } from 'lucide-react';

import { CodePreview } from '../../../live-stream/CodePreview';
import { ToolRequestProps, normalizeTerminalOutput } from '../../shared';
import { KeyValueGrid } from '../../browserPreviewUtils';

/** Request preview for p1_terminal_session (type) - shows the command being sent */
export const TerminalTypeRequest = memo(({ args }: ToolRequestProps) => {
  const command = args.text;
  const windowId = args.windowId;
  const submitCommand = args.submit_command;
  const reason = args.reason || args.x_aglit_ai_tool_reason;
  const action = args.action as string | undefined;
  const closeAll = args.close_all_for_session as boolean | undefined;
  const terminalProfileId = args.terminalProfileId as string | undefined;

  const normalizedCommand = useMemo(
    () => (command ? normalizeTerminalOutput(command) : undefined),
    [command]
  );

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-amber-300">
        <Terminal size={16} />
        <span className="font-medium">Execute Command</span>
      </div>
      {reason && <div className="text-sm text-slate-400 italic">{reason}</div>}
      {windowId && (
        <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-xs text-slate-300">
          <div className="flex items-center gap-2">
            <span className="text-slate-500">Terminal:</span>
            <code className="px-2 py-0.5 rounded bg-slate-800 text-slate-200 font-mono text-[11px]">
              {windowId}
            </code>
            {submitCommand !== undefined && (
              <span className="ml-auto text-slate-500">
                {submitCommand ? 'Execute' : 'Type only'}
              </span>
            )}
          </div>
        </div>
      )}
      {normalizedCommand && (
        <div className="rounded-lg border border-amber-500/40 overflow-hidden">
          <div className="px-3 py-2 bg-amber-500/10 border-b border-amber-500/40">
            <span className="text-xs text-amber-300 uppercase tracking-wide">Input</span>
          </div>
          <CodePreview
            value={`$ ${normalizedCommand}`}
            language="bash"
            textSize="sm"
            className="max-h-[200px]"
          />
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: 'Action', value: action },
          { label: 'Text', value: command },
          { label: 'Submit', value: submitCommand },
          { label: 'Window', value: windowId, mono: true },
          { label: 'Close All', value: closeAll },
          { label: 'Profile', value: terminalProfileId, mono: true },
          { label: 'Reason', value: reason },
        ]}
      />
    </div>
  );
});
TerminalTypeRequest.displayName = 'TerminalTypeRequest';
