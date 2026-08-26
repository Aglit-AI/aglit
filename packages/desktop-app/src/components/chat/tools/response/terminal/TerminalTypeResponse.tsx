import { useTypedTranslation } from '@/i18n';

import { memo, useMemo } from 'react';

import { P1TerminalTypeOutput } from '@aglit-ai/types';
import { Terminal } from 'lucide-react';

import { TerminalStreamView } from '../../../live-stream/TerminalStreamView';
import { ToolPreviewHeader } from '../../components/ToolPreviewHeader';
import { ToolResponseProps, extractTypedOutput, normalizeTerminalOutput } from '../../shared';

const resolveBusinessOutput = (value: unknown): string | undefined => {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return undefined;
  }
  const trimmed = value.trim();
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>;
      const isTransportEnvelope = ['eventCount', 'bufferEntries', 'isDelta'].some(
        key => key in record
      );
      if (isTransportEnvelope) {
        return resolveBusinessOutput(record.output ?? record.content);
      }
    }
  } catch {
    // Normal terminal output is usually not JSON.
  }
  return value;
};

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
    const output = resolveBusinessOutput(typedResult?.output);
    const exitCode = typedResult?.exitCode;

    const normalizedCommand = useMemo(
      () => (command ? normalizeTerminalOutput(command).trim() : undefined),
      [command]
    );

    const normalizedOutput = useMemo(
      () => (output ? normalizeTerminalOutput(output) : undefined),
      [output]
    );

    const commandSuccess = !isError && (exitCode === undefined || exitCode === 0);
    const terminalContent = useMemo(
      () =>
        [normalizedCommand ? `$ ${normalizedCommand}` : null, normalizedOutput]
          .filter((value): value is string => Boolean(value))
          .join('\n'),
      [normalizedCommand, normalizedOutput]
    );

    if (!terminalContent) {
      return null;
    }

    return (
      <div className="min-w-0 space-y-2">
        <ToolPreviewHeader
          icon={<Terminal size={12} />}
          title={t('toolPreviews.terminal.snapshot')}
        />
        <div className="h-[128px] min-h-[84px] w-full overflow-hidden rounded-lg">
          <TerminalStreamView
            content={
              renderOutputPreview
                ? terminalContent
                : normalizedCommand
                  ? `$ ${normalizedCommand}`
                  : ''
            }
            title={
              commandSuccess
                ? t('toolResponse.commandExecuted')
                : t('toolResponse.commandFailed', { exitCode: exitCode ?? '?' })
            }
            variant="compact"
            interactive={false}
            autoFocusTerminal={false}
            hideFromAccessibility={false}
          />
        </div>
      </div>
    );
  }
);
TerminalTypeResponse.displayName = 'TerminalTypeResponse';
