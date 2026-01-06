import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { P1TerminalOutput } from '@aglit-ai/types';
import { CheckCircle2, Terminal } from 'lucide-react';

import { KeyValueGrid } from '../../browserPreviewUtils';
import { ToolResponseProps, extractTypedOutput } from '../../shared';

/** Response preview for p1_terminal (action=open) - shows the created terminal with CWD */
export const OpenTerminalResponse = memo(({ args, result, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  // Extract typed output from execution._meta (preferred) or result._meta
  const typedResult = extractTypedOutput<P1TerminalOutput>(result, _meta);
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
    <div className="space-y-1.5">
      <div className={`flex items-center gap-1.5 ${success ? 'text-emerald-300' : 'text-rose-300'}`}>
        {success ? <CheckCircle2 size={12} /> : <Terminal size={12} />}
        <span className="font-medium text-xs">
          {success ? t('toolResponse.terminalOpened') : t('toolResponse.failedToOpenTerminal')}
        </span>
      </div>
      <div
        className={`space-y-1 rounded border px-2 py-1.5 ${success ? 'border-emerald-500/30 bg-emerald-500/5' : 'border-rose-500/30 bg-rose-500/5'}`}
      >
        {windowId && (
          <div className="flex items-center gap-1.5 text-[10px]">
            <span className="text-slate-500">{t('toolResponse.terminalId')}:</span>
            <code className="px-1.5 py-0.5 rounded bg-slate-800 text-amber-300 font-mono text-[9px]">
              {windowId}
            </code>
          </div>
        )}
        {workingDirectory && (
          <div className="flex items-center gap-1.5 text-[10px]">
            <span className="text-slate-500">{t('toolResponse.workingDirectory')}:</span>
            <code className="px-1.5 py-0.5 rounded bg-slate-800 text-emerald-300 font-mono text-[9px]">
              {workingDirectory}
            </code>
          </div>
        )}
        {shell && (
          <div className="flex items-center gap-1.5 text-[10px]">
            <span className="text-slate-500">{t('toolResponse.shell')}:</span>
            <code className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-[9px]">
              {shell}
            </code>
          </div>
        )}
        {!windowId && !workingDirectory && !shell && (
          <div className="text-[10px] text-slate-400 italic">
            {t('toolResponse.noDetailsAvailable')}
          </div>
        )}
      </div>
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.success'), value: resultSuccess ?? success },
          { label: t('toolResponse.labels.window'), value: windowId, mono: true },
          { label: t('toolResponse.labels.session'), value: sessionId, mono: true },
          { label: t('toolResponse.labels.shell'), value: shell },
          { label: t('toolResponse.labels.cwd'), value: workingDirectory, mono: true },
          { label: t('toolResponse.labels.mode'), value: executionMode },
          { label: t('toolResponse.labels.output'), value: output, mono: true },
          { label: t('toolResponse.labels.exit'), value: exitCode },
          { label: t('toolResponse.labels.content'), value: content, mono: true },
          { label: t('toolResponse.labels.rows'), value: rows },
          { label: t('toolResponse.labels.cols'), value: cols },
          { label: t('toolResponse.labels.status'), value: processStatus },
          { label: t('toolResponse.labels.running'), value: isProcessRunning },
          { label: t('toolResponse.labels.sessions'), value: sessions },
        ]}
      />
    </div>
  );
});
OpenTerminalResponse.displayName = 'OpenTerminalResponse';
