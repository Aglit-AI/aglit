import { memo, useMemo } from 'react';

import { P1TerminalTypeOutput } from '@aglit-ai/types';
import { SquareTerminal } from 'lucide-react';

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
      const isTransportEnvelope = [
        'eventCount',
        'bufferEntries',
        'isDelta',
        'windowId',
        'sessionId',
        'workingDirectory',
        'shell',
        'exitCode',
      ].some(key => key in record);
      if (isTransportEnvelope) {
        return resolveBusinessOutput(
          record.output ?? record.content ?? record.error ?? record.message
        );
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
    const typedResult = extractTypedOutput<P1TerminalTypeOutput>(result, _meta);

    const command =
      typeof args.text === 'string' && args.text.trim().length > 0
        ? args.text
        : typeof args.command === 'string' && args.command.trim().length > 0
          ? args.command
          : undefined;
    const output = resolveBusinessOutput(
      typedResult?.output ??
        (typedResult as (P1TerminalTypeOutput & { error?: unknown }) | null)?.error
    );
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
    const backendTitle =
      typeof _meta?.actionLabel === 'string' && _meta.actionLabel.trim().length > 0
        ? _meta.actionLabel
        : typeof _meta?.displayName === 'string' && _meta.displayName.trim().length > 0
          ? _meta.displayName
          : undefined;
    const failureStatus = commandSuccess ? undefined : `Command failed (exit ${exitCode ?? '?'})`;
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
      <div className="min-w-0 space-y-1">
        <ToolPreviewHeader
          icon={<SquareTerminal size={12} />}
          title={backendTitle ?? 'Terminal command'}
          tone={commandSuccess ? 'success' : 'error'}
        />
        {failureStatus && (
          <div className="truncate text-[10px] text-neutral-500" title={failureStatus}>
            {failureStatus}
          </div>
        )}
        <div className="h-[120px] min-h-[84px] w-full overflow-hidden rounded-lg">
          <TerminalStreamView
            content={
              renderOutputPreview
                ? terminalContent
                : normalizedCommand
                  ? `$ ${normalizedCommand}`
                  : ''
            }
            showHeader={false}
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
