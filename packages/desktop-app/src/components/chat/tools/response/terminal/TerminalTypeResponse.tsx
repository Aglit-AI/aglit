import { useTypedTranslation } from '@/i18n';

import { memo, useMemo } from 'react';

import { P1TerminalTypeOutput } from '@aglit-ai/types';
import { CheckCircle2, XCircle } from 'lucide-react';

import { CodePreview } from '../../../live-stream/CodePreview';
import { ToolResponseProps, extractTypedOutput, normalizeTerminalOutput } from '../../shared';

/** Response preview for p1_terminal (action=type) - shows command output */
export const TerminalTypeResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const typedResult = extractTypedOutput<P1TerminalTypeOutput>(undefined, _meta);

  const command =
    (typeof args.text === 'string' && args.text.length > 0
      ? args.text
      : (args.command as string | undefined)) ?? undefined;
  const output = typedResult?.output;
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
  const commandSuccess = !isError && (exitCode === undefined || exitCode === 0);

  return (
    <div className="space-y-1">
      <div
        className={`flex items-center gap-1.5 ${commandSuccess ? 'text-emerald-300' : 'text-rose-300'}`}
      >
        {commandSuccess ? <CheckCircle2 size={12} /> : <XCircle size={12} />}
        <span className="font-medium text-[11px]">
          {commandSuccess
            ? t('toolResponse.commandExecuted')
            : t('toolResponse.commandFailed', { exitCode: exitCode ?? '?' })}
        </span>
      </div>
      {normalizedCommand && (
        <CodePreview
          value={`$ ${normalizedCommand}`}
          language="bash"
          textSize="xs"
          className="max-h-[80px] rounded border border-slate-700/60"
        />
      )}
      {hasOutput && (
        <CodePreview
          value={normalizedOutput!}
          language="text"
          textSize="xs"
          className="max-h-[120px] rounded border border-slate-700/60"
        />
      )}
    </div>
  );
});
TerminalTypeResponse.displayName = 'TerminalTypeResponse';
