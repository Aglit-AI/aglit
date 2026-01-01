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
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-emerald-300">
        <Terminal size={16} />
        <span className="font-medium">{t('toolRequest.openTerminal')}</span>
      </div>
      {reason && <div className="text-sm text-slate-400 italic">{reason}</div>}
      {(workingDirectory || shell) && (
        <div className="space-y-2 rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3">
          {workingDirectory && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-slate-500">{t('toolRequest.labels.directory')}:</span>
              <code className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-xs">
                {workingDirectory}
              </code>
            </div>
          )}
          {shell && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-slate-500">{t('toolRequest.labels.shell')}:</span>
              <code className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-xs">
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
