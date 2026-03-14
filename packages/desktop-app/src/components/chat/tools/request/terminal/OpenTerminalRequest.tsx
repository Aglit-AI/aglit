import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { RequestHeader } from '../../components/BaseToolPreview';
import { ToolRequestProps } from '../../shared';

/** Request preview for p1_terminal (action=open) */
export const OpenTerminalRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const workingDirectory = args.cwd || args.working_directory || args.workingDirectory;
  const shell = args.shell;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;

  return (
    <div className="space-y-1">
      <RequestHeader title={t('toolRequest.openTerminal')} reason={reason} />
      {(workingDirectory || shell) && (
        <div className="flex flex-col items-end gap-0.5 text-[10px]">
          {workingDirectory && (
            <code className="text-slate-400 font-mono truncate max-w-full">{workingDirectory}</code>
          )}
          {shell && <code className="text-slate-500 font-mono">{shell}</code>}
        </div>
      )}
    </div>
  );
});
OpenTerminalRequest.displayName = 'OpenTerminalRequest';
