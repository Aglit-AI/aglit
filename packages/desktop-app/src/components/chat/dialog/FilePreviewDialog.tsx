import { memo } from 'react';

import type { LiveStream } from '@aglit-ai/types';

import { Dialog } from '../../Dialog';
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
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={title}
      showHeaderIcon={false}
      maxWidth="5xl"
      fullScreenOnCompact
      contentScrollable={false}
      contentClassName="flex min-h-0 flex-1 flex-col p-0"
      className="min-h-[min(70vh,640px)]"
    >
      <LiveStreamWindow
        event={stream}
        variant="full"
        attachmentSessionId={sessionId ?? stream.sessionId}
        workspaceId={workspaceId}
        deviceId={deviceId}
        onClose={onClose}
        showControls={false}
        className="h-full min-h-0 w-full overflow-hidden border-0 bg-white shadow-none"
      />
    </Dialog>
  );
});
