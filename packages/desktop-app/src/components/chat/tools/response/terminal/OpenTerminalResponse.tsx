import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { P1TerminalOpenOutput } from '@aglit-ai/types';

import { TerminalStreamView } from '../../../live-stream/TerminalStreamView';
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

  const terminalContent = [
    workingDirectory ? `cwd: ${workingDirectory}` : null,
    shell ? `shell: ${shell}` : null,
    windowId ? `window: ${windowId}` : null,
  ]
    .filter((value): value is string => Boolean(value))
    .join('\n');

  return (
    <div className="h-[132px] min-h-[96px] w-full overflow-hidden rounded-lg">
      <TerminalStreamView
        content={terminalContent}
        title={success ? t('toolResponse.terminalOpened') : t('toolResponse.failedToOpenTerminal')}
        variant="compact"
        interactive={false}
        autoFocusTerminal={false}
        hideFromAccessibility={false}
      />
    </div>
  );
});
OpenTerminalResponse.displayName = 'OpenTerminalResponse';
