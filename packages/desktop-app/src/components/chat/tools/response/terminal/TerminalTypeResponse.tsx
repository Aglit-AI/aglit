import { useTypedTranslation } from '@/i18n';

import { memo, useMemo } from 'react';

import { P1TerminalTypeOutput } from '@aglit-ai/types';
import { CheckCircle2, XCircle } from 'lucide-react';

import { CodePreview } from '../../../live-stream/CodePreview';
import { ToolPreviewHeader } from '../../components/ToolPreviewHeader';
import { ToolResponseProps, extractTypedOutput, normalizeTerminalOutput } from '../../shared';

interface TerminalTypeResponseProps extends ToolResponseProps {
  /**
   * Legacy executions may not have a terminal stream/session to replay. Keep the captured output
   * available for those records, but prefer the real terminal snapshot when the caller has one.
   */
  renderOutputPreview?: boolean;
}

/** Response preview for p1_terminal (action=type) - shows command output */
export const TerminalTypeResponse = memo(
  ({ args, result, isError, _meta, renderOutputPreview = true }: TerminalTypeResponseProps) => {
    const { t } = useTypedTranslation();
    const typedResult = extractTypedOutput<P1TerminalTypeOutput>(result, _meta);

    const command =
      typeof args.text === 'string' && args.text.trim().length > 0
        ? args.text
        : typeof args.command === 'string' && args.command.trim().length > 0
          ? args.command
          : undefined;
    const output = typedResult?.output;
    const exitCode = typedResult?.exitCode;

    const normalizedCommand = useMemo(
      () => (command ? normalizeTerminalOutput(command).trim() : undefined),
      [command]
    );

    const normalizedOutput = useMemo(
      () => (output ? normalizeTerminalOutput(output) : undefined),
      [output]
    );

    const hasOutput = Boolean(normalizedOutput);
    const commandSuccess = !isError && (exitCode === undefined || exitCode === 0);
    const isQuery = args.action === 'query';
    const combinedQueryPreview = useMemo(
      () =>
        [normalizedCommand ? `$ ${normalizedCommand}` : null, normalizedOutput]
          .filter((value): value is string => Boolean(value))
          .join('\n\n'),
      [normalizedCommand, normalizedOutput]
    );

    return (
      <div className="min-w-0 max-w-full space-y-1 overflow-hidden text-foreground">
        <ToolPreviewHeader
          icon={commandSuccess ? <CheckCircle2 size={12} /> : <XCircle size={12} />}
          title={
            commandSuccess
              ? t('toolResponse.commandExecuted')
              : t('toolResponse.commandFailed', { exitCode: exitCode ?? '?' })
          }
          tone={commandSuccess ? 'success' : 'error'}
        />
        {isQuery && combinedQueryPreview ? (
          <CodePreview
            value={combinedQueryPreview}
            language="text"
            textSize="xs"
            forceReadableText
            className="max-h-[180px] w-full max-w-full overflow-auto rounded border border-slate-700 bg-slate-950 !text-slate-100"
          />
        ) : normalizedCommand ? (
          <CodePreview
            value={`$ ${normalizedCommand}`}
            language="bash"
            textSize="xs"
            forceReadableText
            className="w-full max-w-full overflow-x-auto rounded border border-slate-300/80 bg-slate-950 text-slate-100 max-h-[80px]"
          />
        ) : null}
        {!isQuery && renderOutputPreview && hasOutput && (
          <CodePreview
            value={normalizedOutput!}
            language="text"
            textSize="xs"
            forceReadableText
            className="w-full max-w-full overflow-auto rounded border border-slate-300/80 bg-slate-950 text-slate-100 max-h-[120px]"
          />
        )}
      </div>
    );
  }
);
TerminalTypeResponse.displayName = 'TerminalTypeResponse';
