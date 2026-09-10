// Terminal request components
import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { CodePreview } from '../../../live-stream/CodePreview';
import { useIsTimelineToolPreview } from '../../../tool-previews/TimelineToolPreviewContext';
import { RequestHeader } from '../../components/BaseToolPreview';
import { redactSessionPathForDisplay } from '../../filePathPrivacy';
import { ToolRequestProps } from '../../shared';

export { OpenTerminalRequest } from './OpenTerminalRequest';
export { TerminalTypeRequest } from './TerminalTypeRequest';

// p1_terminal (action=close)
export const CloseTerminalRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const isTimelinePreview = useIsTimelineToolPreview();
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1">
      <RequestHeader title={t('toolRequest.closeTerminal')} reason={reason} />
      {isTimelinePreview && (
        <p className="text-xs text-muted-foreground">{reason || t('toolRequest.closeTerminal')}</p>
      )}
    </div>
  );
});
CloseTerminalRequest.displayName = 'CloseTerminalRequest';

// p1_terminal (action=list)
export const ViewTerminalRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const isTimelinePreview = useIsTimelineToolPreview();
  const windowId = args.windowId as string | undefined;
  const listSessions = !windowId;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1">
      <RequestHeader
        title={listSessions ? t('toolRequest.listTerminalSessions') : t('toolRequest.viewTerminal')}
        reason={reason}
      />
      {isTimelinePreview && (
        <p className="text-xs text-muted-foreground">
          {reason ||
            (listSessions ? t('toolRequest.listTerminalSessions') : t('toolRequest.viewTerminal'))}
        </p>
      )}
    </div>
  );
});
ViewTerminalRequest.displayName = 'ViewTerminalRequest';

// p1_terminal (action=change_directory)
export const ChangeDirectoryRequest = memo(({ args }: ToolRequestProps) => {
  const path =
    (typeof args.path === 'string' ? args.path : undefined) ??
    (typeof args.cwd === 'string' ? args.cwd : undefined) ??
    (typeof args.workingDirectory === 'string' ? args.workingDirectory : undefined) ??
    (typeof args.working_directory === 'string' ? args.working_directory : undefined);
  const displayPath = redactSessionPathForDisplay(path);
  return (
    <div className="min-w-0">
      <CodePreview
        value={displayPath ? `$ cd ${displayPath}` : '$ cd'}
        language="bash"
        textSize="xs"
        className="max-h-[120px] rounded-lg"
      />
    </div>
  );
});
ChangeDirectoryRequest.displayName = 'ChangeDirectoryRequest';
