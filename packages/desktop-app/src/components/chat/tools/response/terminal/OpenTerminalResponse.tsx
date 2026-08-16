import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { P1TerminalOpenOutput } from '@aglit-ai/types';
import { CheckCircle2, Folder, Terminal, XCircle } from 'lucide-react';

import { ToolPreviewHeader } from '../../components/ToolPreviewHeader';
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
    <div className="space-y-2 text-foreground">
      <ToolPreviewHeader
        icon={success ? <CheckCircle2 size={12} /> : <XCircle size={12} />}
        title={success ? t('toolResponse.terminalOpened') : t('toolResponse.failedToOpenTerminal')}
        tone={success ? 'success' : 'error'}
      />
      {(windowId || workingDirectory || shell) && (
        <div className="rounded-lg border border-border/70 bg-slate-950 px-3 py-2 text-slate-100">
          {workingDirectory && (
            <div className="flex min-w-0 items-center gap-2">
              <Folder size={12} className="shrink-0 text-amber-300" />
              <code className="min-w-0 truncate font-mono text-[10px] text-slate-200">
                {workingDirectory}
              </code>
            </div>
          )}
          {(shell || windowId) && (
            <div className="mt-1.5 flex min-w-0 items-center gap-2 border-t border-slate-800 pt-1.5">
              <Terminal size={12} className="shrink-0 text-emerald-300" />
              <code className="min-w-0 truncate font-mono text-[9px] text-slate-400">
                {[shell, windowId].filter(Boolean).join(' · ')}
              </code>
            </div>
          )}
        </div>
      )}
    </div>
  );
});
OpenTerminalResponse.displayName = 'OpenTerminalResponse';
