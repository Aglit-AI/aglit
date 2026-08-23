import { memo } from 'react';
import { createPortal } from 'react-dom';

import type { LiveStream } from '@aglit-ai/types';
import { X } from 'lucide-react';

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

  const overlay = (
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center bg-slate-950/78 backdrop-blur-[6px] pointer-events-auto"
      onClick={onClose}
      onMouseDown={onClose}
    >
      <div
        className="relative h-[min(80vh,720px)] w-[min(960px,92vw)] overflow-hidden rounded-2xl bg-black shadow-[0_36px_100px_-40px_rgba(0,0,0,0.92)]"
        onClick={event => event.stopPropagation()}
        onMouseDown={event => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={stream.windowName || stream.appName || 'File preview'}
      >
        <button
          type="button"
          onClick={event => {
            event.stopPropagation();
            onClose();
          }}
          className="absolute right-3 top-3 z-50 inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/12 bg-slate-950/72 text-slate-200 shadow-lg backdrop-blur transition hover:border-white/25 hover:bg-slate-900 hover:text-white"
          title="Close file preview"
          aria-label="Close file preview"
        >
          <X className="h-4 w-4" />
        </button>
        <LiveStreamWindow
          event={stream}
          variant="full"
          attachmentSessionId={sessionId ?? stream.sessionId}
          workspaceId={workspaceId}
          deviceId={deviceId}
          onClose={onClose}
          showControls={false}
          className="h-full w-full overflow-hidden border-0"
        />
      </div>
    </div>
  );

  if (typeof document === 'undefined') {
    return overlay;
  }
  return createPortal(overlay, document.body);
});
