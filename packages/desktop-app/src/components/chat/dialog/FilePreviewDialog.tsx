import { memo } from 'react';

import type { LiveStream } from '@aglit-ai/types';

import { ChatSurfaceDialog } from './ChatSurfaceDialog';
import { LiveStreamWindow } from '../live-stream/LiveStreamWindow';
import { isSessionFileActivityStream } from '../live-stream/sessionFileActivityStream';

type FilePreviewDialogProps = {
  isOpen: boolean;
  stream: LiveStream | null;
  sessionId?: string | null;
  workspaceId?: string | null;
  deviceId?: string | null;
  onClose: () => void;
};

export const FilePreviewDialog = memo(function FilePreviewDialog({
  isOpen,
  stream,
  sessionId,
  workspaceId,
  deviceId,
  onClose,
}: FilePreviewDialogProps) {
  if (!stream) {
    return null;
  }

  const title = isSessionFileActivityStream(stream)
    ? 'Files'
    : stream.windowName || stream.appName || 'File';
  return (
    <ChatSurfaceDialog isOpen={isOpen} onClose={onClose} title={title}>
      <LiveStreamWindow
        event={stream}
        variant="full"
        attachmentSessionId={sessionId ?? stream.sessionId}
        workspaceId={workspaceId}
        deviceId={deviceId}
        onClose={onClose}
        showControls={false}
        hideWindowHeader
        showFooter={false}
        className="h-full min-h-0 w-full overflow-hidden"
      />
    </ChatSurfaceDialog>
  );
});
