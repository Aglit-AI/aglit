import { useTypedTranslation } from '@/i18n';

import { memo, useMemo } from 'react';

import { P1TerminalOutput } from '@aglit-ai/types';
import { CheckCircle2, Terminal } from 'lucide-react';

import { CodePreview } from '../../../live-stream/CodePreview';
import { KeyValueGrid } from '../../browserPreviewUtils';
import { ToolResponseProps, extractTypedOutput, normalizeTerminalOutput } from '../../shared';

/** Response preview for p1_terminal (action=type) - shows both command and output */
export const TerminalTypeResponse = memo(({ args, result, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  // Extract typed output from execution._meta (preferred) or result._meta
  const typedResult = extractTypedOutput<P1TerminalOutput>(result, _meta);

  const command = args.text;
  const output = typedResult?.output;
  const windowId = typedResult?.windowId || args.windowId;
  const exitCode = typedResult?.exitCode;
  const {
    success: resultSuccess,
    sessionId,
    shell,
    workingDirectory,
    executionMode,
    content,
    rows,
    cols,
    processStatus,
    isProcessRunning,
    sessions,
  } = typedResult || {};

  const normalizedCommand = useMemo(
    () => (command ? normalizeTerminalOutput(command) : undefined),
    [command]
  );

  const normalizedOutput = useMemo(
    () => (output ? normalizeTerminalOutput(output) : undefined),
    [output]
  );

  const hasOutput = Boolean(normalizedOutput);
  const commandSuccess = !isError && (exitCode === undefined || exitCode === 0);

  return (
    <div className="space-y-1.5">
      <div
        className={`flex items-center gap-1.5 ${commandSuccess ? 'text-emerald-300' : 'text-rose-300'}`}
      >
        {commandSuccess ? <CheckCircle2 size={12} /> : <Terminal size={12} />}
        <span className="font-medium text-xs">
          {commandSuccess
            ? t('toolResponse.commandExecuted')
            : t('toolResponse.commandFailed', { exitCode })}
        </span>
      </div>
      {windowId && (
        <div className="rounded border border-slate-700/60 bg-slate-900/60 px-2 py-1.5 text-[10px] text-slate-300">
          <div className="flex items-center gap-1.5">
            <span className="text-slate-500">{t('toolResponse.terminalLabel')}:</span>
            <code className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-200 font-mono text-[9px]">
              {windowId}
            </code>
          </div>
        </div>
      )}
      <div className="space-y-1">
        {normalizedCommand && (
          <div className="rounded border border-amber-500/40 overflow-hidden">
            <div className="px-2 py-1 bg-amber-500/10 border-b border-amber-500/40">
              <span className="text-[10px] text-amber-300 uppercase tracking-wide">
                {t('toolResponse.input')}
              </span>
            </div>
            <CodePreview
              value={`$ ${normalizedCommand}`}
              language="bash"
              textSize="xs"
              className="max-h-[100px]"
            />
          </div>
        )}
        {hasOutput && (
          <div
            className={`rounded border overflow-hidden ${commandSuccess ? 'border-emerald-500/40' : 'border-rose-500/40'}`}
          >
            <div
              className={`px-2 py-1 border-b ${commandSuccess ? 'bg-emerald-500/10 border-emerald-500/40' : 'bg-rose-500/10 border-rose-500/40'}`}
            >
              <span
                className={`text-[10px] uppercase tracking-wide ${commandSuccess ? 'text-emerald-300' : 'text-rose-300'}`}
              >
                {t('toolResponse.output')}
              </span>
            </div>
            <CodePreview
              value={normalizedOutput!}
              language="text"
              textSize="xs"
              className="max-h-[150px]"
            />
          </div>
        )}
        {!hasOutput && normalizedCommand && (
          <div className="text-[10px] text-slate-500 italic">{t('toolResponse.noOutput')}</div>
        )}
      </div>
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.success'), value: resultSuccess ?? commandSuccess },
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
TerminalTypeResponse.displayName = 'TerminalTypeResponse';
