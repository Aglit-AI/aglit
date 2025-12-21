import { memo, useMemo } from 'react';

import { P1TerminalSessionOutput } from '@aglit-ai/types';
import { CheckCircle2, Terminal } from 'lucide-react';

import { CodePreview } from '../../../live-stream/CodePreview';
import { ToolResponseProps, extractTypedOutput, normalizeTerminalOutput } from '../../shared';

/** Response preview for p1_terminal_session (type) - shows both command and output */
export const TerminalTypeResponse = memo(({ args, result, isError, _meta }: ToolResponseProps) => {
  // Extract typed output from execution._meta (preferred) or result._meta
  const typedResult = extractTypedOutput<P1TerminalSessionOutput>(result, _meta);

  const command = args.text;
  const output = typedResult?.output;
  const windowId = typedResult?.windowId || args.windowId;
  const exitCode = typedResult?.exitCode;

  const normalizedCommand = useMemo(
    () => (command ? normalizeTerminalOutput(command) : undefined),
    [command]
  );

  const normalizedOutput = useMemo(
    () => (output ? normalizeTerminalOutput(output) : undefined),
    [output]
  );

  const hasOutput = Boolean(normalizedOutput);
  const success = !isError && (exitCode === undefined || exitCode === 0);

  return (
    <div className="space-y-3">
      <div className={`flex items-center gap-2 ${success ? 'text-emerald-300' : 'text-rose-300'}`}>
        {success ? <CheckCircle2 size={16} /> : <Terminal size={16} />}
        <span className="font-medium">
          {success ? 'Command Executed' : `Command Failed (exit ${exitCode})`}
        </span>
      </div>
      {windowId && (
        <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-xs text-slate-300">
          <div className="flex items-center gap-2">
            <span className="text-slate-500">Terminal:</span>
            <code className="px-2 py-0.5 rounded bg-slate-800 text-slate-200 font-mono text-[11px]">
              {windowId}
            </code>
          </div>
        </div>
      )}
      <div className="space-y-2">
        {normalizedCommand && (
          <div className="rounded-lg border border-amber-500/40 overflow-hidden">
            <div className="px-3 py-2 bg-amber-500/10 border-b border-amber-500/40">
              <span className="text-xs text-amber-300 uppercase tracking-wide">Input</span>
            </div>
            <CodePreview
              value={`$ ${normalizedCommand}`}
              language="bash"
              textSize="sm"
              className="max-h-[150px]"
            />
          </div>
        )}
        {hasOutput && (
          <div
            className={`rounded-lg border overflow-hidden ${success ? 'border-emerald-500/40' : 'border-rose-500/40'}`}
          >
            <div
              className={`px-3 py-2 border-b ${success ? 'bg-emerald-500/10 border-emerald-500/40' : 'bg-rose-500/10 border-rose-500/40'}`}
            >
              <span
                className={`text-xs uppercase tracking-wide ${success ? 'text-emerald-300' : 'text-rose-300'}`}
              >
                Output
              </span>
            </div>
            <CodePreview
              value={normalizedOutput!}
              language="text"
              textSize="sm"
              className="max-h-[300px]"
            />
          </div>
        )}
        {!hasOutput && normalizedCommand && (
          <div className="text-sm text-slate-500 italic">No output</div>
        )}
      </div>
    </div>
  );
});
TerminalTypeResponse.displayName = 'TerminalTypeResponse';
