import { memo } from 'react';
import { createPortal } from 'react-dom';

import type { LiveStream } from '@aglit-ai/types';

import { AnchoredDialog } from '../../AnchoredDialog';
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
  if (!isOpen || !stream) {
    return null;
  }

  const title = stream.windowName || stream.appName || 'File';
  const overlay = (
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center bg-black/40 backdrop-blur-[3px] pointer-events-auto"
      onClick={onClose}
      onMouseDown={onClose}
    >
      <div
        className="pointer-events-auto"
        onClick={event => event.stopPropagation()}
        onMouseDown={event => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <AnchoredDialog
          isOpen={true}
          onClose={onClose}
          title={title}
          widthClassName="w-[min(960px,94vw)]"
          compact
          bodyClassName="relative h-[min(70vh,640px)] overflow-hidden p-0"
        >
          <LiveStreamWindow
            event={stream}
            variant="full"
            attachmentSessionId={sessionId ?? stream.sessionId}
            workspaceId={workspaceId}
            deviceId={deviceId}
            onClose={onClose}
            showControls={false}
            className="h-full w-full overflow-hidden border-0 bg-white shadow-none"
          />
        </AnchoredDialog>
      </div>
    </div>
  );

  if (typeof document === 'undefined') {
    return overlay;
  }
  return createPortal(overlay, document.body);
});
