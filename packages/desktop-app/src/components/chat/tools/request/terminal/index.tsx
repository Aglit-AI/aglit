// Terminal request components
import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { RequestHeader } from '../../components/BaseToolPreview';
import { redactSessionPathForDisplay } from '../../filePathPrivacy';
import { ToolRequestProps } from '../../shared';

export { OpenTerminalRequest } from './OpenTerminalRequest';
export { TerminalTypeRequest } from './TerminalTypeRequest';

// p1_terminal (action=close)
export const CloseTerminalRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const windowId = args.windowId as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1">
      <RequestHeader title={t('toolRequest.closeTerminal')} reason={reason} />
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
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1">
      <RequestHeader
        title={listSessions ? t('toolRequest.listTerminalSessions') : t('toolRequest.viewTerminal')}
        reason={reason}
      />
      {windowId && <code className="text-[10px] text-slate-400 font-mono">{windowId}</code>}
    </div>
  );
});
ViewTerminalRequest.displayName = 'ViewTerminalRequest';

// p1_terminal (action=change_directory)
export const ChangeDirectoryRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const path =
    (typeof args.path === 'string' ? args.path : undefined) ??
    (typeof args.cwd === 'string' ? args.cwd : undefined) ??
    (typeof args.workingDirectory === 'string' ? args.workingDirectory : undefined) ??
    (typeof args.working_directory === 'string' ? args.working_directory : undefined);
  const displayPath = redactSessionPathForDisplay(path);
  const reason = args.x_aglit_ai_tool_reason as string | undefined;

  return (
    <div className="space-y-1">
      <RequestHeader title={t('toolRequest.changeDirectory')} reason={reason} />
      {displayPath && (
        <code className="block text-[10px] text-slate-400 font-mono break-all">{displayPath}</code>
      )}
    </div>
  );
});
ChangeDirectoryRequest.displayName = 'ChangeDirectoryRequest';
