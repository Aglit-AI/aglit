import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { Terminal } from 'lucide-react';

import { ToolRequestProps } from '../../shared';

/** Request preview for p1_terminal (action=open) */
export const OpenTerminalRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const workingDirectory = args.cwd || args.working_directory || args.workingDirectory;
  const shell = args.shell;

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5 text-emerald-300">
        <Terminal size={12} />
        <span className="font-medium text-[11px]">{t('toolRequest.openTerminal')}</span>
      </div>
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
