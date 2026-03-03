// Terminal request components
import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { Eye, XCircle } from 'lucide-react';

import { ToolRequestProps } from '../../shared';

export { OpenTerminalRequest } from './OpenTerminalRequest';
export { TerminalTypeRequest } from './TerminalTypeRequest';

// p1_terminal (action=close)
export const CloseTerminalRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const windowId = args.windowId as string | undefined;
  return (
    <div className="flex items-center gap-1.5 text-rose-300">
      <XCircle size={12} />
      <span className="font-medium text-[11px]">{t('toolRequest.closeTerminal')}</span>
      {windowId && <code className="text-[10px] text-slate-400 font-mono">{windowId}</code>}
    </div>
  );
});
CloseTerminalRequest.displayName = 'CloseTerminalRequest';

// p1_terminal (action=list)
export const ViewTerminalRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const windowId = args.windowId as string | undefined;
  const listSessions = !windowId;
  return (
    <div className="flex items-center gap-1.5 text-emerald-300">
      <Eye size={12} />
      <span className="font-medium text-[11px]">
        {listSessions ? t('toolRequest.listTerminalSessions') : t('toolRequest.viewTerminal')}
      </span>
      {windowId && <code className="text-[10px] text-slate-400 font-mono">{windowId}</code>}
    </div>
  );
});
ViewTerminalRequest.displayName = 'ViewTerminalRequest';
