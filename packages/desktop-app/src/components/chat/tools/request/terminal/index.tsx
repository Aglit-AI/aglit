// Additional terminal request components - inline for efficiency
import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { Eye, XCircle } from 'lucide-react';

import { KeyValueGrid } from '../../browserPreviewUtils';
import { ToolRequestProps } from '../../shared';

export { OpenTerminalRequest } from './OpenTerminalRequest';
export { TerminalTypeRequest } from './TerminalTypeRequest';

// p1_terminal (action=close)
export const CloseTerminalRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const windowId = args.windowId as string | undefined;
  const reason = args.x_aglit_tool_reason as string | undefined;
  const action = args.action as string | undefined;
  const closeAll = args.close_all_for_session as boolean | undefined;
  const terminalProfileId = args.terminalProfileId as string | undefined;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-rose-300">
        <XCircle size={12} />
        <span className="font-medium text-xs">{t('toolRequest.closeTerminal')}</span>
      </div>
      {reason && <div className="text-[10px] text-slate-500 italic">{reason}</div>}
      {windowId && (
        <div className="text-[10px] text-slate-400">
          {t('toolRequest.labels.window')}: {windowId}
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
CloseTerminalRequest.displayName = 'CloseTerminalRequest';

// p1_terminal (action=list)
export const ViewTerminalRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const windowId = args.windowId as string | undefined;
  const listSessions = !windowId;
  const reason = args.x_aglit_tool_reason as string | undefined;
  const action = args.action as string | undefined;
  const closeAll = args.close_all_for_session as boolean | undefined;
  const terminalProfileId = args.terminalProfileId as string | undefined;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-slate-300">
        <Eye size={12} className="text-emerald-400" />
        <span className="font-medium text-xs">
          {listSessions ? t('toolRequest.listTerminalSessions') : t('toolRequest.viewTerminal')}
        </span>
      </div>
      {reason && <div className="text-[10px] text-slate-500 italic">{reason}</div>}
      {windowId && !listSessions && (
        <div className="text-[10px] text-slate-400">
          {t('toolRequest.labels.window')}: {windowId}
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
ViewTerminalRequest.displayName = 'ViewTerminalRequest';
