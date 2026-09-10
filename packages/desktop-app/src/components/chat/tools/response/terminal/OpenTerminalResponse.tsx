import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { P1TerminalOpenOutput } from '@aglit-ai/types';
import { SquareTerminal } from 'lucide-react';

import { TerminalStreamView } from '../../../live-stream/TerminalStreamView';
import { ToolPreviewHeader } from '../../components/ToolPreviewHeader';
import { ToolResponseProps, extractTypedOutput, normalizeTerminalOutput } from '../../shared';

/** Response preview for p1_terminal (action=open) - shows the created terminal with CWD */
export const OpenTerminalResponse = memo(({ args, result, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const typedResult = extractTypedOutput<P1TerminalOpenOutput>(result, _meta);
  const argsCwd = args.cwd || args.working_directory || args.workingDirectory;

  const windowId = typedResult?.windowId;
  const workingDirectory = typedResult?.workingDirectory || argsCwd;
  const shell = typedResult?.shell || args.shell;
  const success = !isError && typedResult !== null;
  const terminalMeta =
    _meta?.terminal && typeof _meta.terminal === 'object'
      ? (_meta.terminal as Record<string, unknown>)
      : null;
  const rawTerminalOutput =
    typedResult?.output ?? terminalMeta?.lastOutputPreview ?? terminalMeta?.content;
  const terminalOutput =
    typeof rawTerminalOutput === 'string' && rawTerminalOutput.trim().length > 0
      ? normalizeTerminalOutput(rawTerminalOutput)
      : undefined;
  const errorMessage =
    typeof (typedResult as (P1TerminalOpenOutput & { error?: unknown }) | null)?.error === 'string'
      ? (typedResult as P1TerminalOpenOutput & { error: string }).error
      : undefined;
  const backendTitle =
    typeof _meta?.actionLabel === 'string' && _meta.actionLabel.trim().length > 0
      ? _meta.actionLabel
      : typeof _meta?.displayName === 'string' && _meta.displayName.trim().length > 0
        ? _meta.displayName
        : undefined;
  const status = [workingDirectory, shell]
    .filter((value): value is string => Boolean(value))
    .join(' · ');

  return (
    <div className="min-w-0 space-y-1">
      <ToolPreviewHeader
        icon={<SquareTerminal size={12} />}
        title={
          backendTitle ??
          (success ? t('toolResponse.terminalOpened') : t('toolResponse.failedToOpenTerminal'))
        }
        tone={success ? 'success' : 'error'}
      />
      {(status || errorMessage || !success) && (
        <div className="truncate text-[10px] text-neutral-500" title={errorMessage || status}>
          {errorMessage || (!success ? t('toolResponse.failedToOpenTerminal') : status)}
        </div>
      )}
      {terminalOutput && (
        <div className="h-[120px] min-h-[84px] w-full overflow-hidden rounded-lg">
          <TerminalStreamView
            content={terminalOutput}
            showHeader={false}
            variant="compact"
            interactive={false}
            autoFocusTerminal={false}
            hideFromAccessibility={false}
            streamId={windowId}
          />
        </div>
      )}
    </div>
  );
});
OpenTerminalResponse.displayName = 'OpenTerminalResponse';
