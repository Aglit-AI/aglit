import { useTypedTranslation } from '@/i18n';

import { memo, useMemo } from 'react';

import { Terminal } from 'lucide-react';

import { CodePreview } from '../../../live-stream/CodePreview';
import { KeyValueGrid } from '../../browserPreviewUtils';
import { ToolRequestProps, normalizeTerminalOutput } from '../../shared';

/** Request preview for p1_terminal (action=type) - shows the command being sent */
export const TerminalTypeRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const command = args.text;
  const windowId = args.windowId;
  const submitCommand = args.submit_command;
  const reason = args.x_aglit_tool_reason;
  const action = args.action as string | undefined;
  const closeAll = args.close_all_for_session as boolean | undefined;
  const terminalProfileId = args.terminalProfileId as string | undefined;

  const normalizedCommand = useMemo(
    () => (command ? normalizeTerminalOutput(command) : undefined),
    [command]
  );

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-amber-300">
        <Terminal size={16} />
        <span className="font-medium">{t('toolRequest.executeCommand')}</span>
      </div>
      {reason && <div className="text-sm text-slate-400 italic">{reason}</div>}
      {windowId && (
        <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-xs text-slate-300">
          <div className="flex items-center gap-2">
            <span className="text-slate-500">{t('toolRequest.terminal')}:</span>
            <code className="px-2 py-0.5 rounded bg-slate-800 text-slate-200 font-mono text-[11px]">
              {windowId}
            </code>
            {submitCommand !== undefined && (
              <span className="ml-auto text-slate-500">
                {submitCommand ? t('toolRequest.execute') : t('toolRequest.typeOnly')}
              </span>
            )}
          </div>
        </div>
      )}
      {normalizedCommand && (
        <div className="rounded-lg border border-amber-500/40 overflow-hidden">
          <div className="px-3 py-2 bg-amber-500/10 border-b border-amber-500/40">
            <span className="text-xs text-amber-300 uppercase tracking-wide">
              {t('toolRequest.input')}
            </span>
          </div>
          <CodePreview
            value={`$ ${normalizedCommand}`}
            language="bash"
            textSize="sm"
            className="max-h-[200px]"
          />
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.action'), value: action },
          { label: t('toolRequest.labels.text'), value: command },
          { label: t('toolRequest.labels.submit'), value: submitCommand },
          { label: t('toolRequest.labels.window'), value: windowId, mono: true },
          { label: t('toolRequest.labels.closeAll'), value: closeAll },
          { label: t('toolRequest.labels.profile'), value: terminalProfileId, mono: true },
          { label: t('toolRequest.labels.reason'), value: reason },
        ]}
      />
    </div>
  );
});
TerminalTypeRequest.displayName = 'TerminalTypeRequest';
