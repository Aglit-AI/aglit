import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { Terminal } from 'lucide-react';

import { KeyValueGrid } from '../../browserPreviewUtils';
import { ToolRequestProps } from '../../shared';

/** Request preview for p1_terminal (action=open) */
export const OpenTerminalRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const reason = args.x_aglit_tool_reason;
  const workingDirectory = args.cwd || args.working_directory || args.workingDirectory;
  const shell = args.shell;
  const action = args.action as string | undefined;
  const windowId = args.windowId as string | undefined;
  const closeAll = args.close_all_for_session as boolean | undefined;
  const terminalProfileId = args.terminalProfileId as string | undefined;

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-emerald-300">
        <Terminal size={12} />
        <span className="font-medium text-xs">{t('toolRequest.openTerminal')}</span>
      </div>
      {reason && <div className="text-[10px] text-slate-400 italic">{reason}</div>}
      {(workingDirectory || shell) && (
        <div className="space-y-1 rounded border border-slate-700/60 bg-slate-900/60 px-2 py-1.5">
          {workingDirectory && (
            <div className="flex items-center gap-1.5 text-[10px]">
              <span className="text-slate-500">{t('toolRequest.labels.directory')}:</span>
              <code className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-[9px]">
                {workingDirectory}
              </code>
            </div>
          )}
          {shell && (
            <div className="flex items-center gap-1.5 text-[10px]">
              <span className="text-slate-500">{t('toolRequest.labels.shell')}:</span>
              <code className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-[9px]">
                {shell}
              </code>
            </div>
          )}
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.action'), value: action },
          { label: t('toolRequest.labels.text'), value: args.text },
          { label: t('toolRequest.labels.submit'), value: args.submit_command },
          { label: t('toolRequest.labels.window'), value: windowId, mono: true },
          { label: t('toolRequest.labels.closeAll'), value: closeAll },
          { label: t('toolRequest.labels.profile'), value: terminalProfileId, mono: true },
          { label: t('toolRequest.labels.reason'), value: reason },
        ]}
      />
    </div>
  );
});
OpenTerminalRequest.displayName = 'OpenTerminalRequest';
