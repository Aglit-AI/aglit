import { memo } from 'react';

import type { LiveStream } from '@aglit-ai/types';

import { ChatSurfaceDialog } from './ChatSurfaceDialog';
import { LiveStreamWindow } from '../live-stream/LiveStreamWindow';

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

  const title = stream.windowName || stream.appName || 'File';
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
        className="h-full min-h-0 w-full overflow-hidden"
      />
    </ChatSurfaceDialog>
  );
});
