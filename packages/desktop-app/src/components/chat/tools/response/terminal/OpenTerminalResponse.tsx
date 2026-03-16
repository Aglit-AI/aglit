import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { P1TerminalOpenOutput } from '@aglit-ai/types';
import { CheckCircle2, XCircle } from 'lucide-react';

import { ToolResponseProps, extractTypedOutput } from '../../shared';

/** Response preview for p1_terminal (action=open) - shows the created terminal with CWD */
export const OpenTerminalResponse = memo(({ args, result, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const typedResult = extractTypedOutput<P1TerminalOpenOutput>(result, _meta);
  const argsCwd = args.cwd || args.working_directory || args.workingDirectory;

  const windowId = typedResult?.windowId;
  const workingDirectory = typedResult?.workingDirectory || argsCwd;
  const shell = typedResult?.shell || args.shell;
  const success = !isError && typedResult !== null;

  return (
    <div className="space-y-1">
      <div
        className={`flex items-center gap-1.5 ${success ? 'text-emerald-300' : 'text-rose-300'}`}
      >
        {success ? <CheckCircle2 size={12} /> : <XCircle size={12} />}
        <span className="font-medium text-[11px]">
          {success ? t('toolResponse.terminalOpened') : t('toolResponse.failedToOpenTerminal')}
        </span>
      </div>
      {(windowId || workingDirectory || shell) && (
        <div className="flex flex-col items-end gap-0.5 text-[10px]">
          {windowId && <code className="text-amber-300 font-mono">{windowId}</code>}
          {workingDirectory && (
            <code className="text-slate-400 font-mono truncate max-w-full">{workingDirectory}</code>
          )}
          {shell && <code className="text-slate-500 font-mono">{shell}</code>}
        </div>
      )}
    </div>
  );
});
OpenTerminalResponse.displayName = 'OpenTerminalResponse';
