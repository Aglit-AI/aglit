/**
 * DialogOverlayApp
 *
 * Floating panel window on the LEFT side of the session overlay.
 * Used to render expanded dialogs (live streams, settings, etc.) that would be
 * cramped in the small session overlay windows.
 */
import { useCallback, useEffect, useState } from 'react';

import { useLiveStreamStore } from '../../stores/liveStreamStore';
import { AnchoredDialog } from '../AnchoredDialog';
import { LiveStreamWindow } from '../chat/live-stream/LiveStreamWindow';

// Local type for the dialog overlay API (avoids global type conflicts)
interface DialogOverlayAPI {
  hideDialogOverlay: () => Promise<{ success: boolean }>;
  onDialogOverlayShow: (
    callback: (data: {
      sourceWindowKey: string;
      dialogType: string;
      dialogProps?: Record<string, unknown>;
    }) => void
  ) => () => void;
  onDialogOverlayHide: (callback: () => void) => () => void;
}

function getDialogOverlayAPI(): DialogOverlayAPI | null {
  const api = (window as { avatarOverlayAPI?: DialogOverlayAPI }).avatarOverlayAPI;
  return api ?? null;
}

interface DialogState {
  isVisible: boolean;
  dialogType: string | null;
  dialogProps: Record<string, unknown> | null;
  sourceWindowKey: string | null;
}

export function DialogOverlayApp() {
  const [dialogState, setDialogState] = useState<DialogState>({
    isVisible: false,
    dialogType: null,
    dialogProps: null,
    sourceWindowKey: null,
  });

  // Handle close
  const handleClose = useCallback(() => {
    getDialogOverlayAPI()?.hideDialogOverlay();
    setDialogState({
      isVisible: false,
      dialogType: null,
      dialogProps: null,
      sourceWindowKey: null,
    });
  }, []);

  // Handle escape key to close
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && dialogState.isVisible) {
        handleClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [dialogState.isVisible, handleClose]);

  // Listen for show/hide events from main process
  useEffect(() => {
    const api = getDialogOverlayAPI();
    if (!api) {
      console.error('[DialogOverlay] API not available');
      return;
    }

    const unsubShow = api.onDialogOverlayShow(data => {
      console.log('[DialogOverlay] Show dialog:', data);
      setDialogState({
        isVisible: true,
        dialogType: data.dialogType,
        dialogProps: data.dialogProps ?? null,
        sourceWindowKey: data.sourceWindowKey,
      });
    });

    const unsubHide = api.onDialogOverlayHide(() => {
      console.log('[DialogOverlay] Hide dialog');
      setDialogState({
        isVisible: false,
        dialogType: null,
        dialogProps: null,
        sourceWindowKey: null,
      });
    });

    return () => {
      unsubShow();
      unsubHide();
    };
  }, []);

  // Don't render anything if not visible
  if (!dialogState.isVisible) {
    return null;
  }

  // Render dialog based on type
  return (
    <AnchoredDialog
      isOpen={true}
      onClose={handleClose}
      title=""
      widthClassName="w-full h-full"
      hideHeader
      bodyClassName="h-full overflow-hidden p-0"
      className="border-slate-800 bg-[radial-gradient(circle_at_top,rgba(56,189,248,0.08),transparent_36%),linear-gradient(180deg,rgba(2,6,23,0.92),rgba(2,6,23,0.98))] shadow-[0_24px_60px_-28px_rgba(0,0,0,0.78)]"
    >
      <div className="h-full overflow-auto p-2">
        {dialogState.dialogType === 'live-stream' && (
          <ExpandedLiveStream
            sessionId={dialogState.dialogProps?.sessionId as string}
            streamId={dialogState.dialogProps?.streamId as string}
          />
        )}
        {dialogState.dialogType !== 'live-stream' && (
          <div className="text-slate-400 text-sm p-4">
            Dialog content for: {dialogState.dialogType}
          </div>
        )}
      </div>
    </AnchoredDialog>
  );
}

/**
 * Expanded live stream view
 */
function ExpandedLiveStream({ sessionId, streamId }: { sessionId: string; streamId: string }) {
  // Get stream data from store
  const liveEntry = useLiveStreamStore(
    useCallback(
      state => (sessionId ? (state.streams[sessionId]?.[streamId] ?? null) : null),
      [sessionId, streamId]
    )
  );

  if (!liveEntry) {
    return (
      <div className="w-full h-full flex items-center justify-center">
        <div className="animate-pulse w-8 h-8 rounded-full bg-slate-700" />
      </div>
    );
  }

  return (
    <div className="w-full h-full">
      <LiveStreamWindow
        event={liveEntry}
        variant="full"
        showControls={true}
        compact={false}
        className="h-full rounded-none border-0 bg-transparent shadow-none"
      />
    </div>
  );
}
